package id.studiodo.camtest

import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import java.io.IOException

/** Result of one PTP transaction. */
class PtpResult(val code: Int, val params: IntArray, val data: ByteArray) {
    val ok get() = code == Ptp.RC_OK
}

/**
 * Blocking PTP-over-bulk transport. Not thread safe: the caller runs everything on one worker thread.
 * After an IOException the stream may be out of step, so the caller must close and reconnect.
 */
class PtpUsb private constructor(
    private val connection: UsbDeviceConnection,
    private val usbInterface: UsbInterface,
    private val bulkIn: UsbEndpoint,
    private val bulkOut: UsbEndpoint,
) {
    private var transactionId = 0
    private val chunk = ByteArray(CHUNK)
    /** Bytes that arrived after the end of the previous container, if the camera packed two into one transfer. */
    private var leftover = ByteArray(0)

    fun transact(code: Int, vararg params: Int, dataOut: ByteArray? = null, timeoutMs: Int = 5000): PtpResult {
        val id = transactionId++
        write(PtpCodec.command(code, id, *params), timeoutMs)
        if (dataOut != null) write(PtpCodec.dataContainer(code, id, dataOut), timeoutMs)

        var data = ByteArray(0)
        while (true) {
            val container = readContainer(timeoutMs)
            val header = PtpCodec.header(container)
            when (header.type) {
                Ptp.TYPE_DATA -> data = container.copyOfRange(Ptp.HEADER, container.size)
                Ptp.TYPE_RESPONSE -> {
                    if (header.transactionId != id) throw IOException("Balasan PTP tidak berurutan (${header.transactionId} vs $id)")
                    return PtpResult(header.code, PtpCodec.responseParams(container), data)
                }
                else -> throw IOException("Tipe container PTP tidak dikenal: ${header.type}")
            }
        }
    }

    private fun write(bytes: ByteArray, timeoutMs: Int) {
        val sent = connection.bulkTransfer(bulkOut, bytes, bytes.size, timeoutMs)
        if (sent != bytes.size) throw IOException("Gagal mengirim ke kamera ($sent dari ${bytes.size} byte)")
    }

    private fun readChunk(timeoutMs: Int): ByteArray {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (true) {
            val read = connection.bulkTransfer(bulkIn, chunk, chunk.size, timeoutMs)
            if (read > 0) return chunk.copyOf(read)
            // 0 = zero-length packet that ends a transfer; anything negative is an error or timeout.
            if (read < 0 || System.currentTimeMillis() > deadline) throw IOException("Kamera tidak membalas (timeout atau kabel terlepas)")
        }
    }

    private fun readContainer(timeoutMs: Int): ByteArray {
        var first = leftover
        leftover = ByteArray(0)
        while (first.size < Ptp.HEADER) first += readChunk(timeoutMs)

        val length = PtpCodec.header(first).length
        if (length < Ptp.HEADER || length > MAX_CONTAINER) throw IOException("Panjang container tidak masuk akal: $length")

        val container = ByteArray(length)
        var filled = minOf(first.size, length)
        first.copyInto(container, 0, 0, filled)
        if (first.size > length) leftover = first.copyOfRange(length, first.size)

        while (filled < length) {
            val next = readChunk(timeoutMs)
            val take = minOf(next.size, length - filled)
            next.copyInto(container, filled, 0, take)
            filled += take
            if (next.size > take) leftover = next.copyOfRange(take, next.size)
        }
        return container
    }

    fun close() {
        connection.releaseInterface(usbInterface)
        connection.close()
    }

    companion object {
        private const val CHUNK = 16 * 1024
        private const val MAX_CONTAINER = 100 * 1024 * 1024
        const val CANON_VENDOR_ID = 0x04A9

        fun open(manager: UsbManager, device: UsbDevice): PtpUsb {
            for (i in 0 until device.interfaceCount) {
                val usbInterface = device.getInterface(i)
                if (usbInterface.interfaceClass != UsbConstants.USB_CLASS_STILL_IMAGE) continue
                val endpoints = (0 until usbInterface.endpointCount).map { usbInterface.getEndpoint(it) }
                    .filter { it.type == UsbConstants.USB_ENDPOINT_XFER_BULK }
                val bulkIn = endpoints.firstOrNull { it.direction == UsbConstants.USB_DIR_IN } ?: continue
                val bulkOut = endpoints.firstOrNull { it.direction == UsbConstants.USB_DIR_OUT } ?: continue
                val connection = manager.openDevice(device) ?: throw IOException("Android tidak bisa membuka kamera")
                // force = true takes the camera away from Android's own photo-import driver.
                if (!connection.claimInterface(usbInterface, true)) {
                    connection.close()
                    throw IOException("Kamera sedang dipakai aplikasi lain")
                }
                return PtpUsb(connection, usbInterface, bulkIn, bulkOut)
            }
            throw IOException("Perangkat ini tidak punya antarmuka kamera (PTP)")
        }
    }
}
