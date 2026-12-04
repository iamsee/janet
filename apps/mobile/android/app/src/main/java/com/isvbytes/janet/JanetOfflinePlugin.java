package com.isvbytes.janet;

import android.app.Activity;
import android.app.DownloadManager;
import android.database.Cursor;
import android.content.BroadcastReceiver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.content.Context;
import android.content.Intent;
import android.webkit.CookieManager;
import android.content.IntentFilter;
import android.os.Build;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import androidx.activity.result.ActivityResult;

@CapacitorPlugin(name = "JanetOffline")
public class JanetOfflinePlugin extends Plugin {
    private boolean receiverRegistered = false;
    private Context receiverCtx = null;
    private final BroadcastReceiver progressReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            JSObject data = new JSObject();
            data.put("mediaId", intent.getStringExtra(OfflineConfig.EXTRA_MEDIA_ID));
            data.put("status", intent.getStringExtra("status"));
            data.put("progress", intent.getIntExtra("progress", 0));
            data.put("downloadedBytes", intent.getLongExtra("downloadedBytes", 0L));
            data.put("totalBytes", intent.getLongExtra("totalBytes", 0L));
            notifyListeners(OfflineConfig.PROGRESS_EVENT, data);
        }
    };

    @Override
    public void load() {
        if (receiverRegistered) return;
        // 用 ApplicationContext 注册，避免 Activity 重建/切后台时丢事件。
        // Android 13+ 注册非系统广播必须显式声明导出标记，否则抛 SecurityException
        // （旧实现 catch 后静默失败，导致列表进度/状态完全不刷新）。
        Context ctx = getContext().getApplicationContext();
        IntentFilter filter = new IntentFilter(OfflineConfig.ACTION_PROGRESS);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ctx.registerReceiver(progressReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                ctx.registerReceiver(progressReceiver, filter);
            }
            receiverCtx = ctx;
            receiverRegistered = true;
            Log.i("POLLY_DBG", "progress receiver registered");
        } catch (Throwable t) {
            Log.w("POLLY_DBG", "registerReceiver failed", t);
        }
    }

    @Override
    public void handleOnDestroy() {
        if (receiverRegistered && receiverCtx != null) {
            try { receiverCtx.unregisterReceiver(progressReceiver); } catch (Exception ignored) {}
            receiverRegistered = false;
            receiverCtx = null;
        }
        super.handleOnDestroy();
    }

    @PluginMethod
    public void listRemote(PluginCall call) {
        new Thread(() -> {
            try {
                String body = OfflineHttp.get(OfflineConfig.BASE_URL + "/api/media");
                JSONObject root = new JSONObject(body);
                JSONArray items = root.optJSONArray("items");
                JSArray out = new JSArray(items == null ? "[]" : items.toString());
                JSObject res = new JSObject();
                res.put("items", out);
                getActivity().runOnUiThread(() -> call.resolve(res));
            } catch (Exception e) {
                String msg = "读取在线资源失败: " + (e.getMessage() == null ? "未知错误" : e.getMessage());
                getActivity().runOnUiThread(() -> call.reject(msg));
            }
        }).start();
    }

    @PluginMethod
    public void listOffline(PluginCall call) {
        try {
            JSArray arr = new JSArray(OfflineStore.list(getContext()).toString());
            JSObject res = new JSObject();
            res.put("items", arr);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("读取离线资源失败", e);
        }
    }

    @PluginMethod
    public void download(PluginCall call) {
        String id = call.getString("mediaId");
        if (id == null || id.isEmpty()) {
            call.reject("缺少 mediaId");
            return;
        }
        Context ctx = getContext();
        Intent i = new Intent(ctx, OfflineDownloadService.class);
        i.putExtra(OfflineConfig.EXTRA_MEDIA_ID, id);
        i.putExtra(OfflineConfig.EXTRA_TITLE, call.getString("title", id));
        i.putExtra(OfflineConfig.EXTRA_SERIES, call.getString("series", ""));
        i.putExtra(OfflineConfig.EXTRA_SIZE, call.getLong("sizeBytes", 0L));
        i.putExtra(OfflineConfig.EXTRA_HAS_SUB, call.getBoolean("hasSubtitle", false));
        i.putExtra(OfflineConfig.EXTRA_META, call.getString("meta", ""));
        // WebView 的登录 cookie 必须先落盘，否则后台下载线程读不到会话（表现为全部 404）
        try {
            CookieManager.getInstance().flush();
        } catch (Throwable ignored) {
        }
        android.util.Log.i("POLLY_DBG", "download() calling startForegroundService for " + id);
        try {
            ctx.startForegroundService(i);
            android.util.Log.i("POLLY_DBG", "startForegroundService accepted");
        } catch (Throwable t) {
            android.util.Log.w("POLLY_DBG", "startForegroundService threw", t);
            call.reject("启动下载服务失败: " + t);
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("mediaId");
        if (id == null) {
            call.reject("缺少 mediaId");
            return;
        }
        Intent i = new Intent(getContext(), OfflineDownloadService.class);
        i.putExtra(OfflineConfig.EXTRA_ACTION, OfflineConfig.ACTION_CANCEL);
        i.putExtra(OfflineConfig.EXTRA_MEDIA_ID, id);
        getContext().startService(i);
        call.resolve();
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String id = call.getString("mediaId");
        if (id == null) {
            call.reject("缺少 mediaId");
            return;
        }
        OfflineStore.remove(getContext(), id);
        call.resolve();
    }

    @PluginMethod
    public void getSubtitles(PluginCall call) {
        String id = call.getString("mediaId");
        if (id == null) {
            call.reject("缺少 mediaId");
            return;
        }
        String json = OfflineStore.readFile(OfflineStore.subtitleFile(getContext(), id));
        JSObject res = new JSObject();
        res.put("json", json == null ? "" : json);
        call.resolve(res);
    }

    @PluginMethod
    public void getRemoteSubtitles(PluginCall call) {
        String id = call.getString("mediaId");
        if (id == null) {
            call.reject("缺少 mediaId");
            return;
        }
        new Thread(() -> {
            try {
                String body = OfflineHttp.get(OfflineConfig.BASE_URL + "/api/media/" + id + "/subtitles");
                JSObject res = new JSObject();
                res.put("json", body);
                getActivity().runOnUiThread(() -> call.resolve(res));
            } catch (Exception e) {
                JSObject res = new JSObject();
                res.put("json", "");
                getActivity().runOnUiThread(() -> call.resolve(res));
            }
        }).start();
    }

    @PluginMethod
    public void getVideoPath(PluginCall call) {
        String id = call.getString("mediaId");
        if (id == null) {
            call.reject("缺少 mediaId");
            return;
        }
        File video = OfflineStore.videoFile(getContext(), id);
        JSObject res = new JSObject();
        res.put("path", video.exists() ? video.getAbsolutePath() : "");
        call.resolve(res);
    }

    @PluginMethod
    public void saveProgress(PluginCall call) {
        String id = call.getString("mediaId");
        if (id == null) {
            call.reject("缺少 mediaId");
            return;
        }
        JSONObject ch = new JSONObject();
        try {
            if (call.hasOption("positionMs")) ch.put("positionMs", call.getLong("positionMs", 0L));
            if (call.hasOption("subtitleOffsetMs")) ch.put("subtitleOffsetMs", call.getLong("subtitleOffsetMs", 0L));
            if (call.hasOption("subtitleEnabled")) ch.put("subtitleEnabled", call.getBoolean("subtitleEnabled", true));
            if (call.hasOption("speed")) ch.put("speed", call.getDouble("speed", 1.0));
        } catch (Exception ignored) {
        }
        OfflineStore.update(getContext(), id, ch);
        call.resolve();
    }

    /**
     * 把导出链接保存到系统「下载/Janet」。
     *
     * 用 MediaStore（这台模拟器的 DownloadManager service 不可用，且 MediaStore 一行代码就能落盘）。
     * 注意 MediaStore 会按 MIME 改写扩展名（.srt + text/plain → .srt.txt），
     * 所以写完后用 update(DISPLAY_NAME) 恢复原名，并读回真实名返回给界面。
     */
    @PluginMethod
    public void saveDownload(PluginCall call) {
        String url = call.getString("url");
        String filename = call.getString("filename", "janet-export.txt");
        if (url == null || url.isEmpty()) {
            call.reject("缺少 url");
            return;
        }
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            url = OfflineConfig.BASE_URL + (url.startsWith("/") ? url : "/" + url);
        }
        final String targetUrl = url;
        final String name = filename;
        final Context ctx = getContext();
        new Thread(() -> {
            try {
                HttpURLConnection conn = OfflineHttp.open(targetUrl, 60000);
                conn.setRequestMethod("GET");
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) throw new IllegalStateException("HTTP " + code);

                String mime = mimeFor(name);
                String saved;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                    if (mime != null && !mime.isEmpty()) v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                    v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Janet");
                    v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) throw new IllegalStateException("无法创建下载文件");
                    try (InputStream in = conn.getInputStream();
                         OutputStream out = ctx.getContentResolver().openOutputStream(uri)) {
                        copy(in, out);
                    }
                    // 落盘后恢复原始文件名（MediaStore 按 MIME 加了 .txt）
                    ContentValues ren = new ContentValues();
                    ren.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                    ren.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    try {
                        ctx.getContentResolver().update(uri, ren, null, null);
                    } catch (Exception ignored) {
                    }
                    String actual = name;
                    try (Cursor c = ctx.getContentResolver().query(
                            uri, new String[]{MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null)) {
                        if (c != null && c.moveToFirst()) actual = c.getString(0);
                    } catch (Exception ignored) {
                    }
                    saved = "Download/Janet/" + actual;
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Janet");
                    if (!dir.exists()) dir.mkdirs();
                    File f = new File(dir, name);
                    try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(f)) {
                        copy(in, out);
                    }
                    saved = f.getAbsolutePath();
                }
                JSObject ret = new JSObject();
                ret.put("saved", saved);
                getActivity().runOnUiThread(() -> call.resolve(ret));
            } catch (Exception e) {
                Log.e("POLLY_EXPORT", "saveDownload failed: " + e, e);
                String msg = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                getActivity().runOnUiThread(() -> call.reject("保存失败：" + msg));
            }
        }).start();
    }

    /** 扩展名 → MIME（尽量用 MimeTypeMap 认识的值，减少 MediaStore 改写） */
    private static String mimeFor(String filename) {
        String lower = filename.toLowerCase();
        if (lower.endsWith(".csv")) return "text/csv";
        if (lower.endsWith(".tsv")) return "text/tab-separated-values";
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".srt")) return "application/x-subrip";
        if (lower.endsWith(".vtt")) return "text/vtt";
        if (lower.endsWith(".pdf")) return "application/pdf";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".srtx") || lower.endsWith(".ass") || lower.endsWith(".lrc")) return "";
        return "text/plain";
    }

    /**
     * 原生文本文件选择：返回 { filename, content, sizeBytes }，不依赖 WebView 的 file input。
     * 生词导入（text/plain）与字幕导入（*&#47;* 或字幕 MIME）都用这一个方法。
     */
    @PluginMethod
    public void pickTextFile(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        String mime = call.getString("mime", "text/plain");
        intent.setType(mime == null || mime.isEmpty() ? "text/plain" : mime);
        JSArray mimes = call.getArray("mimes");
        if (mimes != null) {
            try {
                String[] arr = new String[mimes.length()];
                for (int i = 0; i < mimes.length(); i++) arr[i] = mimes.getString(i);
                intent.putExtra(Intent.EXTRA_MIME_TYPES, arr);
            } catch (Exception ignored) {
            }
        }
        startActivityForResult(call, intent, "textFilePicked");
    }

    @ActivityCallback
    private void textFilePicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("已取消");
            return;
        }
        Uri uri = result.getData().getData();
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            if (in == null) throw new IllegalStateException("无法打开文件");
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) {
                bos.write(buf, 0, n);
                if (bos.size() > 12 * 1024 * 1024) throw new IllegalStateException("文件超过 12MB");
            }
            String name = uri.getLastPathSegment();
            if (name == null) name = "import.txt";
            JSObject ret = new JSObject();
            ret.put("filename", name);
            ret.put("content", bos.toString("UTF-8"));
            ret.put("sizeBytes", bos.size());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("读取失败：" + e.getMessage());
        }
    }

    private static void copy(InputStream in, OutputStream out) throws Exception {
        byte[] buf = new byte[64 * 1024];
        int n;
        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
        out.flush();
    }
}
