package id.studiodo.camtest

import java.nio.ByteBuffer
import java.nio.ByteOrder

/*
 * Pure PTP byte handling (no Android classes) so it can be unit-tested on the PC.
 * Everything on the wire is little-endian. A bulk container is:
 *   u32 length | u16 type | u16 code | u32 transactionId | payload
 *
 * Canon EOS constants and layouts were taken from two open-source implementations:
 *   - michaelzoech/remoteyourcam-usb (Apache-2.0): events, live view, set property, capture
 *   - gphoto/libgphoto2 camlibs/ptp2 (LGPL): opcode values and open order
 * Only protocol facts were used; no code was copied.
 */
object Ptp {
    const val HEADER = 12

    const val TYPE_COMMAND = 1
    const val TYPE_DATA = 2
    const val TYPE_RESPONSE = 3

    // Standard PTP operations
    const val OC_OPEN_SESSION = 0x1002
    const val OC_CLOSE_SESSION = 0x1003
    const val OC_GET_OBJECT_INFO = 0x1008
    const val OC_GET_OBJECT = 0x1009

    // Canon EOS operations
    const val EOS_CAPTURE = 0x910F
    const val EOS_SET_PROPERTY = 0x9110
    const val EOS_SET_REMOTE_MODE = 0x9114
    const val EOS_SET_EVENT_MODE = 0x9115
    const val EOS_GET_EVENT = 0x9116
    const val EOS_KEEP_DEVICE_ON = 0x911D
    const val EOS_GET_VIEWFINDER = 0x9153

    const val RC_OK = 0x2001
    const val RC_DEVICE_BUSY = 0x2019
    const val RC_SESSION_ALREADY_OPEN = 0x201E

    // Canon EOS events and properties
    const val EOS_EVENT_OBJECT_ADDED = 0xC181
    const val EOS_EVENT_PROP_CHANGED = 0xC189
    const val EOS_PROP_EVF_OUTPUT = 0xD1B0
    const val EOS_PROP_EVF_MODE = 0xD1B3
    const val EVF_OUTPUT_PC = 0x02

    const val FORMAT_JPEG = 0x3801

    const val VIEWFINDER_PARAM = 0x100000
}

class ContainerHeader(val length: Int, val type: Int, val code: Int, val transactionId: Int)

sealed class EosEvent {
    data class ObjectAdded(val handle: Int, val storageId: Int, val format: Int) : EosEvent()
    data class PropChanged(val property: Int, val value: Int) : EosEvent()
}

class ObjectInfo(val format: Int, val size: Long)

object PtpCodec {
    private fun le(bytes: ByteArray): ByteBuffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)

    fun command(code: Int, transactionId: Int, vararg params: Int): ByteArray {
        val out = ByteArray(Ptp.HEADER + params.size * 4)
        val buffer = le(out)
        buffer.putInt(out.size).putShort(Ptp.TYPE_COMMAND.toShort()).putShort(code.toShort()).putInt(transactionId)
        params.forEach { buffer.putInt(it) }
        return out
    }

    fun dataContainer(code: Int, transactionId: Int, payload: ByteArray): ByteArray {
        val out = ByteArray(Ptp.HEADER + payload.size)
        le(out).putInt(out.size).putShort(Ptp.TYPE_DATA.toShort()).putShort(code.toShort()).putInt(transactionId).put(payload)
        return out
    }

    fun header(bytes: ByteArray): ContainerHeader {
        require(bytes.size >= Ptp.HEADER) { "Container PTP terlalu pendek (${bytes.size} byte)" }
        val buffer = le(bytes)
        val length = buffer.int
        val type = buffer.short.toInt() and 0xFFFF
        val code = buffer.short.toInt() and 0xFFFF
        return ContainerHeader(length, type, code, buffer.int)
    }

    fun responseParams(container: ByteArray): IntArray {
        val buffer = le(container)
        val count = ((container.size - Ptp.HEADER) / 4).coerceAtLeast(0)
        return IntArray(count) { buffer.getInt(Ptp.HEADER + it * 4) }
    }

    /** Payload of the EOS "set property" data phase: u32 block length (12), u32 property, u32 value. */
    fun eosSetPropertyPayload(property: Int, value: Int): ByteArray {
        val out = ByteArray(12)
        le(out).putInt(12).putInt(property).putInt(value)
        return out
    }

    /** EOS event records: u32 length (counts the whole record), u32 type, then data. Read until the payload ends. */
    fun parseEosEvents(payload: ByteArray): List<EosEvent> {
        val buffer = le(payload)
        val events = mutableListOf<EosEvent>()
        var offset = 0
        while (offset + 8 <= payload.size) {
            val length = buffer.getInt(offset)
            if (length < 8 || length > payload.size - offset) break
            when (buffer.getInt(offset + 4)) {
                Ptp.EOS_EVENT_OBJECT_ADDED -> if (length >= 18) {
                    events.add(
                        EosEvent.ObjectAdded(
                            handle = buffer.getInt(offset + 8),
                            storageId = buffer.getInt(offset + 12),
                            format = buffer.getShort(offset + 16).toInt() and 0xFFFF,
                        ),
                    )
                }
                Ptp.EOS_EVENT_PROP_CHANGED -> if (length >= 16) {
                    events.add(EosEvent.PropChanged(buffer.getInt(offset + 8), buffer.getInt(offset + 12)))
                }
            }
            offset += length
        }
        return events
    }

    /**
     * Live view payload is a list of blocks: u32 length (includes this 8-byte header), u32 type; type 1 is the JPEG.
     * If the block list does not match, fall back to searching for the JPEG start/end markers.
     */
    fun extractViewfinderJpeg(payload: ByteArray): ByteArray? {
        val buffer = le(payload)
        var offset = 0
        while (offset + 8 <= payload.size) {
            val length = buffer.getInt(offset)
            if (length < 8 || length > payload.size - offset) break
            if (buffer.getInt(offset + 4) == 1 && isJpegAt(payload, offset + 8)) {
                return payload.copyOfRange(offset + 8, offset + length)
            }
            offset += length
        }
        val start = (0 until payload.size - 2).firstOrNull { isJpegAt(payload, it) } ?: return null
        var end = payload.size - 2
        while (end > start) {
            if (payload[end] == 0xFF.toByte() && payload[end + 1] == 0xD9.toByte()) {
                return payload.copyOfRange(start, end + 2)
            }
            end--
        }
        return null
    }

    private fun isJpegAt(bytes: ByteArray, i: Int): Boolean =
        i + 2 < bytes.size && bytes[i] == 0xFF.toByte() && bytes[i + 1] == 0xD8.toByte() && bytes[i + 2] == 0xFF.toByte()

    /** Start of the standard ObjectInfo dataset: u32 storageId, u16 format, u16 protection, u32 compressed size. */
    fun parseObjectInfo(payload: ByteArray): ObjectInfo {
        require(payload.size >= 12) { "ObjectInfo terlalu pendek" }
        val buffer = le(payload)
        return ObjectInfo(
            format = buffer.getShort(4).toInt() and 0xFFFF,
            size = buffer.getInt(8).toLong() and 0xFFFFFFFFL,
        )
    }
}
