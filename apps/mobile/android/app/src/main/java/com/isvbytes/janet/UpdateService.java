package com.isvbytes.janet;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;

// 自更新下载服务：前台通知显示进度，完成后用 FileProvider 拉起系统安装界面。
public class UpdateService extends Service {
    public static final String EXTRA_URL = "url";
    private static final String CHANNEL_ID = "polly_update";
    private static final int NOTIFY_ID = 3001;
    private static final String APK_NAME = "pollykann-update.apk";

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannel();
        startForeground(NOTIFY_ID, buildNotification("准备下载更新…", 0, 0));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String url = intent == null ? null : intent.getStringExtra(EXTRA_URL);
        if (url == null || url.isEmpty()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        final String fUrl = url;
        new Thread(() -> {
            try {
                File apk = new File(getExternalFilesDir(null), "update/" + APK_NAME);
                File parent = apk.getParentFile();
                if (parent != null && !parent.exists()) parent.mkdirs();
                if (apk.exists()) apk.delete(); // 每次全量重下，避免旧包残留

                HttpURLConnection conn = OfflineHttp.open(fUrl);
                try {
                    conn.setRequestMethod("GET");
                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) throw new IllegalStateException("HTTP " + code);
                    long total = conn.getContentLengthLong();
                    try (InputStream in = conn.getInputStream();
                         OutputStream out = new FileOutputStream(apk)) {
                        byte[] buf = new byte[64 * 1024];
                        long done = 0;
                        long lastReport = 0;
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            out.write(buf, 0, n);
                            done += n;
                            long now = System.currentTimeMillis();
                            if (now - lastReport > 300) {
                                report(done, total);
                                lastReport = now;
                            }
                        }
                        out.flush();
                    }
                } finally {
                    conn.disconnect();
                }
                notifyInstall(apk);
            } catch (Exception e) {
                ensureChannel();
                NotificationManager nm = getSystemService(NotificationManager.class);
                nm.notify(NOTIFY_ID + 1, buildNotification("更新下载失败：" + e.getMessage(), 0, 2));
            } finally {
                stopSelf();
            }
        }).start();
        return START_NOT_STICKY;
    }

    private void report(long done, long total) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (total > 0) {
            int pct = (int) (done * 100 / total);
            nm.notify(NOTIFY_ID, buildNotification("下载更新中 " + pct + "%", pct, 1));
        } else {
            nm.notify(NOTIFY_ID, buildNotification("已下载 " + (done / 1024 / 1024) + " MB", 0, 0));
        }
    }

    private void notifyInstall(File apk) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.notify(NOTIFY_ID, buildNotification("下载完成，正在拉起安装…", 100, 2));

        Uri uri = FileProvider.getUriForFile(this,
                getPackageName() + ".fileprovider", apk);
        Intent install = new Intent(Intent.ACTION_VIEW);
        install.setDataAndType(uri, "application/vnd.android.package-archive");
        install.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivity(install);
        } catch (Exception ignored) {
        }
    }

    private void ensureChannel() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "应用更新",
                    NotificationManager.IMPORTANCE_LOW);
            nm.createNotificationChannel(ch);
        }
    }

    /** progressMode: 0 不确定进度，1 百分比进度，2 完成态 */
    private Notification buildNotification(String text, int pct, int progressMode) {
        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("Janet")
                .setContentText(text)
                .setOnlyAlertOnce(true)
                .setOngoing(progressMode != 2);
        if (progressMode == 1) {
            b.setProgress(100, Math.max(0, Math.min(100, pct)), false);
        } else if (progressMode == 0) {
            b.setProgress(0, 0, true);
        }
        return b.build();
    }
}
