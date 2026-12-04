package com.isvbytes.janet;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 只清 WebView 的 HTTP 缓存；不碰 OfflineStore 里的已下载视频。 */
@CapacitorPlugin(name = "JanetCache")
public class JanetCachePlugin extends Plugin {
    @PluginMethod
    public void clear(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                if (getBridge() != null && getBridge().getWebView() != null) {
                    getBridge().getWebView().clearCache(true);
                    getBridge().getWebView().clearFormData();
                }
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "clear cache failed" : e.getMessage());
            }
        });
    }
}
