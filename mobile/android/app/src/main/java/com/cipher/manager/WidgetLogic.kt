package com.cipher.manager

import java.util.Calendar
import java.util.TimeZone
import org.json.JSONObject
import org.json.JSONTokener

// Pure display/parsing logic for the home-screen widgets. No Android imports:
// this file is unit-tested on the JVM, and everything that touches the
// framework lives in Widgets.kt.

/** Scheme + host + port of the saved server URL, with no trailing slash. */
fun serverBase(savedUrl: String): String =
    savedUrl.substringBefore('#').substringBefore('?').trimEnd('/')

/** The `token` query parameter of the saved URL, or "" for a tokenless bind. */
fun tokenOf(savedUrl: String): String =
    savedUrl.substringBefore('#')
        .substringAfter('?', "")
        .split('&')
        .firstOrNull { it.startsWith("token=") }
        ?.removePrefix("token=")
        ?: ""

/** Whether [host] is the host of the saved URL. A login or the microphone goes nowhere else. */
fun isHostOf(host: String?, savedUrl: String): Boolean =
    !host.isNullOrBlank() && host.equals(runCatching { java.net.URL(savedUrl).host }.getOrNull(), ignoreCase = true)

/** The saved URL pointed at an SPA route. HashRouter, so this never hits the server. */
fun deepLink(savedUrl: String, route: String): String =
    savedUrl.substringBefore('#') + "#/" + route.trimStart('/')

/**
 * Whether an HTTP status means the PC itself answered. Through the server
 * relay a switched-off PC is not a network error: the relay answers for it
 * with 502/503/504, which must count as "unreachable" or the app would sit on
 * a gateway error page instead of falling back to the cloud snapshot.
 */
fun pcAnswered(status: Int): Boolean = status in 1..501

/** How stale a cached payload is, for the widget header. */
fun ageLabel(tsMs: Long, nowMs: Long): String {
    val s = (nowMs - tsMs) / 1000
    return when {
        s < 90 -> "now"
        s < 3600 -> "${s / 60}m ago"
        s < 86_400 -> "${s / 3600}h ago"
        else -> "${s / 86_400}d ago"
    }
}

/**
 * Chronometer counts in SystemClock.elapsedRealtime(), not wall clock, so a
 * wall-clock instant has to be shifted into that timebase before it can be a
 * countdown base.
 */
fun chronometerBase(eventMs: Long, nowMs: Long, elapsedRealtimeMs: Long): Long =
    elapsedRealtimeMs + (eventMs - nowMs)

data class NowData(
    val eventMs: Long?,
    val eventTitle: String?,
    val overdue: Int,
    val dueToday: Int,
    val runningJobs: Int,
    val deckLive: Boolean,
    val ts: Long,
)

/**
 * Per-phase timeout for the next network leg of a widget refresh, or 0 when
 * there is not enough budget left to bother.
 *
 * Halving what remains is what stops a stalled leg from starving the ones
 * after it: a leg that burns its whole slice leaves the next call returning 0,
 * so the leg count is bounded rather than each leg getting a fresh 6s.
 *
 * Not a hard wall-clock bound. readTimeout is SO_TIMEOUT, i.e. per blocking
 * read, and reading the status line and the body are separate reads, so a
 * server dribbling bytes just under the timeout can exceed the deadline. Fine
 * for small JSON with a Content-Length over a LAN or tailnet, where a dead
 * link stalls once and throws. A true bound would need a watchdog thread.
 */
fun legTimeoutMs(deadlineMs: Long, nowMs: Long): Int {
    val remaining = deadlineMs - nowMs
    val half = remaining / 2
    return if (half < 250) 0 else half.toInt()
}

/** Parses GET /api/g2/now. `isNull` also covers an absent key, i.e. an older server. */
fun parseNow(json: String): NowData {
    val o = JSONObject(json)
    return NowData(
        eventMs = if (o.isNull("eventMs")) null else o.getLong("eventMs"),
        eventTitle = if (o.isNull("eventTitle")) null else o.getString("eventTitle"),
        overdue = o.optInt("overdue"),
        dueToday = o.optInt("dueToday"),
        runningJobs = o.optInt("runningJobs"),
        deckLive = o.optBoolean("deckLive"),
        ts = o.optLong("ts"),
    )
}

const val HOUR_MS = 3_600_000L
const val DAY_MS = 86_400_000L

data class TodayEvent(val startMs: Long, val endMs: Long, val title: String, val url: String?)
data class TodayTask(val name: String, val dueMs: Long, val url: String?)
data class TodayData(val events: List<TodayEvent>, val tasks: List<TodayTask>, val dataMs: Long)

/** Parses GET /api/g2/today. */
fun parseToday(json: String): TodayData {
    val o = JSONObject(json)
    fun url(x: JSONObject) = if (x.isNull("url")) null else x.getString("url")
    fun <T> rows(key: String, make: (JSONObject) -> T): List<T> {
        val arr = o.optJSONArray(key) ?: return emptyList()
        return (0 until arr.length()).map { make(arr.getJSONObject(it)) }
    }
    return TodayData(
        events = rows("events") { TodayEvent(it.getLong("startMs"), it.getLong("endMs"), it.optString("title"), url(it)) },
        tasks = rows("tasks") { TodayTask(it.optString("name"), it.getLong("dueMs"), url(it)) },
        dataMs = o.optLong("dataMs"),
    )
}

