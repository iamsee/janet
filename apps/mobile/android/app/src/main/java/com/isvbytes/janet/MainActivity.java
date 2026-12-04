package com.isvbytes.janet;

import android.Manifest;
import android.app.DownloadManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Environment;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.webkit.ServiceWorkerClientCompat;
import androidx.webkit.ServiceWorkerControllerCompat;
import androidx.webkit.WebViewFeature;
import androidx.appcompat.app.AlertDialog;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;

import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    /** 首页再按一次退出的时间窗 */
    private static final long EXIT_PRESS_WINDOW_MS = 2000L;

    /**
     * 离线包：**和在线主站同一套前端构建产物**（polly-web/offline-app），
     * 由本地 assets 在远端 origin 的 /__offline-app/* 下直接返回。
     *
     * 为什么还挂在远端 origin：Capacitor 的桥是按 appUrl 的 origin 用 document-start 注入的，
     * errorPath 走 https://localhost 拿不到桥（历史故障）；同一个 origin 才能用离线插件。
     */
    private static final String SITE_ORIGIN = "https://janet.isvbytes.com";
    private static final String OFFLINE_APP_PREFIX = "/__offline-app";
    /** 共用组件里的站点图标（/?… 页面引用绝对路径），离线时也从本地给 */
    private static final String OFFLINE_SHARED_PREFIX = "/icons/";
    private static final String OFFLINE_SHELL_URL = SITE_ORIGIN + OFFLINE_APP_PREFIX + "/index.html";

    /**
     * 询问 Web 层是否消费本次返回（关闭弹层 / 抽屉 / 选集等）。
     * 同步返回布尔值，HTTP 那次网络请求不受影响。
     */
    private static final String JS_BACK_PROBE =
            "(function(){try{return !!(window.__janetBack&&window.__janetBack());}catch(e){return false;}})()";

    private long lastBackPressAt = 0L;
    /** 手势/按键可能重复派发，250ms 内只处理一次 */
    private long lastDispatchAt = 0L;

    private final OnBackPressedCallback backCallback = new OnBackPressedCallback(true) {
        @Override
        public void handleOnBackPressed() {
            handleJanetBack();
        }
    };

    public MainActivity() {
        // 兜底：任何附件链接（导出、文档原文件）在 WebView 里默认毫无反应，
        // 统一交给系统 DownloadManager（带会话 Cookie），即使旧版 Web 包也能下载。
        try {
            getBridge().getWebView().setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
                if (url == null || url.startsWith("blob:") || url.startsWith("data:")) return;
                try {
                    String cookies = CookieManager.getInstance().getCookie(url);
                    String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
                    DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                    req.setTitle(name);
                    req.setDescription("Janet 导出");
                    req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "Janet/" + name);
                    if (cookies != null && !cookies.isEmpty()) req.addRequestHeader("Cookie", cookies);
                    if (userAgent != null) req.addRequestHeader("User-Agent", userAgent);
                    DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                    if (dm != null) {
                        dm.enqueue(req);
                        Toast.makeText(this, "开始下载：" + name, Toast.LENGTH_SHORT).show();
                    }
                } catch (Exception e) {
                    Toast.makeText(this, "下载失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            });
        } catch (Throwable ignored) {
        }

        registerPlugin(JanetOfflinePlugin.class);
        registerPlugin(JanetUpdatePlugin.class);
        registerPlugin(JanetCachePlugin.class);
        registerPlugin(JanetKeysPlugin.class);
    }

    /**
     * 回到前台时，如果 WebView 还停在本地兜底页（offline.html），自动重载站点。
     * 场景：冷启动无网 / 部署窗口短暂 5xx → 兜底页；网络恢复后切回来应自动继续。
     */
    @Override
    public void onResume() {
        super.onResume();
        try {
            com.getcapacitor.Bridge bridge = getBridge();
            if (bridge == null) return;
            WebView webView = bridge.getWebView();
            if (webView == null) return;
            String url = webView.getUrl();
            if (url == null || !url.contains(OFFLINE_APP_PREFIX)) return;
            String site = bridge.getServerUrl();
            if (site == null || site.isEmpty()) site = "https://janet.isvbytes.com/";
            webView.loadUrl(site);
        } catch (Throwable ignored) {
        }
    }

    /**
     * 单词模式内的音量键：拦截，不调系统音量、不弹音量面板。
     * 只在 ACTION_DOWN 且 repeatCount==0 时派发一次（长按音量键不连跳）。
     */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        final int code = event.getKeyCode();
        if ((code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN)
                && JanetKeysPlugin.isWordMode()) {
            if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                JanetKeysPlugin.emitVolumeKey(code == KeyEvent.KEYCODE_VOLUME_UP ? "up" : "down");
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // App 升级后首次启动清一次 WebView HTTP 缓存：避免旧 JS/CSS 被 Service Worker 长期缓存。
        // 只清 Web 缓存，不碰 OfflineStore 里的已下载视频。
        try {
            long versionCode;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                versionCode = getPackageManager().getPackageInfo(getPackageName(), 0).getLongVersionCode();
            } else {
                versionCode = getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
            }
            SharedPreferences sp = getSharedPreferences("janet_cache", MODE_PRIVATE);
            if (sp.getLong("cleared_version", 0L) != versionCode) {
                WebView web = bridge == null ? null : bridge.getWebView();
                if (web != null) {
                    web.clearCache(true);
                    web.clearFormData();
                }
                sp.edit().putLong("cleared_version", versionCode).apply();
            }
        } catch (Exception ignored) {
        }
        // Android 13+ 手势返回 / 三键导航统一走 OnBackPressedDispatcher
        getOnBackPressedDispatcher().addCallback(this, backCallback);
        // Android 13+ 预测性返回（手势导航走这条）：显式注册，避免壳层未桥接时手势落到系统默认行为
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                        android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                        this::handleJanetBack);
            } catch (Exception ignored) {
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1001);
        }
        // 离线兜底：主文档加载失败 / 5xx 时，在远端 origin 上返回共用前端产物
        installOfflineShellClient();
        // 冷启动就没网时不必等 WebView 走完 DNS 超时：直接挂离线包
        if (!hasNetwork()) {
            android.webkit.WebView w = getBridge() == null ? null : getBridge().getWebView();
            if (w != null) w.postDelayed(() -> w.loadUrl(OFFLINE_SHELL_URL), 120);
        }
        // 启动后延迟自动检查新版本，避免与首屏加载抢资源
        findViewById(android.R.id.content).postDelayed(this::autoCheckUpdate, 4000);
    }

    /** 老系统 / 三键导航的兜底路径 */
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleJanetBack();
    }

    /** 有「可上网」的活动网络才认为在线；飞航/断网时直接走离线包 */
    private boolean hasNetwork() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            Network network = cm.getActiveNetwork();
            if (network == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(network);
            return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Throwable ignored) {
            return true;
        }
    }

    /**
     * 离线包服务：两条链路都要接管。
     *
     * 1. 普通 WebView 请求 → {@link OfflineShellClient}；
     * 2. **Service Worker 发出的请求** → {@link ServiceWorkerClient}。
     *    站点注册过 Serwist SW，冷启动断网时 SW 会先接管 asset 请求并直接失败（实测白屏根因），
     *    WebViewClient 根本收不到这些请求。
     */
    private void installOfflineShellClient() {
        try {
            Bridge bridge = getBridge();
            if (bridge == null || bridge.getWebView() == null) return;
            bridge.getWebView().setWebViewClient(new OfflineShellClient(bridge));
        } catch (Throwable ignored) {
        }
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) {
                ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(new ServiceWorkerClientCompat() {
                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                        Uri uri = request.getUrl();
                        if (isShell(uri)) return shellResponse(uri);
                        if (isSiteRoot(uri) && !hasNetwork()) return shellResponse(Uri.parse(OFFLINE_SHELL_URL));
                        return null;
                    }
                });
            }
        } catch (Throwable ignored) {
        }
    }

    private boolean isShell(Uri uri) {
        if (uri == null) return false;
        String host = uri.getHost();
        String path = uri.getPath();
        if (!"janet.isvbytes.com".equalsIgnoreCase(host) || path == null) return false;
        return path.equals(OFFLINE_APP_PREFIX)
                || path.startsWith(OFFLINE_APP_PREFIX + "/")
                || path.startsWith(OFFLINE_SHARED_PREFIX);
    }

    private boolean isSiteRoot(Uri uri) {
        if (uri == null) return false;
        String path = uri.getPath();
        return "janet.isvbytes.com".equalsIgnoreCase(uri.getHost())
                && (path == null || path.isEmpty() || "/".equals(path));
    }

    private String mimeOf(String path) {
        if (path.endsWith(".js") || path.endsWith(".mjs")) return "application/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".json") || path.endsWith(".map")) return "application/json";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
        if (path.endsWith(".webp")) return "image/webp";
        if (path.endsWith(".woff2")) return "font/woff2";
        if (path.endsWith(".woff")) return "font/woff";
        if (path.endsWith(".ttf")) return "font/ttf";
        return "application/octet-stream";
    }

    private WebResourceResponse shellResponse(Uri uri) {
        String path = uri == null ? null : uri.getPath();
        if (path == null) path = OFFLINE_APP_PREFIX;
        String rel;
        if (path.startsWith(OFFLINE_SHARED_PREFIX)) {
            rel = path;
        } else {
            rel = path.equals(OFFLINE_APP_PREFIX) ? "/index.html" : path.substring(OFFLINE_APP_PREFIX.length());
        }
        if (rel.isEmpty() || "/".equals(rel)) rel = "/index.html";
        try {
            InputStream in = getAssets().open("public/offline-app" + rel);
            String mime = mimeOf(rel);
            String encoding = mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json")
                    ? "utf-8" : null;
            return new WebResourceResponse(
                    mime,
                    encoding,
                    200,
                    "OK",
                    Collections.singletonMap("Cache-Control", "no-store"),
                    in);
        } catch (IOException e) {
            byte[] body = "offline asset missing".getBytes(java.nio.charset.StandardCharsets.UTF_8);
            return new WebResourceResponse(
                    "text/plain",
                    "utf-8",
                    404,
                    "Not Found",
                    Collections.singletonMap("Cache-Control", "no-store"),
                    new java.io.ByteArrayInputStream(body));
        }
    }

    /** 保留 Capacitor 的本地服务/代理行为，只在主文档失败时接管到离线库 */
    private class OfflineShellClient extends BridgeWebViewClient {
        OfflineShellClient(Bridge bridge) {
            super(bridge);
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (isShell(request.getUrl())) return shellResponse(request.getUrl());
            // 离线时站点首页直接给离线包：既省掉 DNS 超时，也避免「回线上」按钮把页面打白
            if (isSiteRoot(request.getUrl()) && !hasNetwork()) {
                return shellResponse(Uri.parse(OFFLINE_SHELL_URL));
            }
            return super.shouldInterceptRequest(view, request);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request != null && request.isForMainFrame()) {
                view.loadUrl(OFFLINE_SHELL_URL);
                return;
            }
            super.onReceivedError(view, request, error);
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
            // 公网隧道 502/503 时也落到离线库，而不是让用户看一屏服务端错误
            if (request != null && request.isForMainFrame() && errorResponse != null && errorResponse.getStatusCode() >= 500) {
                view.loadUrl(OFFLINE_SHELL_URL);
                return;
            }
            super.onReceivedHttpError(view, request, errorResponse);
        }
    }

    /**
     * 返回手势的三级处理（与主流 App 一致）：
     *   1. 有弹层 → 关闭弹层
     *   2. WebView 有历史 → 后退一页（详情播放页 → 媒体库列表）
     *   3. 已在首屏 → 首次提示"再按一次退出"，2 秒内再按才真正退出
     */
    private void handleJanetBack() {
        long dispatchNow = SystemClock.elapsedRealtime();
        if (dispatchNow - lastDispatchAt < 250L) return;
        lastDispatchAt = dispatchNow;

        final WebView web = (bridge != null) ? bridge.getWebView() : null;
        if (web == null) {
            handleRootBack();
            return;
        }
        try {
            web.evaluateJavascript(JS_BACK_PROBE, value -> {
                if (isJsTrue(value)) return;
                try {
                    if (web.canGoBack()) {
                        web.goBack();
                        return;
                    }
                } catch (Exception ignored) {
                }
                handleRootBack();
            });
        } catch (Exception e) {
            handleRootBack();
        }
    }

    private boolean isJsTrue(String value) {
        if (value == null) return false;
        String v = value.trim();
        return "true".equals(v) || "\"true\"".equals(v);
    }

    private void handleRootBack() {
        long now = SystemClock.elapsedRealtime();
        if (lastBackPressAt > 0 && now - lastBackPressAt <= EXIT_PRESS_WINDOW_MS) {
            lastBackPressAt = 0L;
            // 二次确认：真正退出应用
            finishAffinity();
            return;
        }
        lastBackPressAt = now;
        Toast.makeText(this, R.string.back_to_exit_hint, Toast.LENGTH_SHORT).show();
    }

    private void autoCheckUpdate() {
        // 网络检查必须放后台线程，弹窗回 UI 线程
        new Thread(() -> {
            try {
                final JSONObject manifest = UpdateChecker.fetchManifest(this);
                if (!UpdateChecker.isNewer(manifest, this)) return;
                runOnUiThread(() -> {
                    try {
                        new AlertDialog.Builder(this)
                                .setTitle("发现新版本")
                                .setMessage(UpdateChecker.buildSummary(this, manifest))
                                .setPositiveButton("立即更新", (d, w) -> {
                                    Intent i = new Intent(this, UpdateService.class);
                                    i.putExtra(UpdateService.EXTRA_URL, manifest.optString("downloadUrl", ""));
                                    try {
                                        startForegroundService(i);
                                    } catch (Exception ignored) {
                                    }
                                })
                                .setNegativeButton("稍后", null)
                                .show();
                    } catch (Exception ignored) {
                    }
                });
            } catch (Exception ignored) {
                // 无网或清单不可达时静默跳过
            }
        }).start();
    }
}
