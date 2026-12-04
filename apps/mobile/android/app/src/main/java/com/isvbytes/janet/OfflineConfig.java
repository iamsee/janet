package com.isvbytes.janet;

public final class OfflineConfig {
    public static final String BASE_URL = "https://janet.isvbytes.com";
    public static final String ACTION_PROGRESS = "com.isvbytes.janet.OFFLINE_PROGRESS";
    public static final String EXTRA_MEDIA_ID = "mediaId";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_SERIES = "series";
    public static final String EXTRA_SIZE = "sizeBytes";
    public static final String EXTRA_HAS_SUB = "hasSubtitle";
    /** 下载时带下来的补充元信息（时长/词汇统计/系列/集号），JSON 字符串 */
    public static final String EXTRA_META = "meta";
    public static final String EXTRA_ACTION = "action";
    public static final String ACTION_CANCEL = "cancel";
    public static final String PROGRESS_EVENT = "progress";

    private OfflineConfig() {}
}
