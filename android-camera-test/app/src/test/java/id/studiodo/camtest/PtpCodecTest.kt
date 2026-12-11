package id.studiodo.camtest

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class PtpCodecTest {
    private fun bytes(vararg values: Int) = ByteArray(values.size) { values[it].toByte() }

    private fun ints(vararg values: Int): ByteArray {
        val buffer = ByteBuffer.allocate(values.size * 4).order(ByteOrder.LITTLE_ENDIAN)
        values.forEach { buffer.putInt(it) }
        return buffer.array()
    }

    @Test
    fun commandIsLittleEndian() {
        assertArrayEquals(
            bytes(0x10, 0, 0, 0, 1, 0, 0x14, 0x91, 7, 0, 0, 0, 1, 0, 0, 0),
            PtpCodec.command(Ptp.EOS_SET_REMOTE_MODE, 7, 1),
        )
    }

    @Test
    fun setPropertyDataContainerIs24Bytes() {
        val container = PtpCodec.dataContainer(Ptp.EOS_SET_PROPERTY, 3, PtpCodec.eosSetPropertyPayload(Ptp.EOS_PROP_EVF_OUTPUT, 2))
        val header = PtpCodec.header(container)
        assertEquals(24, container.size)
        assertEquals(24, header.length)
        assertEquals(Ptp.TYPE_DATA, header.type)
        assertEquals(Ptp.EOS_SET_PROPERTY, header.code)
        assertArrayEquals(ints(12, 0xD1B0, 2), container.copyOfRange(12, 24))
    }

    @Test
    fun parsesObjectAddedAndPropertyEventsAndSkipsUnknownOnes() {
        val unknown = ints(12, 0xC199, 5)
        val prop = ints(16, Ptp.EOS_EVENT_PROP_CHANGED, Ptp.EOS_PROP_EVF_MODE, 1)
        // 20-byte record: handle, storage id, format (u16) and two unused bytes
        val added = ints(20, Ptp.EOS_EVENT_OBJECT_ADDED, 0x1234, 0x00020001, Ptp.FORMAT_JPEG)

        assertEquals(
            listOf(
                EosEvent.PropChanged(Ptp.EOS_PROP_EVF_MODE, 1),
                EosEvent.ObjectAdded(0x1234, 0x00020001, Ptp.FORMAT_JPEG),
            ),
            PtpCodec.parseEosEvents(unknown + prop + added),
        )
    }

    @Test
    fun stopsAtABrokenEventLength() {
        assertEquals(emptyList<EosEvent>(), PtpCodec.parseEosEvents(ints(0, 0)))
        assertEquals(emptyList<EosEvent>(), PtpCodec.parseEosEvents(ints(999, Ptp.EOS_EVENT_PROP_CHANGED)))
    }

    @Test
    fun findsTheJpegBlockInALiveViewPayload() {
        val jpeg = bytes(0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 0xFF, 0xD9)
        val payload = ints(12, 4, 1) + ints(8 + jpeg.size, 1) + jpeg
        assertArrayEquals(jpeg, PtpCodec.extractViewfinderJpeg(payload))
    }

    @Test
    fun fallsBackToJpegMarkers() {
        val jpeg = bytes(0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 0xFF, 0xD9)
        assertArrayEquals(jpeg, PtpCodec.extractViewfinderJpeg(bytes(9, 9, 9) + jpeg + bytes(0, 0)))
        assertNull(PtpCodec.extractViewfinderJpeg(ints(8, 7)))
    }

    @Test
    fun readsFormatAndSizeFromObjectInfo() {
        val info = PtpCodec.parseObjectInfo(ints(0x00020001, Ptp.FORMAT_JPEG, 4_700_000))
        assertEquals(Ptp.FORMAT_JPEG, info.format)
        assertEquals(4_700_000L, info.size)
    }
}
