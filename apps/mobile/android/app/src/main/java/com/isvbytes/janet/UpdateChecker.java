package com.isvbytes.janet;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

// 共享的版本检查逻辑：MainActivity 启动自动弹窗与 JanetUpdate 插件共用。
public final class UpdateChecker {
    public static String manifestUrl(Context ctx) {
        return ctx.getPackageName().endsWith(".janet")
                ? "https://static.isvbytes.com/downloads/janet/releases.json"
                : "https://static.isvbytes.com/downloads/pollykann/releases.json";
    }

    private UpdateChecker() {}

    public static JSONObject fetchManifest(Context ctx) throws Exception {
        // 必须绕过缓存：清单带 max-age=300，走缓存会导致刚发的版本 5 分钟内检测不到
        String body = OfflineHttp.getFresh(manifestUrl(ctx));
        return new JSONObject(body);
    }

    public static long installedVersionCode(Context ctx) {
        try {
            return ctx.getPackageManager()
                    .getPackageInfo(ctx.getPackageName(), 0)
                    .getLongVersionCode();
        } catch (Exception e) {
            return 0L;
        }
    }

    public static String installedVersionName(Context ctx) {
        try {
            return ctx.getPackageManager()
                    .getPackageInfo(ctx.getPackageName(), 0)
                    .versionName;
        } catch (Exception e) {
            return "unknown";
        }
    }

    public static boolean isNewer(JSONObject manifest, Context ctx) {
        if (manifest == null) return false;
        long latest = manifest.optLong("versionCode", 0L);
        long installed = installedVersionCode(ctx);
        if (latest > 0 && installed > 0) return latest > installed;
        // 兜底：清单没写 versionCode（或取不到本机 code）时，按版本号逐段比较
        return compareVersionName(manifest.optString("latestVersion", ""), installedVersionName(ctx)) > 0;
    }

    /** "1.2.3" vs "1.2.2" → 1；缺失段按 0 处理 */
    private static int compareVersionName(String a, String b) {
        String[] pa = a.trim().split("\\.");
        String[] pb = b.trim().split("\\.");
        int n = Math.max(pa.length, pb.length);
        for (int i = 0; i < n; i++) {
            int va = i < pa.length ? parseIntSafe(pa[i]) : 0;
            int vb = i < pb.length ? parseIntSafe(pb[i]) : 0;
            if (va != vb) return va > vb ? 1 : -1;
        }
        return 0;
    }

    private static int parseIntSafe(String s) {
        try {
            return Integer.parseInt(s.replaceAll("[^0-9].*$", ""));
        } catch (Exception e) {
            return 0;
        }
    }

    /** 人类可读的更新说明：版本 + 日期 + 变更列表 */
    public static String buildSummary(Context ctx, JSONObject manifest) {
        StringBuilder sb = new StringBuilder();
        sb.append("最新版本 v").append(manifest.optString("latestVersion", "?"));
        String date = manifest.optString("releaseDate", "");
        if (!date.isEmpty()) sb.append("（").append(date).append("发布）");
        sb.append('\n').append("当前版本 v").append(installedVersionName(ctx));
        JSONArray log = manifest.optJSONArray("changelog");
        if (log != null && log.length() > 0) {
            sb.append("\n\n更新内容：");
            for (int i = 0; i < log.length() && i < 8; i++) {
                sb.append("\n· ").append(log.optString(i));
            }
        }
        return sb.toString();
    }
}
