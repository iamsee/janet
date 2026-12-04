# Android App

## 形态

Capacitor 8 **远程壳**：WebView 加载你的站点，原生插件补 WebView 做不到的事。

```
apps/mobile
├─ capacitor.config.ts     server.url 由 JANET_SERVER_URL 注入
├─ android/
│  └─ app/src/main/java/.../ 
│     ├─ MainActivity.java
│     ├─ JanetOfflinePlugin.java     离线下载（分片、断点、进度）
│     ├─ OfflineDownloadService.java 前台服务保活
│     ├─ JanetUpdatePlugin.java      版本检查与安装
│     ├─ JanetCachePlugin.java       WebView 缓存治理
│     └─ JanetKeysPlugin.java        返回键三级分发
└─ www/                    离线兜底页
```

## 构建调试包

```bash
cd apps/mobile
npm ci

# 指向你的站点；Android 模拟器访问宿主机用 10.0.2.2
JANET_SERVER_URL=http://10.0.2.2:3000 \
JANET_ALLOW_NAVIGATION=10.0.2.2 \
npx cap sync android

cd android
./gradlew assembleDebug
# 产物：android/app/build/outputs/apk/debug/app-debug.apk
```

## 构建发布包

1. 生成签名（只需一次）

```bash
keytool -genkeypair -v -keystore janet-release.jks \
  -alias janet -keyalg RSA -keysize 2048 -validity 10000
```

2. 在 `android/keystore.properties` 填（该文件已被 `.gitignore` 排除）

```
storeFile=../../janet-release.jks
storePassword=...
keyAlias=janet
keyPassword=...
```

3. 构建

```bash
cd android && ./gradlew assembleRelease
```

未提供 `keystore.properties` 时，Gradle 自动退回 debug 签名，方便 fork 后直接跑。

## 关键约束

| 项 | 说明 |
|---|---|
| `applicationId` | `com.isvbytes.janet`。改包名要同时改 `namespace`，否则覆盖安装会变成两个 App |
| `versionCode` | 单调递增，当前方案 `1003023` = `1.3.23` |
| `server.url` | 必须 HTTPS（`androidScheme: 'https'`），否则 WebView 拒绝加载混合内容 |
| 允许导航 | `Janet` 域名 + 登录域名；OIDC 回调必须放行，否则登录后白屏 |
| 更新 | 读站点上的 `releases.json`，校验 sha256 后调用系统安装器 |

## 站点挂了怎么办

`errorPath` 指向本地离线页：列出已下载视频，可直接播放 + 读本地字幕。
所以「站点不可达」不等于「App 不可用」。

## 发布清单

```bash
node scripts/publish-apk.mjs --apk android/app/build/outputs/apk/release/app-release.apk
```

脚本会拒绝重复 `versionCode`、拒绝覆盖同名文件，并原子写 `releases.json`
（`latestVersion` / `versionCode` / `downloadUrl` / `sha256` / `sizeBytes`）。
