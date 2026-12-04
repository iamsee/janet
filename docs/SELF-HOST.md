# 自托管部署

## 组件

```
浏览器 / App
    │
    ▼
  web (Next.js :3000)
    ├─ PostgreSQL :5432   元数据、学习记录
    ├─ MinIO    :9000     上传的媒体、字幕、转码产物
    └─ library/           你自己的视频与字幕（只读挂载即可）
```

`library/` 里的文件不走对象存储，直接由 Node 读盘流式输出（支持 Range）。
MinIO 只承载「上传 / 转码 / 外挂字幕」等写入型内容。

## 环境变量

### 必填

| 变量 | 示例 | 说明 |
|---|---|---|
| `DATABASE_URL` | `postgres://janet:janet@db:5432/janet` | PostgreSQL 连接串 |
| `LIBRARY_ROOT` | `/library` | 容器内媒体库根路径 |
| `S3_ENDPOINT` | `http://minio:9000` | 服务端访问 MinIO 的地址 |
| `S3_PUBLIC_ENDPOINT` | `http://localhost:9000` | **浏览器**能访问到的地址，签名用 |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | — | MinIO 凭据 |
| `S3_BUCKET` | `janet-media` | 桶名，需已创建 |

### 认证

| 变量 | 默认 | 说明 |
|---|---|---|
| `AUTH_MODE` | `local` | `local`：单用户，无登录；`logto`：OIDC |
| `LOCAL_USER_ID` | `local` | `local` 模式的用户 id，写进 `ADMIN_USER_ID` 即拥有管理权限 |
| `ADMIN_USER_ID` | — | 管理员用户 id，逗号分隔 |

`logto` 模式还需要：`LOGTO_ENDPOINT`、`LOGTO_APP_ID`、`LOGTO_APP_SECRET`、`LOGTO_BASE_URL`、`LOGTO_COOKIE_SECRET`。
Logto 侧的回调地址填 `${LOGTO_BASE_URL}/api/auth/callback`。

### 可选能力

| 变量 | 不配时的行为 |
|---|---|
| `LLM_BASE` / `LLM_KEY` / `LLM_MODEL` | 释义、翻译、句式说明不可用 |
| `ASR_ENDPOINT` / `ASR_API_KEY` | 不能自动生成字幕，只能读自带字幕 |
| `XINFERENCE_URL` / `EDGE_TTS_URL` | 朗读与跟读不可用 |
| `DUTY_API` | 转码与抓取走进程内任务 |

其余变量见 `apps/web/.env.example`。

## 反向代理

Nginx 要点：

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_buffering off;          # 视频流不要缓冲
  proxy_read_timeout 3600s;
  client_max_body_size 4g;      # 上传大文件
}
```

`S3_PUBLIC_ENDPOINT` 必须改成浏览器可达的地址（例如 `https://minio.example.com`），否则播放 480p 产物会 403。

## 数据与备份

| 数据 | 位置 |
|---|---|
| 数据库 | Docker volume `janet-pg` |
| 对象存储 | Docker volume `janet-minio` |
| 媒体库 | 宿主机 `./library`（你自己管） |

```bash
docker compose -f deploy/docker-compose.yml exec db \
  pg_dump -U janet janet | gzip > backup-$(date +%F).sql.gz
```

## 升级

```bash
git pull
docker compose -f deploy/docker-compose.yml up -d --build
```

数据库表在首次请求时按 `CREATE TABLE IF NOT EXISTS` 幂等创建，无需手工迁移。
