package com.isvbytes.janet;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 音量键桥：只在「单词模式」内劫持音量键。
 *
 * Web 侧（JanetPlayer）长按进入单词模式后调用 setWordMode({active:true})，
 * 原生随后把 VOLUME_UP/DOWN 吞掉并发 volumeKey 事件（上键=上一个词 / 下键=下一个词）；
 * 点屏幕退出单词模式时 Web 立即调 setWordMode({active:false})，音量键还给系统。
 * 之所以要原生侧记一个布尔值：dispatchKeyEvent 必须同步决定「吞还是放」，
 * 而 evaluateJavascript 是异步的，回调来不及参与这次事件分发。
 */
@CapacitorPlugin(name = "JanetKeys")
public class JanetKeysPlugin extends Plugin {

    private static volatile boolean wordMode = false;
    private static volatile JanetKeysPlugin instance;

    @Override
    public void load() {
        instance = this;
    }

    @Override
    protected void handleOnDestroy() {
        wordMode = false;
        instance = null;
    }

    public static boolean isWordMode() {
        return wordMode;
    }

    /** 由 MainActivity.dispatchKeyEvent 调用（UI 线程） */
    public static void emitVolumeKey(String direction) {
        JanetKeysPlugin p = instance;
        if (p == null) return;
        JSObject data = new JSObject();
        data.put("direction", direction);
        p.notifyListeners("volumeKey", data);
    }

    @PluginMethod
    public void setWordMode(PluginCall call) {
        Boolean active = call.getBoolean("active", Boolean.FALSE);
        wordMode = Boolean.TRUE.equals(active);
        call.resolve();
    }

    /** 诊断用：Web 可自查当前原生是否在劫持音量键 */
    @PluginMethod
    public void getWordMode(PluginCall call) {
        JSObject res = new JSObject();
        res.put("active", wordMode);
        call.resolve(res);
    }
}
