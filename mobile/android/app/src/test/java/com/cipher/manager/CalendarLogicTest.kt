package com.cipher.manager

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CalendarLogicTest {

    private fun feed(vararg body: String, prodId: String = "-//cipherManager//CalendarExport//EN") =
        (listOf("BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:$prodId") + body + "END:VCALENDAR")
            .joinToString("\r\n", postfix = "\r\n")

    private val timed = arrayOf(
        "BEGIN:VEVENT", "UID:a-1", "DTSTAMP:20300101T000000Z",
        "DTSTART:20300102T100000Z", "DTEND:20300102T103000Z",
        "SUMMARY:Plan\\, review\\; ship", "LOCATION:Room 1",
        "DESCRIPTION:Line one\\nC:\\\\new", "ATTENDEE:mailto:hidden@invalid", "END:VEVENT",
    )

    @Test
    fun readsATimedEventAndUndoesTheEscaping() {
        val e = parseBridge(feed(*timed))!!.single()
        assertEquals(1_893_578_400_000L, e.startMs)
        assertEquals(1_893_580_200_000L, e.endMs)
        assertEquals(false, e.allDay)
        assertEquals("Plan, review; ship", e.title)
        assertEquals("Room 1", e.location)
        assertEquals("Line one\nC:\\new", e.description)
    }

    @Test
    fun allDayEventsLandOnUtcMidnightAsAndroidWants() {
        val e = parseBridge(
            feed(
                "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20300103", "DTEND;VALUE=DATE:20300104",
                "SUMMARY:Day off", "END:VEVENT",
            )
        )!!.single()
        assertEquals(true, e.allDay)
        assertEquals(1_893_628_800_000L, e.startMs)
        assertEquals(1_893_715_200_000L, e.endMs)
    }

    @Test
    fun aJoinLinkMissingFromTheTextIsPutOnTop() {
        fun described(text: String) = parseBridge(
            feed(
                "BEGIN:VEVENT", "DTSTART:20300102T100000Z", "DTEND:20300102T103000Z", "SUMMARY:x",
                "DESCRIPTION:$text", "CONFERENCE:https://zoom.us/j/1", "END:VEVENT",
            )
        )!!.single().description
        assertEquals("https://zoom.us/j/1\n\nAgenda", described("Agenda"))
        assertEquals("Join https://zoom.us/j/1", described("Join https://zoom.us/j/1"))
    }

    @Test
    fun anythingButACompleteBridgeFeedIsRefused() {
        assertNull(parseBridge("<html>502 Bad Gateway</html>"))
        assertNull(parseBridge("")) // an upload caught halfway
        assertNull(parseBridge(feed(*timed).substringBefore("END:VCALENDAR")))
        assertNull(parseBridge(feed(*timed, prodId = "-//Google Inc//Google Calendar//EN")))
        assertNull(parseBridge(feed("BEGIN:VEVENT", "DTSTART:garbage", "DTEND:garbage", "END:VEVENT")))
        assertEquals(emptyList<BridgeEvent>(), parseBridge(feed())) // a free fortnight is real
    }

    @Test
    fun aNewTimestampAloneIsNotAChange() {
        val later = timed.map { if (it.startsWith("DTSTAMP")) "DTSTAMP:20300101T000500Z" else it }
        assertEquals(parseBridge(feed(*timed)), parseBridge(feed(*later.toTypedArray())))
    }

    @Test
    fun feedUrlsComeFromTheDoubleEncodedSettings() {
        assertEquals(
            listOf("https://h/a.ics"),
            parseFeedUrls(""""{\"icsUrls\":[\" https://h/a.ics \",\"http://h/b.ics\",\"\"]}""""),
        )
        assertEquals(emptyList<String>(), parseFeedUrls("null"))
        assertEquals(emptyList<String>(), parseFeedUrls("nonsense"))
    }
}
