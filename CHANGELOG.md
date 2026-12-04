# Changelog

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added
- `AUTH_MODE=local` 单用户模式
- `LIBRARY_ROOT` / `EXTRA_ROOTS` 替代写死的 NAS 路径
- Docker Compose（PostgreSQL + Web）
- 文档：SELF-HOST / IMPORT / APK / ARCHITECTURE / SYNC / PROVIDERS
- 泄漏扫描 `scripts/scan-leaks.mjs` 与 CI

### Changed
- 私有默认值全部改为环境变量或开源默认值

## [0.1.0] - 2026-12-04

首个开源骨架：可构建、可启动、可扫描本地媒体库并播放。
