package com.cipher.manager

import android.Manifest
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.ContentProviderOperation
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.CalendarContract
import android.provider.CalendarContract.Calendars
import android.provider.CalendarContract.Events
import androidx.core.content.ContextCompat
import java.text.DateFormat
import java.util.Date

/**
 * Copies the calendar bridge's feed into a read-only "CipherManager" calendar
 * on the phone, where any calendar app can show it.
 *
 * The feed is read straight from the server the bridge uploads to, so this
 * keeps working with the PC off; the PC is only asked for the feed's address.
 */
object PhoneCalendar {
    enum class Result { OK, OFF, NO_PERMISSION, NO_ADDRESS, FEED_FAILED, WRITE_FAILED }

    val PERMISSIONS = arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)

    private const val NAME = "CipherManager"
    private const val JOB_ID = 1
    private const val EVERY_MS = 15 * 60_000L // the shortest period Android allows

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("cipher", Context.MODE_PRIVATE)

    fun allowed(ctx: Context): Boolean = PERMISSIONS.all {
        ContextCompat.checkSelfPermission(ctx, it) == PackageManager.PERMISSION_GRANTED
    }

    fun isOn(ctx: Context): Boolean = prefs(ctx).getBoolean("calOn", false) && allowed(ctx)

    fun turnOn(ctx: Context) {
        prefs(ctx).edit().putBoolean("calOn", true).apply()
        schedule(ctx)
    }

    /** Idempotent: an existing job keeps its place in the 15-minute cycle. */
    fun schedule(ctx: Context) {
        val jobs = ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
        if (jobs.getPendingJob(JOB_ID) != null) return
        jobs.schedule(
            JobInfo.Builder(JOB_ID, ComponentName(ctx, CalendarSyncJob::class.java))
                .setPeriodic(EVERY_MS)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build()
        )
    }

    /** Blocking: waits for a running sync, which would otherwise re-add the calendar. */
    @Synchronized
    fun turnOff(ctx: Context) {
        prefs(ctx).edit().putBoolean("calOn", false).remove("calFeed").remove("calStatus").apply()
        (ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler).cancel(JOB_ID)
        if (!allowed(ctx)) return
        runCatching {
            findCalendar(ctx)?.let {
                ctx.contentResolver.delete(asOwner(ContentUris.withAppendedId(Calendars.CONTENT_URI, it)), null, null)
            }
        }
    }

    /** What the last sync did, for the menu: a background run has no other way to say. */
    fun status(ctx: Context): String = prefs(ctx).getString("calStatus", null) ?: "Not synced yet."

    /** Blocking. Any failure leaves the events already on the phone alone. */
    @Synchronized
    fun sync(ctx: Context): Result {
        val now = System.currentTimeMillis()
        var events = emptyList<BridgeEvent>()
        val result = run(ctx) { events = it }
        val text = when (result) {
            Result.OK -> "${events.size} events on this phone, ${events.count { it.endMs > now }} still to come." +
                "\n\nIf you don't see them, tick CipherManager in your calendar app's list of calendars."
            Result.NO_ADDRESS -> "Your PC didn't answer, so the calendar's address is still missing. " +
                "Open this app while the PC is on and cipherManager is running."
            Result.FEED_FAILED -> "The calendar feed can't be read right now. Events already here stay."
            Result.WRITE_FAILED -> "This phone's calendar refused the events."
            Result.NO_PERMISSION -> "Calendar access is off. Allow it in the phone's settings for this app."
            Result.OFF -> return result
        }
        val at = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(now))
        prefs(ctx).edit().putString("calStatus", "$text\n\nLast try: $at").apply()
        return result
    }

    private fun run(ctx: Context, synced: (List<BridgeEvent>) -> Unit): Result {
        if (!prefs(ctx).getBoolean("calOn", false)) return Result.OFF
        if (!allowed(ctx)) return Result.NO_PERMISSION

        val known = prefs(ctx).getString("calFeed", null)
        var events = known?.let(::fetch)
        if (events == null) {
            // First run, or the feed has moved: ask the PC where it is.
            val urls = askPc(ctx)
            if (known == null && urls.isEmpty()) return Result.NO_ADDRESS
            for (url in urls) {
                events = fetch(url) ?: continue
                prefs(ctx).edit().putString("calFeed", url).apply()
                break
            }
        }
        if (events == null) return Result.FEED_FAILED
        return runCatching { write(ctx, events) }
            .fold({ synced(events); Result.OK }, { Result.WRITE_FAILED })
    }

    private fun fetch(url: String): List<BridgeEvent>? = Http.get(url, null)?.let(::parseBridge)

    private fun askPc(ctx: Context): List<String> {
        val saved = prefs(ctx).getString("url", "") ?: ""
        val base = serverBase(saved)
        if (base.isEmpty()) return emptyList()
        return Http.post("$base/api/load_app_state", """{"key":"settings"}""", tokenOf(saved))
            ?.let(::parseFeedUrls) ?: emptyList()
    }

    /** A phone-only calendar may only be created, removed or filled as its sync adapter. */
    private fun asOwner(uri: Uri): Uri = uri.buildUpon()
        .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
        .appendQueryParameter(Calendars.ACCOUNT_NAME, NAME)
        .appendQueryParameter(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
        .build()

    private fun findCalendar(ctx: Context): Long? = ctx.contentResolver.query(
        Calendars.CONTENT_URI, arrayOf(Calendars._ID),
        "${Calendars.ACCOUNT_NAME}=? AND ${Calendars.ACCOUNT_TYPE}=?",
        arrayOf(NAME, CalendarContract.ACCOUNT_TYPE_LOCAL), null,
    )?.use { if (it.moveToFirst()) it.getLong(0) else null }

    private fun createCalendar(ctx: Context): Long = ContentUris.parseId(
        ctx.contentResolver.insert(
            asOwner(Calendars.CONTENT_URI),
            ContentValues().apply {
                put(Calendars.ACCOUNT_NAME, NAME)
                put(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
                put(Calendars.OWNER_ACCOUNT, NAME)
                put(Calendars.NAME, NAME)
                put(Calendars.CALENDAR_DISPLAY_NAME, NAME)
                put(Calendars.CALENDAR_COLOR, 0xFF14B8A6.toInt())
                put(Calendars.CALENDAR_ACCESS_LEVEL, Calendars.CAL_ACCESS_READ)
                put(Calendars.VISIBLE, 1)
                put(Calendars.SYNC_EVENTS, 1)
            },
        )!!
    )

    private fun current(ctx: Context, calendar: Long): Map<Long, BridgeEvent> = ctx.contentResolver.query(
        Events.CONTENT_URI,
        arrayOf(
            Events._ID, Events.DTSTART, Events.DTEND, Events.ALL_DAY,
            Events.TITLE, Events.EVENT_LOCATION, Events.DESCRIPTION,
        ),
        "${Events.CALENDAR_ID}=?", arrayOf(calendar.toString()), null,
    )!!.use { c ->
        buildMap {
            while (c.moveToNext()) {
                put(
                    c.getLong(0),
                    BridgeEvent(
                        c.getLong(1), c.getLong(2), c.getInt(3) == 1,
                        c.getString(4) ?: "", c.getString(5) ?: "", c.getString(6) ?: "",
                    ),
                )
            }
        }
    }

    /**
     * Applies only what changed, so an event that stayed the same is untouched.
     * One batch, which the calendar store commits or drops as a whole.
     *
     * shortcut: the batch must fit Android's ~1 MB call limit, a few hundred
     * events; split it if the bridge ever exports more than a few weeks.
     */
    private fun write(ctx: Context, wanted: List<BridgeEvent>) {
        val calendar = findCalendar(ctx) ?: createCalendar(ctx)
        val uri = asOwner(Events.CONTENT_URI)
        val missing = wanted.toMutableList()
        val ops = ArrayList<ContentProviderOperation>()
        for ((id, event) in current(ctx, calendar)) {
            if (!missing.remove(event)) {
                ops += ContentProviderOperation.newDelete(ContentUris.withAppendedId(uri, id)).build()
            }
        }
        for (e in missing) {
            ops += ContentProviderOperation.newInsert(uri)
                .withValue(Events.CALENDAR_ID, calendar)
                .withValue(Events.DTSTART, e.startMs)
                .withValue(Events.DTEND, e.endMs)
                .withValue(Events.ALL_DAY, if (e.allDay) 1 else 0)
                .withValue(Events.EVENT_TIMEZONE, "UTC")
                .withValue(Events.TITLE, e.title)
                .withValue(Events.EVENT_LOCATION, e.location)
                .withValue(Events.DESCRIPTION, e.description)
                .build()
        }
        if (ops.isNotEmpty()) ctx.contentResolver.applyBatch(CalendarContract.AUTHORITY, ops)
    }
}

/** The 15-minute background run. */
class CalendarSyncJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        Thread {
            PhoneCalendar.sync(applicationContext)
            jobFinished(params, false) // periodic: the next run is the retry
        }.start()
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean = false
}
