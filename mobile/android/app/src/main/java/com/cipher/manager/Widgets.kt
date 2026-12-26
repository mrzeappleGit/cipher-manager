package com.cipher.manager

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.res.Configuration
import android.net.Uri
import android.os.SystemClock
import android.text.SpannableString
import android.text.Spanned
import android.text.format.DateFormat
import android.text.style.ForegroundColorSpan
import android.view.View
import android.widget.RemoteViews
import java.util.Date
import java.util.TimeZone

/**
 * Shared data layer for both home-screen widgets: one fetch per refresh, cached
 * in the app's own SharedPreferences, rendered into every placed widget.
 *
 * Reads go to the G2 facade with the paired token; the app's own tokenized URL
 * is only used for actions (Task 6).
 */
object Widgets {
    const val ACTION_REFRESH = "com.cipher.manager.WIDGET_REFRESH"
    /** Re-render from the cache, no network: the card changed on its own. */
    const val ACTION_TICK = "com.cipher.manager.WIDGET_TICK"
    const val ACTION_RUN_SKILL = "com.cipher.manager.WIDGET_RUN_SKILL"

    private const val DIM = 0xFF8B93A7.toInt()
    private const val ACCENT = 0xFF7DD3FC.toInt()
    private const val AMBER = 0xFFFBBF24.toInt()
    private const val RED = 0xFFF87171.toInt()
    private val EVENT_ROWS = intArrayOf(R.id.ev1, R.id.ev2, R.id.ev3)
    private val TASK_ROWS = intArrayOf(R.id.task1, R.id.task2, R.id.task3)

    // A foreground broadcast's goAsync budget is ~10s, so 7s of network leaves
    // room for the parse and render before the process gets killed.
    private const val REFRESH_BUDGET_MS = 7000L

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("cipher", Context.MODE_PRIVATE)

    /**
     * Drop everything the pairing granted, so both widgets fall back to their
     * unpaired copy. The caches go too: renderNextUp paints a countdown
     * whenever cacheNow holds an event, without consulting `paired`, so
     * keeping them would leave a revoked widget ticking toward a stale meeting.
     */
    private fun forgetPairing(p: SharedPreferences) {
        p.edit()
            .remove("g2Token")
            .remove("cacheNow")
            .remove("cacheToday")
            .apply()
    }

    /** The cached GET /api/g2/today payload; null on absence or corruption. */
    private fun cachedToday(p: SharedPreferences): TodayData? =
        p.getString("cacheToday", null)?.let { runCatching { parseToday(it) }.getOrNull() }

    /** Fire a refresh from anywhere, including the main thread. */
    fun requestRefresh(ctx: Context) {
        // onResume calls this on every app launch, so skip the three legs
        // entirely when there is nothing on the home screen to paint.
        if (!anyPlaced(ctx)) return
        ctx.sendBroadcast(Intent(ctx, NextUpWidget::class.java).setAction(ACTION_REFRESH))
    }

    private fun anyPlaced(ctx: Context): Boolean {
        val mgr = AppWidgetManager.getInstance(ctx)
        return mgr.getAppWidgetIds(ComponentName(ctx, NextUpWidget::class.java)).isNotEmpty() ||
            mgr.getAppWidgetIds(ComponentName(ctx, TodayWidget::class.java)).isNotEmpty()
    }

    /** Blocking fetch + render. Callers must already be off the main thread. */
    fun refreshBlocking(ctx: Context) {
        val p = prefs(ctx)
        val saved = p.getString("url", "") ?: ""
        val base = serverBase(saved)
        val g2 = p.getString("g2Token", null)
        val deadline = SystemClock.elapsedRealtime() + REFRESH_BUDGET_MS
        // Every network leg goes through leg(): null means the budget is spent,
        // so a new leg that forgets the guard is a visible omission, not a
        // silent 6s addition to the total.
        fun leg() = legTimeoutMs(deadline, SystemClock.elapsedRealtime()).takeIf { it > 0 }
        if (base.isNotEmpty() && !g2.isNullOrEmpty()) {
            // A failed or skipped leg leaves the previous cache in place on
            // purpose — a stale value with an age stamp beats a blank widget.
            // 401 is the exception: that is the desktop revoking this client,
            // and it will never succeed again, so ageing the cache forever
            // would leave a dead widget counting down to a stale meeting.
            leg()?.let { t ->
                val (code, body) = Http.getStatus("$base/api/g2/now", g2, t)
                if (isRevoked(code)) forgetPairing(p)
                body?.let { p.edit().putString("cacheNow", it).apply() }
            }
            leg()?.let { t ->
                val (code, body) = Http.getStatus("$base/api/g2/today", g2, t)
                if (isRevoked(code)) forgetPairing(p)
                body?.let { p.edit().putString("cacheToday", it).apply() }
                // 404 from a server that accepted the token is one that
                // predates this route; the widget says so instead of "no data".
                p.edit().putBoolean("serverOld", code == 404).putBoolean("lastFetchOk", body != null).apply()
            }
        }
        if (base.isNotEmpty()) {
            leg()?.let { t ->
                Http.post("$base/api/load_app_state", """{"key":"settings"}""", tokenOf(saved), t)
                    ?.let { p.edit().putBoolean("actingMode", parseActingMode(it)).apply() }
            }
        }
        p.edit().remove("skillState").apply()
        render(ctx)
    }

