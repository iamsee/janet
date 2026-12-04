package com.isvbytes.janet;

import android.content.Context;
import android.content.Intent;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

// 供站点页面调用的自更新能力：checkUpdate / downloadAndInstall / getInstalled。
@CapacitorPlugin(name = "JanetUpdate")
public class JanetUpdatePlugin extends Plugin {

    @PluginMethod
    public void getInstalled(PluginCall call) {
        Context ctx = getContext();
        JSObject res = new JSObject();
        res.put("version", UpdateChecker.installedVersionName(ctx));
        res.put("versionCode", UpdateChecker.installedVersionCode(ctx));
        call.resolve(res);
    }

    @PluginMethod
    public void checkUpdate(PluginCall call) {
        new Thread(() -> {
            try {
                JSONObject manifest = UpdateChecker.fetchManifest(getContext());
                Context ctx = getContext();
                boolean newer = UpdateChecker.isNewer(manifest, ctx);
                JSObject res = new JSObject();
                res.put("updateAvailable", newer);
                res.put("currentVersion", UpdateChecker.installedVersionName(ctx));
                res.put("latestVersion", manifest.optString("latestVersion", ""));
                res.put("latestVersionCode", manifest.optLong("versionCode", 0L));
                res.put("downloadUrl", manifest.optString("downloadUrl", ""));
                res.put("releaseDate", manifest.optString("releaseDate", ""));
                JSONArray log = manifest.optJSONArray("changelog");
                res.put("changelog", log == null ? "[]" : log.toString());
                getActivity().runOnUiThread(() -> call.resolve(res));
            } catch (Exception e) {
                String msg = "检查更新失败: " + (e.getMessage() == null ? "网络不可达" : e.getMessage());
                getActivity().runOnUiThread(() -> call.reject(msg));
            }
        }).start();
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String url = call.getString("downloadUrl");
        if (url != null && !url.isEmpty()) {
            startUpdate(url);
            call.resolve();
            return;
        }
        // 未指定地址则从清单取最新下载地址
        new Thread(() -> {
            String resolved = "";
            try {
                resolved = UpdateChecker.fetchManifest(getContext()).optString("downloadUrl", "");
            } catch (Exception ignored) {
            }
            String finalUrl = resolved;
            getActivity().runOnUiThread(() -> {
                if (finalUrl.isEmpty()) {
                    call.reject("无法获取下载地址");
                    return;
                }
                startUpdate(finalUrl);
                call.resolve();
            });
        }).start();
    }

    private void startUpdate(String url) {
        Context ctx = getContext();
        Intent i = new Intent(ctx, UpdateService.class);
        i.putExtra(UpdateService.EXTRA_URL, url);
        try {
            ctx.startForegroundService(i);
        } catch (Exception ignored) {
        }
    }
}
