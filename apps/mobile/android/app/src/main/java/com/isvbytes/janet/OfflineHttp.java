package com.isvbytes.janet;

import android.webkit.CookieManager;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

public final class OfflineHttp {
    private static final int TIMEOUT = 20000;

    public static HttpURLConnection open(String urlString) throws Exception {
        return open(urlString, TIMEOUT);
    }

    public static HttpURLConnection open(String urlString, long readTimeoutMs) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlString).openConnection();
        conn.setConnectTimeout(TIMEOUT);
        conn.setReadTimeout((int) readTimeoutMs);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestProperty("User-Agent", "Janet-Android/1.0");
        String cookies = CookieManager.getInstance().getCookie(OfflineConfig.BASE_URL);
        if (cookies != null && !cookies.isEmpty()) {
            conn.setRequestProperty("Cookie", cookies);
        }
        return conn;
    }

    public static String get(String urlString) throws Exception {
        HttpURLConnection conn = open(urlString);
        try {
            conn.setRequestMethod("GET");
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IllegalStateException("HTTP " + code);
            }
            StringBuilder sb = new StringBuilder();
            try (InputStream in = conn.getInputStream();
                 BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) sb.append(line).append('\n');
            }
            return sb.toString();
        } finally {
            conn.disconnect();
        }
    }

    /**
     * 绕过一切 HTTP/网关缓存地取一个小文件（版本清单专用）。
     *
     * `releases.json` 由 nginx 带 `Cache-Control: public, max-age=300` 返回，
     * 客户端若走默认缓存，发版后最多 5 分钟内仍会读到旧清单 → 表现为「检查不到更新」。
     * 这里同时做三件事：时间戳查询参数、no-cache 请求头、关闭 HttpURLConnection 的本地缓存。
     */
    public static String getFresh(String urlString) throws Exception {
        String sep = urlString.contains("?") ? "&" : "?";
        HttpURLConnection conn = open(urlString + sep + "_t=" + System.currentTimeMillis());
        try {
            conn.setRequestMethod("GET");
            conn.setUseCaches(false);
            conn.setRequestProperty("Cache-Control", "no-cache, no-store, max-age=0");
            conn.setRequestProperty("Pragma", "no-cache");
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IllegalStateException("HTTP " + code);
            }
            StringBuilder sb = new StringBuilder();
            try (InputStream in = conn.getInputStream();
                 BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) sb.append(line).append('\n');
            }
            return sb.toString();
        } finally {
            conn.disconnect();
        }
    }

    public interface ProgressListener {
        void onProgress(long downloaded, long total, boolean done);
        boolean isCancelled();
    }

    public static void downloadToFile(String urlString, File target, ProgressListener listener) throws Exception {
        File parent = target.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();

        long existing = target.exists() ? target.length() : 0;
        HttpURLConnection conn = open(urlString);
        try {
            conn.setRequestMethod("GET");
            if (existing > 0) conn.setRequestProperty("Range", "bytes=" + existing + "-");
            int code = conn.getResponseCode();
            boolean append;
            if (code == HttpURLConnection.HTTP_PARTIAL && existing > 0) {
                append = true;
            } else if (code >= 200 && code < 300) {
                existing = 0;
                append = false;
            } else {
                throw new IllegalStateException(code == 409 ? "HTTP 409（480p 尚未就绪，请先生成 480p）" : "HTTP " + code);
            }

            long lengthHeader = conn.getContentLengthLong();
            long total = (append && lengthHeader > 0) ? existing + lengthHeader
                    : (lengthHeader > 0 ? lengthHeader : -1);

            byte[] buf = new byte[64 * 1024];
            long downloaded = existing;
            long lastReport = 0;
            try (InputStream in = conn.getInputStream();
                 OutputStream out = new FileOutputStream(target, append)) {
                int n;
                while ((n = in.read(buf)) != -1) {
                    if (listener != null && listener.isCancelled()) {
                        throw new InterruptedException("cancelled");
                    }
                    out.write(buf, 0, n);
                    downloaded += n;
                    long now = System.currentTimeMillis();
                    if (listener != null && now - lastReport > 400) {
                        listener.onProgress(downloaded, total, false);
                        lastReport = now;
                    }
                }
                out.flush();
            }
            if (listener != null) listener.onProgress(downloaded, total > 0 ? total : downloaded, true);
        } finally {
            conn.disconnect();
        }
    }

    private OfflineHttp() {}
}
