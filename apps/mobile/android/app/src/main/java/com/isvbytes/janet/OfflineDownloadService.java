package com.isvbytes.janet;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import androidx.core.app.NotificationCompat;

import org.json.JSONObject;

import java.io.File;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URLEncoder;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

public class OfflineDownloadService extends Service {
    private static final String CHANNEL_ID = "polly_offline_download";
    private static final Map<String, Boolean> CANCEL_FLAGS = new ConcurrentHashMap<>();
    /** 公网单流带宽有限（~1.5Mbps），分片并发把吞吐拉起来 */
    private static final int CHUNKS = 6;
    /** 单分片最多尝试次数（隧道偶发 stall 时靠它自愈） */
    private static final int MAX_CHUNK_ATTEMPTS = 8;
    /** 分片读超时：公网 stall 时尽快断开重连，而不是干等 */
    private static final long CHUNK_READ_TIMEOUT_MS = 12000L;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        String mediaId = intent.getStringExtra(OfflineConfig.EXTRA_MEDIA_ID);
        if (mediaId == null) return START_NOT_STICKY;

        if (OfflineConfig.ACTION_CANCEL.equals(intent.getStringExtra(OfflineConfig.EXTRA_ACTION))) {
            CANCEL_FLAGS.put(mediaId, true);
            JSONObject ch = new JSONObject();
            put(ch, "status", "cancelled");
            put(ch, "progress", 0);
            OfflineStore.update(this, mediaId, ch);
            broadcast(mediaId, "cancelled", 0);
            stopSelf();
            return START_NOT_STICKY;
        }

        CANCEL_FLAGS.put(mediaId, false);
        int notificationId = Math.abs(mediaId.hashCode()) % 100000 + 1000;
        String title = intent.getStringExtra(OfflineConfig.EXTRA_TITLE);
        if (title == null || title.isEmpty()) title = "下载离线资源";
        startForeground(notificationId, buildNotification(title, 0, null));

