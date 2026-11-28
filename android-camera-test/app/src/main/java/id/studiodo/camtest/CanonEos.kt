package id.studiodo.camtest

import java.io.IOException

/** A refusal from the camera (as opposed to a broken cable): the connection can still be used. */
class CameraRefused(message: String) : Exception(message)

class CapturedPhoto(val jpeg: ByteArray, val shutterToEventMs: Long, val downloadMs: Long)

/** Canon EOS commands on top of [PtpUsb]. Same single-thread rule as the transport. */
class CanonEos(private val usb: PtpUsb, private val log: (String) -> Unit) {
    private val properties = HashMap<Int, Int>()
    private val newObjects = ArrayDeque<EosEvent.ObjectAdded>()
    private var evfModeBefore: Int? = null
    var liveViewOn = false
        private set

    fun open() {
        var result = usb.transact(Ptp.OC_OPEN_SESSION, 1)
        if (result.code != Ptp.RC_SESSION_ALREADY_OPEN) require(result, "OpenSession")
        result = usb.transact(Ptp.EOS_SET_REMOTE_MODE, 1)
        require(result, "SetRemoteMode")
        require(usb.transact(Ptp.EOS_SET_EVENT_MODE, 1), "SetEventMode")
        // The first reads can be empty; a few polls collect the initial property values.
        repeat(5) {
            pollEvents()
            Thread.sleep(50)
        }
        newObjects.clear()
    }

    fun pollEvents() {
        val result = usb.transact(Ptp.EOS_GET_EVENT)
        if (result.code == Ptp.RC_DEVICE_BUSY) return
        require(result, "GetEvent")
        for (event in PtpCodec.parseEosEvents(result.data)) {
            when (event) {
                is EosEvent.PropChanged -> properties[event.property] = event.value
                is EosEvent.ObjectAdded -> newObjects.addLast(event)
            }
        }
    }

    fun keepAwake() {
        val result = usb.transact(Ptp.EOS_KEEP_DEVICE_ON)
        if (!result.ok) log("KeepDeviceOn ditolak: ${hex(result.code)}")
    }

    fun startLiveView() {
        if (evfModeBefore == null) evfModeBefore = properties[Ptp.EOS_PROP_EVF_MODE]
        if (properties[Ptp.EOS_PROP_EVF_MODE] != 1) setProperty(Ptp.EOS_PROP_EVF_MODE, 1)
        val output = properties[Ptp.EOS_PROP_EVF_OUTPUT] ?: 0
        setProperty(Ptp.EOS_PROP_EVF_OUTPUT, output or Ptp.EVF_OUTPUT_PC)
        liveViewOn = true
    }

    fun stopLiveView() {
        if (!liveViewOn) return
        liveViewOn = false
        val output = properties[Ptp.EOS_PROP_EVF_OUTPUT] ?: Ptp.EVF_OUTPUT_PC
        setProperty(Ptp.EOS_PROP_EVF_OUTPUT, output and Ptp.EVF_OUTPUT_PC.inv())
        evfModeBefore?.let { setProperty(Ptp.EOS_PROP_EVF_MODE, it) }
    }

    /** null = no frame ready yet (normal right after live view starts). */
    fun liveViewFrame(): Pair<ByteArray?, Int> {
        val result = usb.transact(Ptp.EOS_GET_VIEWFINDER, Ptp.VIEWFINDER_PARAM)
        if (!result.ok) return null to result.code
        return PtpCodec.extractViewfinderJpeg(result.data) to result.code
    }

    /** Fires the shutter (the camera saves to its SD card), waits for the new file, then downloads the JPEG. */
    fun capture(): CapturedPhoto {
        pollEvents()
        newObjects.clear()
        val started = System.currentTimeMillis()

        var result = usb.transact(Ptp.EOS_CAPTURE, timeoutMs = 15000)
        var attempts = 0
        while (result.code == Ptp.RC_DEVICE_BUSY && attempts++ < 20) {
            Thread.sleep(200)
            pollEvents()
            result = usb.transact(Ptp.EOS_CAPTURE, timeoutMs = 15000)
        }
        require(result, "Jepret")
        val reason = result.params.firstOrNull() ?: 0
        if (reason != 0) throw CameraRefused("Kamera menolak jepret (kode $reason). Cek fokus (coba lensa MF), kartu SD, dan mode kamera.")

        val deadline = started + 20000
        while (System.currentTimeMillis() < deadline) {
            pollEvents()
            while (newObjects.isNotEmpty()) {
                val added = newObjects.removeFirst()
                val infoResult = usb.transact(Ptp.OC_GET_OBJECT_INFO, added.handle)
                require(infoResult, "GetObjectInfo")
                val info = PtpCodec.parseObjectInfo(infoResult.data)
                if (info.format != Ptp.FORMAT_JPEG) {
                    log("File non-JPEG dilewati (format ${hex(info.format)})")
                    continue
                }
                val eventAt = System.currentTimeMillis()
                val file = usb.transact(Ptp.OC_GET_OBJECT, added.handle, timeoutMs = 20000)
                require(file, "GetObject")
                if (file.data.size.toLong() != info.size) {
                    throw IOException("Unduhan tidak utuh: ${file.data.size} dari ${info.size} byte")
                }
                return CapturedPhoto(file.data, eventAt - started, System.currentTimeMillis() - eventAt)
            }
            Thread.sleep(100)
        }
        throw CameraRefused("Foto tidak muncul dalam 20 detik. Pastikan kartu SD terpasang dan kualitas gambar memuat JPEG.")
    }

    /** Best effort: hand the camera back to its own screen and buttons. */
    fun close() {
        runCatching { stopLiveView() }
        runCatching { usb.transact(Ptp.EOS_SET_REMOTE_MODE, 0, timeoutMs = 1000) }
        runCatching { usb.transact(Ptp.EOS_SET_EVENT_MODE, 0, timeoutMs = 1000) }
        runCatching { usb.transact(Ptp.OC_CLOSE_SESSION, timeoutMs = 1000) }
        usb.close()
    }

    private fun setProperty(property: Int, value: Int) {
        var result = usb.transact(Ptp.EOS_SET_PROPERTY, dataOut = PtpCodec.eosSetPropertyPayload(property, value))
        var attempts = 0
        while (result.code == Ptp.RC_DEVICE_BUSY && attempts++ < 10) {
            Thread.sleep(200)
            result = usb.transact(Ptp.EOS_SET_PROPERTY, dataOut = PtpCodec.eosSetPropertyPayload(property, value))
        }
        if (result.ok) properties[property] = value
        else log("Set properti ${hex(property)}=$value ditolak: ${hex(result.code)}")
    }

    private fun require(result: PtpResult, step: String) {
        if (!result.ok) throw CameraRefused("$step gagal: kode PTP ${hex(result.code)}")
    }

    private fun hex(value: Int) = "0x%04X".format(value)
}
