package com.cipher.manager

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import org.json.JSONObject
import org.json.JSONTokener

// Pure parsing for the phone calendar. No Android imports, like WidgetLogic:
// unit-tested on the JVM, and the framework side lives in PhoneCalendar.kt.

data class BridgeEvent(
    val startMs: Long,
    val endMs: Long,
    val allDay: Boolean,
    val title: String,
    val location: String,
    val description: String,
)

/**
 * The calendar feeds in POST /api/load_app_state {"key":"settings"}, which is
 * double-encoded (see parseActingMode). https only: the address is a secret.
 */
fun parseFeedUrls(json: String): List<String> = runCatching {
    val urls = JSONObject(JSONTokener(json).nextValue() as String).getJSONArray("icsUrls")
    (0 until urls.length()).mapNotNull { safeLink(urls.getString(it).trim()) }
}.getOrDefault(emptyList())

/**
 * Reads the .ics that cipherManager's own calendar exporter ("the bridge") writes.
 *
 * Null for anything else, including another calendar's feed, an error page or
 * a half-written file, so the caller keeps the events it already has.
 *
 * shortcut: only the bridge's own dialect (UTC or all-day times, repeats
 * already expanded, lines never folded); a different feed needs a real parser.
 */
fun parseBridge(ics: String): List<BridgeEvent>? = runCatching {
    val lines = ics.trimEnd().split("\r\n")
    require(lines.first() == "BEGIN:VCALENDAR" && lines.last() == "END:VCALENDAR")
    require(lines.any { it.startsWith("PRODID:-//cipherManager//CalendarExport//") })

    val events = mutableListOf<BridgeEvent>()
    val fields = mutableMapOf<String, String>()
    for (line in lines) {
        when (line) {
            "BEGIN:VEVENT" -> fields.clear()
            "END:VEVENT" -> events += toEvent(fields)
            else -> fields[line.substringBefore(':')] = line.substringAfter(':')
        }
    }
    events
}.getOrNull()

private fun toEvent(f: Map<String, String>): BridgeEvent {
    val allDay = "DTSTART;VALUE=DATE" in f
    val key = if (allDay) ";VALUE=DATE" else ""
    val format = SimpleDateFormat(if (allDay) "yyyyMMdd" else "yyyyMMdd'T'HHmmss'Z'", Locale.US)
        .apply { timeZone = TimeZone.getTimeZone("UTC") }
    fun time(name: String) = format.parse(f.getValue(name + key))!!.time

    // The bridge cuts long invites short, which can cut the join link off.
    val text = unescape(f["DESCRIPTION"])
    val join = f["CONFERENCE"]?.takeIf { it !in text }
    return BridgeEvent(
        startMs = time("DTSTART"),
        endMs = time("DTEND"),
        allDay = allDay,
        title = unescape(f["SUMMARY"]),
        location = unescape(f["LOCATION"]),
        description = listOfNotNull(join, text.ifEmpty { null }).joinToString("\n\n"),
    )
}

private val ESCAPED = Regex("""\\(.)""")

private fun unescape(s: String?): String =
    ESCAPED.replace(s ?: "") { if (it.groupValues[1] == "n") "\n" else it.groupValues[1] }
