package id.studiodo.camtest

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.BitmapFactory
import android.graphics.Color
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * One screen that answers the stage 0A questions: does the tablet see the camera, is live view smooth, can it shoot
 * repeatedly and receive the full-resolution JPEG, and does it recover after the cable is pulled?
 * All camera work runs on [worker]; the live view is a task that re-schedules itself, so a capture can run in between.
 */
class MainActivity : Activity() {
    private val worker = Executors.newSingleThreadScheduledExecutor()
    private lateinit var usbManager: UsbManager

    // Worker-thread state
    private var camera: CanonEos? = null
    private var tickScheduled = false
    private var lastEventPoll = 0L
    private var lastKeepAwake = 0L
    private var liveStartedAt = 0L
    private var firstFrameAt = 0L
    private var frames = 0
    private var lastFrameError = 0

    private val stats = Stats()
    private val logLines = ArrayDeque<String>()

    private lateinit var status: TextView
    private lateinit var preview: ImageView
    private lateinit var lastPhoto: ImageView
    private lateinit var logView: TextView

    private class Stats {
        var connects = 0
        var disconnects = 0
        var shotsOk = 0
        var shotsFailed = 0
        val captureMs = mutableListOf<Long>()
        var photoSize = ""
        var bestFps = 0.0
        var lastFps = 0.0
    }

    private val usbReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val device = deviceFrom(intent)
            when (intent.action) {
                ACTION_PERMISSION ->
                    if (intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false) && device != null) connect(device)
                    else log("Izin USB ditolak. Ketuk Sambungkan lalu pilih Izinkan.")
                UsbManager.ACTION_USB_DEVICE_DETACHED ->
                    if (device?.vendorId == PtpUsb.CANON_VENDOR_ID) {
                        log("Kabel kamera terlepas atau kamera mati")
                        worker.execute { dropConnection() }
                    }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        usbManager = getSystemService(Context.USB_SERVICE) as UsbManager
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(buildLayout())

        val filter = IntentFilter(ACTION_PERMISSION).apply { addAction(UsbManager.ACTION_USB_DEVICE_DETACHED) }
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(usbReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        else @Suppress("UnspecifiedRegisterReceiverFlag") registerReceiver(usbReceiver, filter)

        log("Tablet: ${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
        findAndConnect()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == UsbManager.ACTION_USB_DEVICE_ATTACHED) {
            log("Kamera dicolokkan")
            findAndConnect()
        }
    }

    override fun onStop() {
        super.onStop()
        // Do not leave the camera sensor running while the app is in the background.
        worker.execute { guard("Hentikan live view") { camera?.let { if (it.liveViewOn) stopLive(it) } } }
    }

    override fun onDestroy() {
        unregisterReceiver(usbReceiver)
        worker.execute { dropConnection() }
        worker.shutdown()
        super.onDestroy()
    }

    // ---- connection -------------------------------------------------------------------------------------------------

    private fun findAndConnect() {
        val device = usbManager.deviceList.values.firstOrNull { it.vendorId == PtpUsb.CANON_VENDOR_ID }
        if (device == null) {
            setStatus("Kamera Canon belum terdeteksi")
            log("Tidak ada kamera Canon di USB. Cek kabel, adaptor OTG, dan pastikan kamera menyala.")
            return
        }
        log("Terdeteksi: ${device.productName ?: "Canon"} (product id 0x%04X)".format(device.productId))
        if (usbManager.hasPermission(device)) {
            connect(device)
        } else {
            val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
            val intent = Intent(ACTION_PERMISSION).setPackage(packageName)
            usbManager.requestPermission(device, PendingIntent.getBroadcast(this, 0, intent, flags))
        }
    }

    private fun connect(device: UsbDevice) = worker.execute {
        if (camera != null) return@execute
        guard("Sambungkan") {
            val usb = PtpUsb.open(usbManager, device)
            val eos = CanonEos(usb, ::log)
            try {
                eos.open()
            } catch (error: Exception) {
                eos.close()
                throw error
            }
            camera = eos
            stats.connects++
            setStatus("Tersambung: ${device.productName ?: "Canon"}")
            log("Sesi kamera terbuka (sambungan ke-${stats.connects})")
            scheduleTick(0)
        }
    }

    /** Worker thread only. */
    private fun dropConnection() {
        val current = camera ?: return
        camera = null
        stats.disconnects++
        runCatching { current.close() }
        setStatus("Terputus")
    }