    /**
     * Fire the configured skill on the PC. Blocking; callers must be off the
     * main thread.
     *
     * Re-reads acting mode from the server rather than trusting the cached
     * flag, which can be up to a refresh period behind the desktop's actual
     * setting. A read that fails refuses the run.
     */
    fun runSkillBlocking(ctx: Context) {
        val p = prefs(ctx)
        val id = p.getString("widgetSkillId", null) ?: return
        val name = p.getString("widgetSkillName", id) ?: id
        val saved = p.getString("url", "") ?: ""
        val base = serverBase(saved)
        if (base.isEmpty()) return
        // This also runs inside a goAsync() window, and Http applies its
        // timeout to connect and read separately, so the default 6000 would
        // allow ~12s on a single call. Same leg() rule as refreshBlocking.
        val deadline = SystemClock.elapsedRealtime() + REFRESH_BUDGET_MS
        fun leg() = legTimeoutMs(deadline, SystemClock.elapsedRealtime()).takeIf { it > 0 }

        // The live gate. A null body (unreachable, non-2xx, budget spent) is not
        // permission, so the run is refused rather than fired on a stale cache.
        val settings = leg()?.let { t ->
            Http.post("$base/api/load_app_state", """{"key":"settings"}""", tokenOf(saved), t)
        }
        val acting = mayRun(settings)
        // Only a real answer updates the cache. Writing false for a read that
        // never happened would state something about the desktop's setting that
        // we did not learn, disarm the button until the next refresh, and break
        // the rule refreshBlocking states above: a failed leg keeps its cache.
        if (settings != null) p.edit().putBoolean("actingMode", acting).apply()
        if (!acting) {
            // No "refused" state: a real `false` also writes actingMode=false
            // just above, and renderToday's !acting branch already labels that
            // correctly. A second state on the identical condition would be
            // dead, and would contradict the button's colour if a concurrent
            // refresh landed actingMode=true between the two writes.
            if (settings == null) p.edit().putString("skillState", "offline").apply()
            else p.edit().remove("skillState").apply()
            render(ctx)
            return
        }

        val body = org.json.JSONObject()
            .put("skill", id)
            .put("label", name)
            .put("prompt", "Use the \"$name\" skill.\n\n")
            .toString()
        val started = leg()?.let { t ->
            Http.post("$base/api/run_skill", body, tokenOf(saved), t)
        } != null
        p.edit().putString("skillState", if (started) "started" else "failed").apply()
        render(ctx)
    }

