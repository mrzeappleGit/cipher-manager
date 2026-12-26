package com.cipher.manager

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetLogicTest {

    @Test
    fun serverBaseStripsQueryAndFragment() {
        assertEquals("http://192.168.1.50:4600", serverBase("http://192.168.1.50:4600/?token=abc"))
        assertEquals("https://desktop.tail1.ts.net", serverBase("https://desktop.tail1.ts.net/"))
        assertEquals("http://h:4600", serverBase("http://h:4600/?token=abc#/deck"))
        assertEquals("", serverBase(""))
    }

    @Test
    fun isHostOfMatchesOnlyTheSavedHost() {
        assertTrue(isHostOf("Snapshot.example.com", "https://snapshot.example.com/x"))
        assertFalse(isHostOf("evil.example", "https://snapshot.example.com/"))
        assertFalse(isHostOf("snapshot.example.com.evil.example", "https://snapshot.example.com/"))
        assertFalse(isHostOf("evil.example", ""))
        assertFalse(isHostOf(null, "https://snapshot.example.com/"))
    }

    @Test
    fun tokenOfReadsTheQueryTokenOrEmpty() {
        assertEquals("abc123", tokenOf("http://h:4600/?token=abc123"))
        assertEquals("abc123", tokenOf("http://h:4600/?foo=1&token=abc123#/deck"))
        assertEquals("", tokenOf("https://desktop.tail1.ts.net/"))
    }

    @Test
    fun deepLinkReplacesAnyExistingFragment() {
        assertEquals("http://h:4600/?token=abc#/deck", deepLink("http://h:4600/?token=abc", "deck"))
        assertEquals("http://h:4600/?token=abc#/ask", deepLink("http://h:4600/?token=abc#/deck", "ask"))
        assertEquals("http://h:4600/#/deck", deepLink("http://h:4600/", "/deck"))
    }

    @Test
    fun ageLabelBucketsByMagnitude() {
        val now = 1_000_000_000L
        assertEquals("now", ageLabel(now, now))
        assertEquals("now", ageLabel(now + 5_000, now)) // clock skew reads as fresh
        assertEquals("5m ago", ageLabel(now - 5 * 60_000, now))
        assertEquals("3h ago", ageLabel(now - 3 * 3_600_000, now))
        assertEquals("2d ago", ageLabel(now - 2 * 86_400_000L, now))
    }

    @Test
    fun chronometerBaseShiftsWallClockIntoElapsedRealtime() {
        // Event 10 minutes out, device up for 5 minutes: the base is 15 minutes
        // of uptime, so a counting-down Chronometer shows 10:00.
        assertEquals(900_000L, chronometerBase(600_000L, 0L, 300_000L))
    }

    @Test
    fun parseNowReadsTheDtoAndToleratesAnOlderServer() {
        val full = parseNow(
            """{"event":"in 23m Standup","eventMs":1700000000000,"eventTitle":"Standup",
               "overdue":2,"dueToday":3,"runningJobs":1,"deckLive":true,"ts":1699999999000}"""
        )
        assertEquals(1_700_000_000_000L, full.eventMs)
        assertEquals("Standup", full.eventTitle)
        assertEquals(2, full.overdue)
        assertEquals(3, full.dueToday)
        assertEquals(1, full.runningJobs)
        assertTrue(full.deckLive)

        // Server predating Task 1, and an explicit null when nothing is left today.
        assertNull(parseNow("""{"event":null,"overdue":0,"dueToday":0,"ts":1}""").eventMs)
        assertNull(parseNow("""{"eventMs":null,"eventTitle":null,"ts":1}""").eventTitle)
    }

    private val day = 1_700_000_000_000L // any instant; the tests pass it as "local midnight"
    private fun ev(startH: Double, endH: Double, title: String, url: String? = null) =
        TodayEvent(day + (startH * HOUR_MS).toLong(), day + (endH * HOUR_MS).toLong(), title, url)

    @Test
    fun parseTodayReadsEventsTasksAndNullLinks() {
        val d = parseToday(
            """{"events":[{"startMs":10,"endMs":20,"title":"Sync","url":null},
                          {"startMs":30,"endMs":40,"title":"Demo","url":"https://x"}],
                "tasks":[{"name":"Report","dueMs":5,"url":"https://a"},{"name":"Call","dueMs":6,"url":null}],
                "dataMs":99,"ts":100}"""
        )
        assertEquals(listOf(TodayEvent(10, 20, "Sync", null), TodayEvent(30, 40, "Demo", "https://x")), d.events)
        assertEquals(listOf(TodayTask("Report", 5, "https://a"), TodayTask("Call", 6, null)), d.tasks)
        assertEquals(99L, d.dataMs)
        assertEquals(TodayData(emptyList(), emptyList(), 0), parseToday("{}"))
    }

    @Test
    fun startOfLocalDayIsMidnightInTheGivenZone() {
        val tz = java.util.TimeZone.getTimeZone("America/New_York")
        // 2026-11-16 16:30 EST (UTC-5) -> 2026-11-16 00:00 EST = 05:00 UTC.
        assertEquals(1_794_805_200_000L, startOfLocalDay(1_794_864_600_000L, tz))
    }

    @Test
    fun agendaPicksTheFirstUnfinishedMeetingToday() {
        val events = listOf(
            ev(15.5, 16.0, "Interview"), ev(9.0, 9.5, "Standup"), ev(14.0, 15.0, "Design"), ev(33.0, 34.0, "Tomorrow"),
        )
        val a = agenda(events, day + 14 * HOUR_MS + 1, day) // Design is running
        assertEquals("Design", a.card?.title)
        assertEquals(listOf("Interview"), a.more.map { it.title })
        assertEquals("Tomorrow", a.later?.title)

        // Evening: nothing left today, but tomorrow's first meeting is known.
        val late = agenda(events, day + 20 * HOUR_MS, day)
        assertNull(late.card)
        assertEquals("Tomorrow", late.later?.title)
    }

    @Test
    fun taskViewCountsByLocalDayAndDropsTomorrow() {
        val t = taskView(
            listOf(
                TodayTask("today", day + HOUR_MS, null),
                TodayTask("old", day - 1, null),
                TodayTask("tomorrow", day + DAY_MS, null),
            ),
            day,
        )
        assertEquals(1, t.overdue)
        assertEquals(1, t.dueToday)
        assertEquals(listOf("old", "today"), t.rows.map { it.name })
    }

    @Test
    fun freshnessGoesAmberAfterAnHourAndStaleAfterADay() {
        assertEquals(Freshness.FRESH, freshness(day, day + HOUR_MS))
        assertEquals(Freshness.AGING, freshness(day, day + HOUR_MS + 1))
        assertEquals(Freshness.STALE, freshness(day, day + DAY_MS))
        assertEquals(Freshness.FRESH, freshness(day + 5_000, day)) // clock skew reads as fresh
    }

    @Test
    fun nextTickIsTheCardsNextEdgeOrMidnight() {
        val card = ev(14.0, 15.0, "Design")
        assertEquals(day + 13 * HOUR_MS, nextTickMs(card, day + 10 * HOUR_MS, day)) // countdown appears
        assertEquals(day + 14 * HOUR_MS, nextTickMs(card, day + 13 * HOUR_MS, day)) // it starts
        assertEquals(day + 15 * HOUR_MS, nextTickMs(card, day + 14 * HOUR_MS, day)) // it ends
        assertEquals(day + DAY_MS, nextTickMs(null, day + 20 * HOUR_MS, day)) // the date rolls over
        // A meeting running past midnight still re-renders at midnight.
        assertEquals(day + DAY_MS, nextTickMs(ev(23.5, 24.5, "Late"), day + 23 * HOUR_MS + 40 * 60_000, day))
    }

    @Test
    fun onlyHttpsLinksBecomeIntents() {
        assertEquals("https://teams.microsoft.com/l/x", safeLink("https://teams.microsoft.com/l/x"))
        assertNull(safeLink("intent://evil#Intent;end"))
        assertNull(safeLink("http://plain.example"))
        assertNull(safeLink(null))
    }

    @Test
    fun legTimeoutMsHalvesTheRemainingBudget() {
        assertEquals(5000, legTimeoutMs(10_000L, 0L))
        assertEquals(1000, legTimeoutMs(10_000L, 8_000L))
    }

    @Test
    fun legTimeoutMsReturnsZeroAtOrAfterTheDeadline() {
        assertEquals(0, legTimeoutMs(10_000L, 10_000L))
        assertEquals(0, legTimeoutMs(10_000L, 11_000L))
    }

    @Test
    fun legTimeoutMsReturnsZeroInsideThe250msFloor() {
        assertEquals(0, legTimeoutMs(10_499L, 10_000L)) // half = 249, below the floor
        assertEquals(250, legTimeoutMs(10_500L, 10_000L)) // half = 250, right at the floor
    }

    @Test
    fun parseActingModeUnwrapsTheDoubleEncodedAppState() {
        // load_app_state returns the stored blob as a JSON *string*, or null.
        assertTrue(parseActingMode("\"{\\\"actingMode\\\":true}\""))
        assertTrue(!parseActingMode("\"{\\\"actingMode\\\":false}\""))
        assertTrue(!parseActingMode("\"{}\""))
        assertTrue(!parseActingMode("null"))

        // Malformed or truncated bodies must fail closed, not throw: actingMode
        // gates execution.
        assertTrue(!parseActingMode(""))
        assertTrue(!parseActingMode("{"))
        assertTrue(!parseActingMode("\"abc"))
        assertTrue(!parseActingMode("[]"))
    }

    @Test
    fun mayRunTreatsNoAnswerAsNoPermission() {
        // The line that decides whether the widget asks the PC to run anything.
        // serve refuses too while acting mode is off. A null body — unreachable PC,
        // non-2xx, or the refresh budget already spent — must not read as yes.
        assertTrue(!mayRun(null))
        assertTrue(!mayRun(""))
        assertTrue(!mayRun("\"{\\\"actingMode\\\":false}\""))
        assertTrue(mayRun("\"{\\\"actingMode\\\":true}\""))
    }

    @Test
    fun onlyA401CountsAsRevoked() {
        // Revocation must be distinguishable from the PC merely being down: a
        // revoked token never succeeds again, so the widgets have to drop it
        // and ask to pair, while a transport failure keeps the cache.
        assertTrue(isRevoked(401))
        assertTrue(!isRevoked(0)) // never completed — offline, not refused
        assertTrue(!isRevoked(200))
        assertTrue(!isRevoked(403)) // serve uses 403 for CSRF, not revocation
        assertTrue(!isRevoked(500))
    }

    @Test
    fun aRelayGatewayErrorMeansThePcIsDown() {
        assertTrue(pcAnswered(200))
        assertTrue(pcAnswered(401)) // the PC refused us, but it is there
        assertTrue(pcAnswered(500)) // serve's own error, still the PC
        assertTrue(!pcAnswered(0)) // never completed
        assertTrue(!pcAnswered(502)) // relay up, tunnel or PC down
        assertTrue(!pcAnswered(504))
    }

    @Test
    fun rowPlanDropsTasksBeforeMeetings() {
        assertEquals(RowPlan(0, false, 0), rowPlan(110, 3, 3)) // only the card fits
        assertEquals(RowPlan(2, false, 0), rowPlan(TODAY_CHROME_DP + 2 * TODAY_ROW_DP, 3, 3))
        assertEquals(RowPlan(3, true, 1), rowPlan(TODAY_CHROME_DP + 5 * TODAY_ROW_DP, 3, 3))
        assertEquals(RowPlan(1, true, 3), rowPlan(4000, 1, 9)) // caps: 3 names, 7 rows
        assertEquals(RowPlan(0, false, 0), rowPlan(4000, 0, 0)) // no heading over nothing
    }
}