    // ---- live view and idle polling ----------------------------------------------------------------------------------

    private fun scheduleTick(delayMs: Long) {
        if (tickScheduled) return
        tickScheduled = true
        worker.schedule(Runnable { tick() }, delayMs, TimeUnit.MILLISECONDS)
    }

    private fun tick() {
        tickScheduled = false
        val eos = camera ?: return
        var delay = 500L
        guard("Komunikasi kamera") {
            val now = SystemClock.elapsedRealtime()
            if (now - lastEventPoll > 500) {
                eos.pollEvents()
                lastEventPoll = now
            }
            if (now - lastKeepAwake > 30000) {
                eos.keepAwake()
                lastKeepAwake = now
            }
            if (eos.liveViewOn) {
                delay = readFrame(eos)
            }
        }
        if (camera != null) scheduleTick(delay)
    }

    /** Returns how long to wait before the next frame. */
    private fun readFrame(eos: CanonEos): Long {
        val (jpeg, code) = eos.liveViewFrame()
        val bitmap = jpeg?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
        if (bitmap == null) {
            if (code != lastFrameError) {
                lastFrameError = code
                log("Frame belum siap (kode 0x%04X)".format(code))
            }
            return 100
        }
        val now = SystemClock.elapsedRealtime()
        if (frames == 0) {
            firstFrameAt = now
            log("Frame pertama ${bitmap.width}x${bitmap.height} setelah ${now - liveStartedAt} ms")
        }
        frames++
        if (frames > 30) {
            stats.lastFps = (frames - 1) * 1000.0 / (now - firstFrameAt).coerceAtLeast(1)
            stats.bestFps = maxOf(stats.bestFps, stats.lastFps)
        }
        runOnUiThread { preview.setImageBitmap(bitmap) }
        if (frames % 30 == 0) setStatus("Live view %.1f fps".format(stats.lastFps))
        return 10
    }

    private fun toggleLiveView() = worker.execute {
        val eos = camera ?: return@execute log("Kamera belum tersambung")
        guard("Live view") {
            if (eos.liveViewOn) {
                stopLive(eos)
            } else {
                frames = 0
                lastFrameError = 0
                liveStartedAt = SystemClock.elapsedRealtime()
                eos.startLiveView()
                log("Live view dinyalakan")
                scheduleTick(0)
            }
        }
    }

    private fun stopLive(eos: CanonEos) {
        eos.stopLiveView()
        log("Live view dimatikan setelah $frames frame, rata-rata %.1f fps".format(stats.lastFps))
        setStatus("Tersambung")
    }

    // ---- capture ------------------------------------------------------------------------------------------------------

    private fun shootOnce() = worker.execute { shoot() }

    /** Each shot is its own task, so live view keeps running between shots (as in a real photobooth session). */
    private fun shootSeries(remaining: Int, total: Int) {
        worker.schedule(Runnable {
            if (camera == null) {
                log("Seri berhenti di jepretan ${total - remaining + 1}: kamera terputus")
            } else {
                log("Seri: jepretan ${total - remaining + 1} dari $total")
                shoot()
                if (remaining > 1) shootSeries(remaining - 1, total) else log("Seri $total jepretan selesai")
            }
        }, 3, TimeUnit.SECONDS)
    }

    /** Worker thread only. */
    private fun shoot() {
        val eos = camera ?: return log("Kamera belum tersambung")
        val started = SystemClock.elapsedRealtime()
        var success = false
        guard("Jepret") {
            val photo = eos.capture()
            val total = SystemClock.elapsedRealtime() - started
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(photo.jpeg, 0, photo.jpeg.size, bounds)
            val name = "uji-" + SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(Date()) + ".jpg"
            File(getExternalFilesDir(null), name).writeBytes(photo.jpeg)
            stats.shotsOk++
            stats.captureMs.add(total)
            stats.photoSize = "${bounds.outWidth}x${bounds.outHeight}, %.1f MB".format(photo.jpeg.size / 1048576.0)
            log("OK ${stats.photoSize}: total $total ms (file muncul ${photo.shutterToEventMs} ms, unduh ${photo.downloadMs} ms)")
            val small = BitmapFactory.Options().apply { inSampleSize = 8 }
            val thumbnail = BitmapFactory.decodeByteArray(photo.jpeg, 0, photo.jpeg.size, small)
            runOnUiThread { lastPhoto.setImageBitmap(thumbnail) }
            success = true
        }
        if (!success) stats.shotsFailed++
    }