    /** A PendingIntent that opens MainActivity on an SPA route. */
    private fun pendingRoute(ctx: Context, route: String, requestCode: Int): PendingIntent =
        PendingIntent.getActivity(
            ctx,
            requestCode,
            Intent(ctx, MainActivity::class.java)
                .setAction(Intent.ACTION_VIEW) // distinct action so extras aren't collapsed
                .putExtra("route", route)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    /** Opens a link in whichever app owns it. Only ever given a safeLink() result. */
    private fun pendingView(ctx: Context, url: String, requestCode: Int): PendingIntent =
        PendingIntent.getActivity(
            ctx,
            requestCode,
            Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    /** Opens the app straight into its "Widget skill" picker. */
    private fun pendingPickSkill(ctx: Context): PendingIntent =
        PendingIntent.getActivity(
            ctx,
            7,
            Intent(ctx, MainActivity::class.java)
                .setAction("com.cipher.manager.PICK_SKILL") // distinct action, as in pendingRoute
                .putExtra("pickSkill", true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    /**
     * A PendingIntent that broadcasts `action` back to whichever receiver owns
     * it — ACTION_REFRESH is NextUpWidget's (it refreshes both widgets), every
     * other widget action belongs to TodayWidget.
     */
    fun pendingSelf(ctx: Context, action: String, requestCode: Int): PendingIntent {
        val target = if (action == ACTION_REFRESH) NextUpWidget::class.java else TodayWidget::class.java
        return PendingIntent.getBroadcast(
            ctx,
            requestCode,
            Intent(ctx, target).setAction(action),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    fun render(ctx: Context) {
        val mgr = AppWidgetManager.getInstance(ctx)
        renderNextUp(ctx, mgr)
        renderToday(ctx, mgr)
    }

    private fun renderNextUp(ctx: Context, mgr: AppWidgetManager) {
        val ids = mgr.getAppWidgetIds(ComponentName(ctx, NextUpWidget::class.java))
        if (ids.isEmpty()) return
        val p = prefs(ctx)
        val now = p.getString("cacheNow", null)?.let { runCatching { parseNow(it) }.getOrNull() }
        val paired = !p.getString("g2Token", null).isNullOrEmpty()

        val v = RemoteViews(ctx.packageName, R.layout.widget_next_up)
        val eventMs = now?.eventMs
        if (eventMs != null) {
            v.setViewVisibility(R.id.countdown, View.VISIBLE)
            v.setChronometer(
                R.id.countdown,
                chronometerBase(eventMs, System.currentTimeMillis(), SystemClock.elapsedRealtime()),
                null,
                true,
            )
            v.setChronometerCountDown(R.id.countdown, true)
            v.setTextViewText(R.id.title, now?.eventTitle ?: "")
        } else {
            v.setViewVisibility(R.id.countdown, View.GONE)
            v.setTextViewText(
                R.id.title,
                when {
                    !paired -> "Pair in the app"
                    now == null -> "Not connected"
                    else -> "Nothing left today"
                },
            )
        }
        // Whole row opens the deck — the right destination whether it's showing
        // a countdown, "pair me", or nothing. Refresh lives on Today's header.
        v.setOnClickPendingIntent(R.id.root, pendingRoute(ctx, "deck", 2))
        mgr.updateAppWidget(ids, v)
    }

    private fun renderToday(ctx: Context, mgr: AppWidgetManager) {
        val ids = mgr.getAppWidgetIds(ComponentName(ctx, TodayWidget::class.java))
        if (ids.isEmpty()) return
        val nowMs = System.currentTimeMillis()
        val dayStart = startOfLocalDay(nowMs, TimeZone.getDefault())
        val data = cachedToday(prefs(ctx))
        // The launcher reports a size range: portrait draws the widget at its
        // max height, landscape at its min.
        val portrait = ctx.resources.configuration.orientation != Configuration.ORIENTATION_LANDSCAPE
        val heightKey =
            if (portrait) AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT
            else AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT
        // One RemoteViews per id, because the row count depends on how tall the
        // user made THIS widget and two placed Today widgets can differ. It has
        // to be a fresh object each time: RemoteViews setters APPEND actions
        // rather than replace them, so reusing one would leave every widget
        // showing the last id's rows.
        for (id in ids) {
            val h = mgr.getAppWidgetOptions(id).getInt(heightKey, 180)
            mgr.updateAppWidget(id, todayViews(ctx, data, nowMs, dayStart, h))
        }
        // Repaint from the cache at the next moment the card changes by itself.
        // shortcut: an inexact, non-waking alarm, so the card can lag a little
        // behind a meeting's start; use setExact if that ever matters.
        val card = data?.let { agenda(it.events, nowMs, dayStart).card }
        (ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager)
            .set(AlarmManager.RTC, nextTickMs(card, nowMs, dayStart), pendingSelf(ctx, ACTION_TICK, 6))
    }

    /** "lead  rest" with the lead in its own colour: a time, or a task's marker. */
    private fun twoTone(lead: String, rest: String, leadColor: Int): CharSequence =
        SpannableString("$lead  $rest").apply {
            setSpan(ForegroundColorSpan(leadColor), 0, lead.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }

    private fun todayViews(
        ctx: Context,
        data: TodayData?,
        nowMs: Long,
        dayStart: Long,
        heightDp: Int,
    ): RemoteViews {
        val p = prefs(ctx)
        val paired = !p.getString("g2Token", null).isNullOrEmpty()
        val fresh = data?.let { freshness(it.dataMs, nowMs) }
        val timeFormat = DateFormat.getTimeFormat(ctx) // the phone's 12/24-hour setting
        fun clock(ms: Long) = timeFormat.format(Date(ms))
        val openDeck = pendingRoute(ctx, "deck", 2)
        val refresh = pendingSelf(ctx, ACTION_REFRESH, 0)

        val v = RemoteViews(ctx.packageName, R.layout.widget_today)
        v.setTextViewText(R.id.date, DateFormat.format("EEE d MMM", nowMs))
        v.setTextViewText(
            R.id.stamp,
            when {
                data == null -> "not synced ↻"
                // A clock time cannot go stale between refreshes the way
                // "2m ago" would; older than today it needs the day count.
                data.dataMs >= dayStart -> "synced ${clock(data.dataMs)} ↻"
                else -> "synced ${ageLabel(data.dataMs, nowMs)} ↻"
            },
        )
        v.setTextColor(R.id.stamp, if (fresh == Freshness.FRESH) DIM else AMBER)
        v.setOnClickPendingIntent(R.id.header, refresh)

        // States that replace the agenda outright. A day-old cache is one of
        // them: its meetings are not today's, so none are shown.
        val message = when {
            !paired -> "Pair the widget from the app's ☰ menu."
            data == null && p.getBoolean("serverOld", false) ->
                "Update cipherManager on your PC to use this widget."
            // lastFetchOk is absent until a fetch has actually been attempted.
            data == null && p.contains("lastFetchOk") -> "Can't reach your PC. Tap to retry."
            data == null -> "No data yet. Tap to refresh."
            fresh == Freshness.STALE ->
                "Last synced ${ageLabel(data.dataMs, nowMs)}.\n" +
                    if (p.getBoolean("lastFetchOk", false)) "Open cipherManager on your PC."
                    else "Can't reach your PC. Tap to retry."
            else -> null
        }
        if (message != null || data == null) {
            v.setViewVisibility(R.id.card, View.GONE)
            (EVENT_ROWS + TASK_ROWS + R.id.tasksHead).forEach { v.setViewVisibility(it, View.GONE) }
            v.setViewVisibility(R.id.message, View.VISIBLE)
            v.setTextViewText(R.id.message, message)
            v.setOnClickPendingIntent(R.id.message, if (paired) refresh else openDeck)
        } else {
            bindAgenda(ctx, v, data, nowMs, dayStart, heightDp, ::clock)
        }

        v.setOnClickPendingIntent(R.id.actionDeck, openDeck)
        v.setOnClickPendingIntent(R.id.actionAsk, pendingRoute(ctx, "ask", 3))
        val acting = p.getBoolean("actingMode", false)
        val skillName = p.getString("widgetSkillName", null)
        val skillState = p.getString("skillState", "")
        v.setTextViewText(
            R.id.actionSkill,
            when {
                skillName == null -> "Pick skill"
                !acting -> "Acting off"
                skillState == "started" -> "Started ✓"
                skillState == "failed" -> "Failed ✗"
                // The gate re-check never answered, so the cache is untouched
                // and still says yes. Saying "Acting off" would be a guess.
                skillState == "offline" -> "No answer"
                else -> "Run $skillName"
            },
        )
        // "Started ✓" stays until the next refresh, so leaving it armed means a
        // second tap silently fires a second job. Retry belongs on a failure,
        // not on a success.
        val armed = acting && skillName != null && skillState != "started"
        v.setTextColor(R.id.actionSkill, if (armed || skillName == null) ACCENT else 0xFF6B7280.toInt())
        v.setOnClickPendingIntent(
            R.id.actionSkill,
            when {
                armed -> pendingSelf(ctx, ACTION_RUN_SKILL, 4)
                // Nothing chosen yet: go straight to the picker. The Skills
                // page lists skills but cannot assign the widget's.
                skillName == null -> pendingPickSkill(ctx)
                else -> pendingRoute(ctx, "skills", 5)
            },
        )
        return v
    }

    /** The card, the rest of today's meetings, and the tasks due. */
    private fun bindAgenda(
        ctx: Context,
        v: RemoteViews,
        data: TodayData,
        nowMs: Long,
        dayStart: Long,
        heightDp: Int,
        clock: (Long) -> String,
    ) {
        val openDeck = pendingRoute(ctx, "deck", 2)
        val a = agenda(data.events, nowMs, dayStart)
        val card = a.card
        val running = card != null && card.startMs <= nowMs
        v.setViewVisibility(R.id.message, View.GONE)
        v.setViewVisibility(R.id.card, View.VISIBLE)
        v.setOnClickPendingIntent(R.id.card, openDeck)
        v.setTextViewText(
            R.id.cardLabel,
            when {
                card == null -> "NO MORE MEETINGS TODAY"
                running -> "NOW · until ${clock(card.endMs)}"
                else -> "NEXT · ${clock(card.startMs)}"
            },
        )
        v.setTextViewText(
            R.id.cardTitle,
            card?.title
                ?: a.later?.let { "Next: ${DateFormat.format("EEE", it.startMs)} ${clock(it.startMs)}  ${it.title}" }
                ?: "Nothing else on the calendar",
        )
        // The countdown only for the last hour: "in 3:24:13" is noise, and the
        // tick alarm re-renders exactly when the hour mark is crossed.
        if (card != null && !running && card.startMs - nowMs <= HOUR_MS) {
            v.setViewVisibility(R.id.countdown, View.VISIBLE)
            v.setChronometer(
                R.id.countdown,
                chronometerBase(card.startMs, nowMs, SystemClock.elapsedRealtime()),
                "in %s",
                true,
            )
            v.setChronometerCountDown(R.id.countdown, true)
        } else {
            v.setViewVisibility(R.id.countdown, View.GONE)
        }
        val join = safeLink(card?.url)
        v.setViewVisibility(R.id.join, if (join != null) View.VISIBLE else View.GONE)
        if (join != null) v.setOnClickPendingIntent(R.id.join, pendingView(ctx, join, 10))

        val tasks = taskView(data.tasks, dayStart)
        val plan = rowPlan(heightDp, a.more.size, tasks.rows.size)
        EVENT_ROWS.forEachIndexed { i, id ->
            val e = a.more.getOrNull(i)?.takeIf { i < plan.events }
            v.setViewVisibility(id, if (e != null) View.VISIBLE else View.GONE)
            if (e != null) {
                v.setTextViewText(id, twoTone(clock(e.startMs), e.title, DIM))
                v.setOnClickPendingIntent(id, openDeck)
            }
        }
        v.setViewVisibility(R.id.tasksHead, if (plan.taskHead) View.VISIBLE else View.GONE)
        v.setTextViewText(R.id.tasksHead, "TASKS   ${tasks.overdue} overdue · ${tasks.dueToday} today")
        v.setOnClickPendingIntent(R.id.tasksHead, openDeck)
        TASK_ROWS.forEachIndexed { i, id ->
            val t = tasks.rows.getOrNull(i)?.takeIf { i < plan.tasks }
            v.setViewVisibility(id, if (t != null) View.VISIBLE else View.GONE)
            if (t != null) {
                val overdue = t.dueMs < dayStart
                v.setTextViewText(id, twoTone(if (overdue) "!" else "•", t.name, if (overdue) RED else DIM))
                val link = safeLink(t.url)
                v.setOnClickPendingIntent(id, if (link != null) pendingView(ctx, link, 20 + i) else openDeck)
            }
        }
    }
}

/**
 * The countdown widget. It also owns the shared refresh broadcast, so both
 * widget types update from one fetch.
 */
class NextUpWidget : AppWidgetProvider() {

    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) {
        backgroundRefresh(ctx)
    }

    override fun onReceive(ctx: Context, intent: Intent) {
        super.onReceive(ctx, intent)
        if (intent.action == Widgets.ACTION_REFRESH) backgroundRefresh(ctx)
    }

    private fun backgroundRefresh(ctx: Context) {
        // Paint what we already know BEFORE the network. Android does not
        // persist RemoteViews, so on first placement and after every reboot
        // the host shows initialLayout — empty TextViews and a dead 00:00 —
        // until the fetch returns, which with the PC unreachable is the full
        // budget. Cheap binder call; the fetch repaints over it.
        Widgets.render(ctx)
        // goAsync keeps the process alive for the fetch, which is bounded by
        // REFRESH_BUDGET_MS; a bare thread can be killed the moment onReceive
        // returns.
        val pending = goAsync()
        Thread {
            try {
                Widgets.refreshBlocking(ctx)
            } finally {
                pending.finish()
            }
        }.start()
    }
}

/** The agenda + actions widget. Refresh is owned by NextUpWidget. */
class TodayWidget : AppWidgetProvider() {

    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) {
        Widgets.requestRefresh(ctx)
    }

    /** Resized: re-render locally so the rows fit the new height. No fetch. */
    override fun onAppWidgetOptionsChanged(
        ctx: Context,
        mgr: AppWidgetManager,
        id: Int,
        newOptions: android.os.Bundle,
    ) {
        Widgets.render(ctx)
    }

    override fun onReceive(ctx: Context, intent: Intent) {
        super.onReceive(ctx, intent)
        when (intent.action) {
            Widgets.ACTION_TICK -> Widgets.render(ctx)
            Widgets.ACTION_RUN_SKILL -> {
                val pending = goAsync()
                Thread {
                    try {
                        Widgets.runSkillBlocking(ctx)
                    } finally {
                        pending.finish()
                    }
                }.start()
            }
        }
    }
}
