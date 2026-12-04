package com.isvbytes.janet;

import android.content.Context;
import android.os.Environment;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;

public final class OfflineStore {
    private static final Object LOCK = new Object();

    public static File root(Context ctx) {
        File base = ctx.getExternalFilesDir(Environment.DIRECTORY_MOVIES);
        if (base == null) base = ctx.getFilesDir();
        File dir = new File(base, "polly-offline");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    public static String safeId(String id) {
        return id == null ? "unknown" : id.replaceAll("[^a-zA-Z0-9._-]", "_");
    }

    public static File itemDir(Context ctx, String id) {
        File dir = new File(root(ctx), safeId(id));
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    public static File partialFile(Context ctx, String id) {
        return new File(itemDir(ctx, id), "video.part");
    }

    public static File videoFile(Context ctx, String id) {
        return new File(itemDir(ctx, id), "video.mp4");
    }

    public static File subtitleFile(Context ctx, String id) {
        return new File(itemDir(ctx, id), "subtitles.json");
    }

    private static File indexFile(Context ctx) {
        return new File(root(ctx), "index.json");
    }

    public static synchronized JSONArray list(Context ctx) {
        try {
            File f = indexFile(ctx);
            if (!f.exists()) return new JSONArray();
            byte[] bytes = new byte[(int) f.length()];
            try (FileInputStream in = new FileInputStream(f)) {
                if (in.read(bytes) <= 0) return new JSONArray();
            }
            return new JSONArray(new String(bytes, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    public static synchronized JSONObject get(Context ctx, String id) {
        JSONArray arr = list(ctx);
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o != null && id.equals(o.optString("id"))) return o;
        }
        return null;
    }

    public static synchronized void upsert(Context ctx, JSONObject item) {
        try {
            JSONArray arr = list(ctx);
            String id = item.optString("id");
            boolean found = false;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null && id.equals(o.optString("id"))) {
                    merge(o, item);
                    found = true;
                    break;
                }
            }
            if (!found) arr.put(item);
            write(ctx, arr);
        } catch (Exception ignored) {
        }
    }

    public static synchronized void update(Context ctx, String id, JSONObject changes) {
        try {
            JSONArray arr = list(ctx);
            boolean found = false;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null && id.equals(o.optString("id"))) {
                    merge(o, changes);
                    found = true;
                    break;
                }
            }
            if (!found) {
                JSONObject o = new JSONObject();
                o.put("id", id);
                merge(o, changes);
                arr.put(o);
            }
            write(ctx, arr);
        } catch (Exception ignored) {
        }
    }

    public static synchronized void remove(Context ctx, String id) {
        try {
            JSONArray arr = list(ctx);
            JSONArray next = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null || !id.equals(o.optString("id"))) next.put(o);
            }
            write(ctx, next);
            deleteRecursively(itemDir(ctx, id));
        } catch (Exception ignored) {
        }
    }

    public static String readFile(File f) {
        try {
            if (!f.exists()) return null;
            byte[] bytes = new byte[(int) f.length()];
            try (FileInputStream in = new FileInputStream(f)) {
                in.read(bytes);
            }
            return new String(bytes, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    public static void writeFile(File f, String content) {
        try {
            File parent = f.getParentFile();
            if (parent != null && !parent.exists()) parent.mkdirs();
            try (FileOutputStream out = new FileOutputStream(f)) {
                out.write(content.getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) {
        }
    }

    private static void merge(JSONObject target, JSONObject source) throws Exception {
        Iterator<String> keys = source.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            target.put(k, source.opt(k));
        }
    }

    private static void write(Context ctx, JSONArray arr) throws Exception {
        File f = indexFile(ctx);
        try (FileOutputStream out = new FileOutputStream(f)) {
            out.write(arr.toString().getBytes(StandardCharsets.UTF_8));
        }
    }

    private static void deleteRecursively(File f) {
        if (f == null || !f.exists()) return;
        File[] children = f.listFiles();
        if (children != null) for (File c : children) deleteRecursively(c);
        f.delete();
    }

    private OfflineStore() {}
}