    /**
     * Runs a camera step. A refusal from the camera keeps the connection; any other failure (cable, timeout) means the
     * PTP stream can no longer be trusted, so the connection is dropped and the operator reconnects.
     */
    private fun guard(step: String, block: () -> Unit) {
        try {
            block()
        } catch (refused: CameraRefused) {
            log("$step: ${refused.message}")
        } catch (error: Exception) {
            log("$step gagal: ${error.javaClass.simpleName}: ${error.message}")
            dropConnection()
        }
    }

    // ---- report and UI -------------------------------------------------------------------------------------------------

    private fun shareReport() = worker.execute {
        val times = stats.captureMs
        val summary = buildString {
            appendLine("LAPORAN UJI KAMERA STUDIODO (0A)")
            appendLine("Tablet: ${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE}")
            appendLine("Sambungan berhasil: ${stats.connects}, terputus: ${stats.disconnects}")
            appendLine("Live view: terakhir %.1f fps, terbaik %.1f fps".format(stats.lastFps, stats.bestFps))
            appendLine("Jepret: ${stats.shotsOk} berhasil, ${stats.shotsFailed} gagal")
            if (times.isNotEmpty()) appendLine("Waktu jepret ke file (ms): min ${times.min()}, rata-rata ${times.average().toLong()}, maks ${times.max()}")
            appendLine("Ukuran foto terakhir: ${stats.photoSize.ifEmpty { "-" }}")
            appendLine()
            appendLine("LOG")
            synchronized(logLines) { logLines.forEach { appendLine(it) } }
        }
        runOnUiThread {
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, summary)
            startActivity(Intent.createChooser(send, "Kirim laporan uji"))
        }
    }

    private fun log(message: String) {
        val line = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date()) + "  " + message
        android.util.Log.i("CamTest", message)
        val text = synchronized(logLines) {
            logLines.addLast(line)
            while (logLines.size > 300) logLines.removeFirst()
            logLines.toList().takeLast(60).asReversed().joinToString("\n")
        }
        runOnUiThread { logView.text = text }
    }

    private fun setStatus(message: String) = runOnUiThread { status.text = message }

    private fun deviceFrom(intent: Intent): UsbDevice? =
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
        else @Suppress("DEPRECATION") intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)

    private fun buildLayout(): View {
        val pad = (12 * resources.displayMetrics.density).toInt()
        status = TextView(this).apply {
            textSize = 20f
            setTextColor(Color.WHITE)
            text = "Memulai..."
        }
        preview = ImageView(this).apply {
            setBackgroundColor(Color.BLACK)
            scaleType = ImageView.ScaleType.FIT_CENTER
        }
        lastPhoto = ImageView(this).apply { scaleType = ImageView.ScaleType.FIT_CENTER }
        logView = TextView(this).apply {
            textSize = 12f
            setTextColor(Color.LTGRAY)
            setTextIsSelectable(true)
        }

        fun button(label: String, action: () -> Unit) = Button(this).apply {
            text = label
            isAllCaps = false
            setOnClickListener { action() }
        }

        fun row(vararg buttons: Button) = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            buttons.forEach { addView(it, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f)) }
        }

        val logScroll = ScrollView(this).apply { addView(logView) }
        val bottom = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            addView(lastPhoto, LinearLayout.LayoutParams(0, MATCH_PARENT, 1f))
            addView(logScroll, LinearLayout.LayoutParams(0, MATCH_PARENT, 2f))
        }

        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            fitsSystemWindows = true
            setBackgroundColor(Color.rgb(16, 16, 22))
            setPadding(pad, pad, pad, pad)
            addView(status)
            addView(preview, LinearLayout.LayoutParams(MATCH_PARENT, 0, 3f))
            addView(row(button("Sambungkan") { findAndConnect() }, button("Live view on/off") { toggleLiveView() }, button("Jepret") { shootOnce() }))
            addView(row(button("Tes 20x jepret") { shootSeries(20, 20) }, button("Kirim laporan") { shareReport() }))
            addView(bottom, LinearLayout.LayoutParams(MATCH_PARENT, 0, 2f))
        }
    }

    private companion object {
        const val ACTION_PERMISSION = "id.studiodo.camtest.USB_PERMISSION"
    }
}
