package com.mochiplanner.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import java.util.Calendar;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Keeps the home-screen widgets up to date while the app is closed:
 * redraws them just after midnight (new day = new classes), when a class starts/ends,
 * and at least every 30 minutes. Uses non-wake-up alarms, so it costs almost no battery.
 */
public class WidgetRefreshReceiver extends BroadcastReceiver {
    static final long MAX_GAP = 30 * 60 * 1000L;

    private static PendingIntent pi(Context ctx) {
        Intent i = new Intent(ctx, WidgetRefreshReceiver.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getBroadcast(ctx, 7302, i, flags);
    }

    /** Next moment the widgets would look different. */
    static long nextChange(Context ctx) {
        long now = System.currentTimeMillis();
        Calendar mid = Calendar.getInstance();
        mid.add(Calendar.DAY_OF_MONTH, 1);
        mid.set(Calendar.HOUR_OF_DAY, 0);
        mid.set(Calendar.MINUTE, 0);
        mid.set(Calendar.SECOND, 20);
        mid.set(Calendar.MILLISECOND, 0);
        long next = Math.min(mid.getTimeInMillis(), now + MAX_GAP);
        try {
            JSONObject d = WidgetData.load(ctx);
            JSONObject all = d == null ? null : d.optJSONObject("classes");
            JSONArray list = all == null ? null : all.optJSONArray(WidgetData.todayKey());
            if (list != null) {
                long day = WidgetData.startOfToday();
                for (int i = 0; i < list.length(); i++) {
                    JSONObject o = list.optJSONObject(i);
                    if (o == null) continue;
                    for (String k : new String[] { "s", "e" }) {
                        long t = day + WidgetData.toMin(o.optString(k)) * 60000L + 5000L;
                        if (t > now + 1000L && t < next) next = t;
                    }
                }
            }
        } catch (Exception ignored) { }
        return next;
    }

    static void schedule(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent p = pi(ctx);
        if (!WidgetData.hasWidgets(ctx)) { am.cancel(p); return; }
        long at = nextChange(ctx);
        try {
            boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
            if (Build.VERSION.SDK_INT >= 23) {
                if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC, at, p);
                else am.setAndAllowWhileIdle(AlarmManager.RTC, at, p);
            } else {
                am.setExact(AlarmManager.RTC, at, p);
            }
        } catch (SecurityException e) {
            am.set(AlarmManager.RTC, at, p);
        }
        WidgetWorker.ensure(ctx);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        WidgetData.refreshAll(context.getApplicationContext()); // also arms the next alarm
    }
}