        final String finalTitle = title;
        final int sid = startId;
        final int nid = notificationId;
        new Thread(() -> doDownload(intent, mediaId, finalTitle, sid, nid)).start();
        return START_NOT_STICKY;
    }

    private void doDownload(Intent intent, String id, String title, int startId, int notificationId) {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wakeLock = pm == null ? null
                : pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "polly:offline-download");
        if (wakeLock != null) wakeLock.acquire(4 * 60 * 60 * 1000L);

        try {
            String series = intent.getStringExtra(OfflineConfig.EXTRA_SERIES);
            long sizeHint = intent.getLongExtra(OfflineConfig.EXTRA_SIZE, 0);
            boolean hasSubHint = intent.getBooleanExtra(OfflineConfig.EXTRA_HAS_SUB, false);
            String metaJson = intent.getStringExtra(OfflineConfig.EXTRA_META);

            if (series == null || sizeHint <= 0) {
                try {
                    String metaBody = OfflineHttp.get(OfflineConfig.BASE_URL + "/api/media/" + encode(id));
                    JSONObject item = new JSONObject(metaBody).optJSONObject("item");
                    if (item != null) {
                        if (series == null) series = item.optString("series", "");
                        if (sizeHint <= 0) sizeHint = item.optLong("sizeBytes", 0);
                        if (!hasSubHint) hasSubHint = item.optBoolean("hasSubtitle", false);
                    }
                } catch (Exception ignored) {
                }
            }

            JSONObject base = new JSONObject();
            put(base, "id", id);
            put(base, "title", title);
            put(base, "series", series == null ? "" : series);
            put(base, "sizeBytes", sizeHint);
            put(base, "status", "downloading");
            put(base, "progress", 0);
            put(base, "hasSubtitle", hasSubHint);
            if (metaJson != null && !metaJson.isEmpty()) put(base, "meta", metaJson);
            put(base, "updatedAt", System.currentTimeMillis());
            OfflineStore.upsert(this, base);

            File subFile = OfflineStore.subtitleFile(this, id);
            boolean subOk = false;
            try {
                String subJson = OfflineHttp.get(
                        OfflineConfig.BASE_URL + "/api/media/" + encode(id) + "/subtitles");
                JSONObject parsed = new JSONObject(subJson);
                if (parsed.optJSONArray("cues") != null) {
                    OfflineStore.writeFile(subFile, subJson);
                    subOk = true;
                }
            } catch (Exception ignored) {
            }

            File partial = OfflineStore.partialFile(this, id);
            // 离线只下 480p：显式带 q=480p，避免任何情况下回落到原片
            String videoUrl = OfflineConfig.BASE_URL + "/api/media/" + encode(id) + "/stream?q=480p";

            final AtomicLong bytesDone = new AtomicLong();
            final long[] lastStoreAt = new long[] { 0L };
            OfflineHttp.ProgressListener progressListener = new OfflineHttp.ProgressListener() {
                @Override
                public void onProgress(long d, long t, boolean fin) {
                    double pct = t > 0 ? Math.min(99.99, d * 100.0 / t) : 0;
                    if (fin) pct = 100;
                    long now = System.currentTimeMillis();
                    boolean persist = fin || now - lastStoreAt[0] > 1200;
                    if (persist) lastStoreAt[0] = now;
                    if (persist) {
                        JSONObject ch = new JSONObject();
                        put(ch, "status", fin ? "processing" : "downloading");
                        put(ch, "progress", pct);
                        put(ch, "downloadedBytes", d);
                        put(ch, "totalBytes", t);
                        put(ch, "updatedAt", now);
                        OfflineStore.update(getApplicationContext(), id, ch);
                    }
                    broadcast(id, fin ? "processing" : "downloading", (int) pct, d, t);
                    startForeground(notificationId, buildNotification(title, (int) Math.floor(pct),
                            null));
                }

                @Override
                public boolean isCancelled() {
                    return Boolean.TRUE.equals(CANCEL_FLAGS.get(id));
                }
            };

            // 公网隧道偶发整体 stall：单次失败后带着已下载进度整体重试（最多 3 轮）
            Exception lastFailure = null;
            for (int jobAttempt = 0; jobAttempt < 3; jobAttempt++) {
                try {
                    downloadVideo(videoUrl, partial, id, progressListener);
                    lastFailure = null;
                    break;
                } catch (InterruptedException ie) {
                    throw ie;
                } catch (Exception e) {
                    lastFailure = e;
                    if (jobAttempt < 2) {
                        try { Thread.sleep(2000L * (jobAttempt + 1)); } catch (InterruptedException ie) { throw ie; }
                    }
                }
            }
            if (lastFailure != null) throw lastFailure;

            if (Boolean.TRUE.equals(CANCEL_FLAGS.get(id))) throw new InterruptedException("cancelled");

            File finalVideo = OfflineStore.videoFile(this, id);
            if (finalVideo.exists()) finalVideo.delete();
            if (!partial.renameTo(finalVideo)) throw new IllegalStateException("无法写入本地视频文件");

            JSONObject done = new JSONObject();
            put(done, "status", "done");
            put(done, "progress", 100);
            put(done, "hasSubtitle", subOk);
            put(done, "downloadedBytes", finalVideo.length());
            put(done, "totalBytes", finalVideo.length());
            put(done, "sizeBytes", finalVideo.length());
            put(done, "updatedAt", System.currentTimeMillis());
            OfflineStore.update(this, id, done);
            broadcast(id, "done", 100);
        } catch (InterruptedException e) {
            JSONObject ch = new JSONObject();
            put(ch, "status", "cancelled");
            put(ch, "updatedAt", System.currentTimeMillis());
            OfflineStore.update(this, id, ch);
            broadcast(id, "cancelled", 0);
        } catch (Exception e) {
            JSONObject ch = new JSONObject();
            put(ch, "status", "error");
            put(ch, "error", e.getMessage() == null ? "下载失败" : e.getMessage());
            put(ch, "updatedAt", System.currentTimeMillis());
            OfflineStore.update(this, id, ch);
            broadcast(id, "error", 0);
        } finally {
            CANCEL_FLAGS.remove(id);
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf(startId);
        }
    }

    /** 分片并发下载；支持断点续传（chunks.json 记录各分片已写入偏移）。返回总字节数。 */
    private long downloadVideo(String url, File target, String id,
                               OfflineHttp.ProgressListener listener) throws Exception {
        long total = 0;
        boolean rangeable = false;

        // 统一用 Range 0-0 探测：/stream 会 302 到 MinIO 预签名 URL，而预签名只签了 GET，
        // HEAD 必然 403；Range GET 同时能拿到总大小和是否支持分片。
        if (total <= 0) {
            try {
                HttpURLConnection probe = OfflineHttp.open(url, CHUNK_READ_TIMEOUT_MS);
                try {
                    probe.setRequestProperty("Range", "bytes=0-0");
                    int pcode = probe.getResponseCode();
                    if (pcode == 409) {
                        throw new IllegalStateException("HTTP 409（480p 尚未就绪，请先生成 480p）");
                    }
                    if (pcode == HttpURLConnection.HTTP_PARTIAL) {
                        String cr = probe.getHeaderField("Content-Range");
                        if (cr != null) {
                            int slash = cr.lastIndexOf('/');
                            if (slash > 0 && slash < cr.length() - 1) {
                                try {
                                    total = Long.parseLong(cr.substring(slash + 1).trim());
                                } catch (NumberFormatException ignored2) {
                                }
                            }
                        }
                        if (total > 0) rangeable = true;
                    }
                } finally {
                    probe.disconnect();
                }
            } catch (Exception ignored) {
            }
        }

        final long totalFinal = total;

        File parent = target.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();

        if (!rangeable || total <= 0) {
            OfflineHttp.downloadToFile(url, target, new OfflineHttp.ProgressListener() {
                @Override
                public void onProgress(long downloaded, long t, boolean done) {
                    listener.onProgress(downloaded, t, done);
                }

                @Override
                public boolean isCancelled() {
                    return Boolean.TRUE.equals(CANCEL_FLAGS.get(id));
                }
            });
            return target.length();
        }

        long chunkSize = total / CHUNKS;
        long[] chunkStart = new long[CHUNKS];
        long[] chunkEnd = new long[CHUNKS];
        for (int i = 0; i < CHUNKS; i++) {
            chunkStart[i] = (long) i * chunkSize;
            chunkEnd[i] = (i == CHUNKS - 1) ? (total - 1) : (chunkStart[i] + chunkSize - 1);
        }

        File stateFile = new File(parent, "chunks.json");
        long[] positions = loadChunkState(stateFile, chunkStart, chunkEnd);
        if (positions == null) {
            if (target.exists()) target.delete();
            stateFile.delete();
            positions = chunkStart.clone();
        }

        long initial = 0;
        for (int i = 0; i < CHUNKS; i++) initial += (positions[i] - chunkStart[i]);
        final long[] pos = positions;
        final Object posLock = new Object();
        AtomicLong done = new AtomicLong(initial);
        AtomicLong lastStore = new AtomicLong(0);
        AtomicLong lastState = new AtomicLong(0);
        AtomicBoolean cancelled = new AtomicBoolean(false);
        final Throwable[] failure = new Throwable[1];

        listener.onProgress(initial, totalFinal, false);

        Thread[] workers = new Thread[CHUNKS];
        for (int i = 0; i < CHUNKS; i++) {
            final int idx = i;
            final long end = chunkEnd[i];
            workers[i] = new Thread(() -> {
                for (int attempt = 0; attempt < MAX_CHUNK_ATTEMPTS; attempt++) {
                    if (cancelled.get() || Boolean.TRUE.equals(CANCEL_FLAGS.get(id))) return;
                    if (attempt > 0) {
                        try {
                            Thread.sleep(Math.min(8000L, 800L * attempt));
                        } catch (InterruptedException ie) {
                            return;
                        }
                    }
                    try {
                        long from;
                        synchronized (posLock) {
                            from = pos[idx];
                        }
                        if (from > end) return;
                        HttpURLConnection conn = OfflineHttp.open(url, CHUNK_READ_TIMEOUT_MS);
                        try {
                            conn.setRequestProperty("Range", "bytes=" + from + "-" + end);
                            int code = conn.getResponseCode();
                            if (code != HttpURLConnection.HTTP_PARTIAL) {
                                throw new IllegalStateException("分片 " + idx + " HTTP " + code);
                            }
                            try (InputStream in = conn.getInputStream();
                                 RandomAccessFile raf = new RandomAccessFile(target, "rw")) {
                                raf.seek(from);
                                byte[] buf = new byte[64 * 1024];
                                int n;
                                while ((n = in.read(buf)) != -1) {
                                    if (Boolean.TRUE.equals(CANCEL_FLAGS.get(id))) {
                                        throw new InterruptedException("cancelled");
                                    }
                                    raf.write(buf, 0, n);
                                    long now = System.currentTimeMillis();
                                    long d;
                                    synchronized (posLock) {
                                        pos[idx] += n;
                                        d = done.addAndGet(n);
                                    }
                                    if (now - lastStore.get() > 800) {
                                        lastStore.set(now);
                                        listener.onProgress(d, totalFinal, false);
                                    }
                                    if (now - lastState.get() > 1500) {
                                        lastState.set(now);
                                        saveChunkState(stateFile, pos, posLock);
                                    }
                                }
                            }
                        } finally {
                            conn.disconnect();
                        }
                        long after;
                        synchronized (posLock) {
                            after = pos[idx];
                        }
                        saveChunkState(stateFile, pos, posLock);
                        if (after > end) return; // 本分片完成
                        throw new IllegalStateException("分片 " + idx + " 提前结束");
                    } catch (InterruptedException t) {
                        cancelled.set(true);
                        synchronized (failure) {
                            if (failure[0] == null) failure[0] = t;
                        }
                        saveChunkState(stateFile, pos, posLock);
                        return;
                    } catch (Throwable t) {
                        synchronized (failure) {
                            failure[0] = t;
                        }
                        saveChunkState(stateFile, pos, posLock);
                        if (attempt == MAX_CHUNK_ATTEMPTS - 1) {
                            cancelled.set(true);
                            return;
                        }
                    }
                }
            });
            workers[i].start();
        }

        for (Thread w : workers) w.join();

        boolean complete = true;
        for (int i = 0; i < CHUNKS; i++) {
            synchronized (posLock) {
                if (pos[i] <= chunkEnd[i]) complete = false;
            }
        }
        if (failure[0] instanceof InterruptedException) throw new InterruptedException("cancelled");
        if (Boolean.TRUE.equals(CANCEL_FLAGS.get(id))) throw new InterruptedException("cancelled");
        if (!complete) {
            Throwable t = failure[0];
            String msg = (t == null || t.getMessage() == null) ? "下载中断" : t.getMessage();
            throw new IllegalStateException(msg, t);
        }
        listener.onProgress(totalFinal, totalFinal, true);
        stateFile.delete();
        return total;
    }

    /** 读取续传状态；不存在或不合法返回 null（调用方会重新开始） */
    private long[] loadChunkState(File stateFile, long[] chunkStart, long[] chunkEnd) {
        if (!stateFile.exists()) return null;
        try {
            String json = OfflineStore.readFile(stateFile);
            if (json == null || json.isEmpty()) return null;
            org.json.JSONArray arr = new org.json.JSONArray(json);
            if (arr.length() != CHUNKS) return null;
            long[] pos = new long[CHUNKS];
            for (int i = 0; i < CHUNKS; i++) {
                long v = arr.optLong(i, -1);
                if (v < chunkStart[i] || v > chunkEnd[i] + 1) return null;
                pos[i] = v;
            }
            return pos;
        } catch (Exception e) {
            return null;
        }
    }

    private void saveChunkState(File stateFile, long[] positions, Object lock) {
        try {
            org.json.JSONArray arr = new org.json.JSONArray();
            synchronized (lock) {
                for (long p : positions) arr.put(p);
            }
            OfflineStore.writeFile(stateFile, arr.toString());
        } catch (Exception ignored) {
        }
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(
                        CHANNEL_ID, "Janet 离线下载", NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("下载视频与字幕到本地");
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildNotification(String title, int percent, String extraText) {
        String text = title + "  " + percent + "%";
        if (extraText != null) text = title + "  " + extraText;
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle("Janet 离线下载")
                .setContentText(text)
                .setOngoing(percent < 100)
                .setOnlyAlertOnce(true)
                .setProgress(100, Math.min(100, percent), false)
                .build();
    }

    private void broadcast(String id, String status, int progress) {
        broadcast(id, status, progress, 0L, 0L);
    }

    private void broadcast(String id, String status, int progress, long done, long total) {
        Intent i = new Intent(OfflineConfig.ACTION_PROGRESS).setPackage(getPackageName());
        i.putExtra(OfflineConfig.EXTRA_MEDIA_ID, id);
        i.putExtra("status", status);
        i.putExtra("progress", progress);
        i.putExtra("downloadedBytes", done);
        i.putExtra("totalBytes", total);
        sendBroadcast(i);
    }

    private static void put(JSONObject o, String key, Object value) {
        try { o.put(key, value); } catch (Exception ignored) {}
    }

    private static String encode(String s) {
        try { return URLEncoder.encode(s, "UTF-8"); } catch (Exception e) { return s; }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
