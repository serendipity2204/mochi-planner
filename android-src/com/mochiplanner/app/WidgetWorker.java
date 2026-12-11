package com.mochiplanner.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.concurrent.TimeUnit;

/** Backup for phones that drop alarms: redraws the widgets about every 30 minutes. */
public class WidgetWorker extends Worker {
    static final String WORK = "mochi_widget_refresh";

    public WidgetWorker(@NonNull Context c, @NonNull WorkerParameters p) { super(c, p); }

    static void ensure(Context ctx) {
        try {
            WorkManager wm = WorkManager.getInstance(ctx);
            if (!WidgetData.hasWidgets(ctx)) { wm.cancelUniqueWork(WORK); return; }
            wm.enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP,
                new PeriodicWorkRequest.Builder(WidgetWorker.class, 30, TimeUnit.MINUTES).build());
        } catch (Exception ignored) { }
    }

    @NonNull
    @Override
    public Result doWork() {
        WidgetData.refreshAll(getApplicationContext());
        return Result.success();
    }
}
