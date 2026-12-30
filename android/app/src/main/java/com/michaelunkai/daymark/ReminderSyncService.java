package com.michaelunkai.daymark;

import android.app.Notification;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.SystemClock;
import java.util.ArrayList;
import java.util.List;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * USER LAW (2026-10-27): a reminder created on ANY device must alert BOTH
 * devices, always. The Daymark app is a WebView app with no background
 * execution, so reminders created on the PC could not reach this phone until
 * the app was next opened. This foreground service closes that gap: it
 * long-polls the PC server's compact reminder feed (a few hundred bytes, not
 * the full sync document) and feeds any change straight into the existing
 * native ReminderScheduler — the same exact-alarm + sound + voice machinery
 * the in-app sync uses. One silent low-priority notification keeps it alive;
 * no wake locks, so idle cost is the long-poll socket only.
 */
public final class ReminderSyncService extends Service {
    private static final String TAG = "DaymarkReminders";
    private static final String CHANNEL_ID = "daymark.reminder.sync";
    private static final int NOTIFICATION_ID = 9101;
    // The PC answers the moment a reminder changes, and otherwise only after this
    // long, so the phone sleeps instead of asking again and again.
    private static final int HOLD_SECONDS = 540;
    private static final int POLL_TIMEOUT_MS = (HOLD_SECONDS + 30) * 1000;
    private static final long MAX_BACKOFF_MS = 10 * 60_000L;

    private Thread worker;
    private volatile boolean stopping;
    private String heldDigest = "";
    private final Object pause = new Object();
    private volatile HttpURLConnection open;
    private ConnectivityManager.NetworkCallback networkCallback;

    static void ensureRunning(Context context) {
        try {
            context.startForegroundService(new Intent(context, ReminderSyncService.class));
        } catch (RuntimeException error) {
            // Started from a context that cannot launch foreground services
            // (e.g. background restrictions) — the boot receiver retries at
            // the next boot and MainActivity retries on every open.
            Log.w(TAG, "Reminder sync service start refused: " + error.getMessage());
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        startForeground(NOTIFICATION_ID, buildNotification());
        ConnectivityManager manager = getSystemService(ConnectivityManager.class);
        if (manager == null) return;
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                wakeUp();
            }
        };
        manager.registerDefaultNetworkCallback(networkCallback);
    }

    /** The network changed: the old connection is dead, and waiting any longer is pointless. */
    private void wakeUp() {
        HttpURLConnection current = open;
        if (current != null) new Thread(current::disconnect, "daymark-reminder-reconnect").start();
        synchronized (pause) {
            pause.notifyAll();
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (worker == null || !worker.isAlive()) {
            stopping = false;
            worker = new Thread(this::pollLoop, "daymark-reminder-sync");
            worker.start();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        stopping = true;
        ConnectivityManager manager = getSystemService(ConnectivityManager.class);
        if (manager != null && networkCallback != null) manager.unregisterNetworkCallback(networkCallback);
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void pollLoop() {
        long backoffMs = 2_000L;
        while (!stopping) {
            if (ServerAddresses.syncKey(this) == null) {
                // Not paired. Pairing starts this service again.
                stopSelf();
                return;
            }
            if (pollOnce()) {
                backoffMs = 2_000L;
                continue;
            }
            synchronized (pause) {
                try {
                    if (!stopping) pause.wait(backoffMs);
                } catch (InterruptedException stopped) {
                    return;
                }
            }
            backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
        }
    }

    /** @return true when a PC answered, whether or not anything changed. */
    private boolean pollOnce() {
        String key = ServerAddresses.syncKey(this);
        for (String address : ServerAddresses.list(this)) {
            if (stopping) return false;
            HttpURLConnection connection = null;
            long began = SystemClock.elapsedRealtime();
            try {
                connection = ServerAddresses.open(address, "/api/sync/" + key + "/reminder-feed?rev=0&digest=" + heldDigest + "&hold=" + HOLD_SECONDS, 8_000, POLL_TIMEOUT_MS);
                open = connection;
                int status = connection.getResponseCode();
                // An answer without news that did not wait comes from an older server; do not hurry it.
                if (status == 204) return SystemClock.elapsedRealtime() - began > 15_000L;
                if (status != 200) {
                    Log.w(TAG, "Reminder feed HTTP " + status);
                    continue;
                }
                String digest = connection.getHeaderField("X-Daymark-Digest");
                JSONObject payload = new JSONObject(readBody(connection.getInputStream()));
                JSONArray hosts = payload.optJSONArray("hosts");
                if (hosts != null && hosts.length() > 0) {
                    List<String> addresses = new ArrayList<>();
                    for (int index = 0; index < hosts.length(); index += 1) addresses.add(hosts.optString(index));
                    ServerAddresses.remember(this, addresses);
                }
                ServerAddresses.markWorking(address);
                JSONArray schedules = payload.optJSONArray("schedules");
                if (schedules == null) return false;
                String replaceStatus = ReminderScheduler.replace(this, schedules.toString());
                Log.i(TAG, "Reminder feed armed count=" + schedules.length() + " status=" + replaceStatus);
                boolean news = digest != null && !digest.equals(heldDigest);
                heldDigest = digest == null ? "" : digest;
                return news;
            } catch (Exception error) {
                Log.i(TAG, "Reminder feed not reachable at " + address + ": " + error.getMessage());
            } finally {
                open = null;
                if (connection != null) connection.disconnect();
            }
        }
        return false;
    }

    private static String readBody(InputStream stream) throws Exception {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] chunk = new byte[4096];
        int read;
        while ((read = stream.read(chunk)) >= 0) buffer.write(chunk, 0, read);
        return buffer.toString("UTF-8");
    }

    private Notification buildNotification() {
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && manager != null
                && manager.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Reminder sync",
                    NotificationManager.IMPORTANCE_MIN);
            channel.setDescription("Keeps reminders created on your PC alerting this phone.");
            channel.setSound(null, null);
            channel.setShowBadge(false);
            manager.createNotificationChannel(channel);
        }
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        return builder
                .setSmallIcon(android.R.drawable.ic_popup_reminder)
                .setContentTitle("Daymark reminders active")
                .setContentText("Alerts from any device reach this phone.")
                .setOngoing(true)
                .setPriority(Notification.PRIORITY_MIN)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setVisibility(Notification.VISIBILITY_SECRET)
                .build();
    }
}