/**
 * Local midnight at or before `nowMs`. Callers treat the day as 24h long, so
 * rows near midnight can sit in the wrong day on the two DST days a year.
 */
fun startOfLocalDay(nowMs: Long, tz: TimeZone): Long =
    Calendar.getInstance(tz).apply {
        timeInMillis = nowMs
        set(Calendar.HOUR_OF_DAY, 0)
        set(Calendar.MINUTE, 0)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
    }.timeInMillis

/**
 * What the meeting half of the widget shows: `card` is the first meeting today
 * that has not ended, `more` the rest of today, `later` the first one after
 * today (shown only when today is done).
 */
data class Agenda(val card: TodayEvent?, val more: List<TodayEvent>, val later: TodayEvent?)

fun agenda(events: List<TodayEvent>, nowMs: Long, dayStart: Long): Agenda {
    val live = events.filter { it.endMs > nowMs }.sortedBy { it.startMs }
    val today = live.filter { it.startMs < dayStart + DAY_MS }
    return Agenda(today.firstOrNull(), today.drop(1), live.firstOrNull { it.startMs >= dayStart + DAY_MS })
}

/** Tasks due by the end of today, earliest first, with the two counts. */
data class TaskView(val overdue: Int, val dueToday: Int, val rows: List<TodayTask>)

fun taskView(tasks: List<TodayTask>, dayStart: Long): TaskView {
    val due = tasks.filter { it.dueMs < dayStart + DAY_MS }.sortedBy { it.dueMs }
    val overdue = due.count { it.dueMs < dayStart }
    return TaskView(overdue, due.size - overdue, due)
}

enum class Freshness { FRESH, AGING, STALE }

/** How far to trust the cached agenda: amber after an hour, hidden after a day. */
fun freshness(dataMs: Long, nowMs: Long): Freshness {
    val age = nowMs - dataMs
    return when {
        age >= DAY_MS -> Freshness.STALE
        age > HOUR_MS -> Freshness.AGING
        else -> Freshness.FRESH
    }
}

/**
 * When the widget next changes with no new data: the countdown appears an hour
 * before the card's meeting, the meeting starts, it ends, or the date rolls.
 */
fun nextTickMs(card: TodayEvent?, nowMs: Long, dayStart: Long): Long {
    val midnight = dayStart + DAY_MS
    val edge = card?.let { c -> listOf(c.startMs - HOUR_MS, c.startMs, c.endMs).firstOrNull { it > nowMs } }
    return minOf(edge ?: midnight, midnight)
}

/**
 * A link from calendar or task data that is safe to hand to a VIEW intent.
 * Invites are written by other people, so anything but https is refused.
 */
fun safeLink(url: String?): String? = url?.takeIf { it.startsWith("https://") }

/**
 * Parses POST /api/load_app_state {"key":"settings"} — which answers with the
 * stored blob as a JSON string (or null), so the payload is double-encoded.
 * Anything unparseable reads as "acting mode off", the safe default.
 */
fun parseActingMode(json: String): Boolean = runCatching {
    val inner = JSONTokener(json).nextValue() as? String ?: return@runCatching false
    JSONObject(inner).optBoolean("actingMode", false)
}.getOrDefault(false)

/**
 * Whether a run may proceed, given the raw body of a live settings read.
 *
 * The single line that decides whether the widget asks the PC to execute
 * anything; serve refuses the run too while acting mode is off. A null
 * body — unreachable, non-2xx, or the refresh budget already spent — is not
 * permission. It lives here rather than inline so it can be pinned by a test;
 * flipping it to `?: true` would otherwise compile and ship green.
 */
fun mayRun(body: String?): Boolean = body?.let { parseActingMode(it) } ?: false

/**
 * Whether an HTTP status from the g2 facade means this client was revoked.
 *
 * The distinction the widgets live or die by: a transport failure is temporary
 * and the right answer is to keep showing the cache, but 401 is the desktop
 * having revoked the pairing and will never succeed again. Treating them alike
 * leaves a dead widget ageing a stale agenda forever instead of asking to pair.
 * Status 0 is "never completed", which is the transport case, not a refusal.
 */
fun isRevoked(status: Int): Boolean = status == 401

data class RowPlan(val events: Int, val taskHead: Boolean, val tasks: Int)

/**
 * Which list rows fit under the card in a Today widget this tall. Meetings are
 * placed first, so a short widget loses task names before it loses meetings.
 *
 * widget_today.xml's fixed chrome: 28dp padding + ~18dp header + 8dp + ~62dp
 * card + 6dp + ~38dp footer, rounded up. A row is one 14sp line. Guessing high
 * is safe: the rows sit in a weighted box, so extras clip instead of pushing
 * the footer off the widget.
 */
fun rowPlan(heightDp: Int, moreEvents: Int, tasks: Int): RowPlan {
    var left = ((heightDp - TODAY_CHROME_DP) / TODAY_ROW_DP).coerceIn(0, 7)
    val ev = minOf(moreEvents, 3, left)
    left -= ev
    val head = tasks > 0 && left > 0
    if (head) left -= 1
    return RowPlan(ev, head, minOf(tasks, 3, left))
}

const val TODAY_CHROME_DP = 170
const val TODAY_ROW_DP = 22
