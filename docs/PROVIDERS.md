# 模型服务配置（LLM / ASR）

Janet 不内置任何密钥。释义、字幕翻译、句型剖析、无字幕视频转写都依赖你自己填的 OpenAI 兼容服务。

本文的地址和额度在 **2026-12-04** 实测或查过官方文档。免费额度变化很快，接入前以官方控制台为准。所有探测都是不带密钥的 `POST`：返回 `401` / `400` / `415` 说明端点存在，`404` 或 DNS 失败说明地址写错了。

---

## 先看结论

| 方案 | 适合 | LLM | ASR | 成本 |
|---|---|---|---|---|
| **A 零成本起步** | 个人试用、每天 1–2 小时素材 | Groq `openai/gpt-oss-120b` | Groq `whisper-large-v3-turbo` | 0 元，有日限流 |
| **B 稳定自用** | 每天固定学习、需要真段时间戳 | 硅基流动 `Qwen/Qwen3.5-27B` | DeepInfra `openai/whisper-large-v3` | 转写约 $0.027/小时，查词按量几分钱 |
| **C 完全离线** | 不想把音视频发到公网 | 本地 Ollama | 本地 faster-whisper sidecar | 只花电费 |

只想先跑起来：抄 A 的 `.env`，5 分钟能点词、能翻译、能转写。国内网络访问 Groq / Google 可能被拦，直接看 B。

---

## 代码到底怎么调

### LLM

`apps/web/src/lib/ai.ts` 固定发这个请求：

```http
POST {LLM_BASE}/chat/completions
Authorization: Bearer {LLM_KEY}
Content-Type: application/json

{"model":"...","messages":[{"role":"system",...},{"role":"user",...}],"temperature":0.2,"stream":false}
```

- 只认 OpenAI 的 `choices[0].message.content`；非流式和 `data:` 流式都能解析。
- `LLM_MODEL` 必须显式写。默认值 `main-model` 是私有中转用的，公开服务上没有这个模型。
- 代码会让模型直接返回 JSON，再用 `JSON.parse` 解析。选模型时优先选指令跟随好的中小模型；推理模型如果把内容放进 `reasoning_content`、`content` 为空，就会被判为失败。
- 备用通道 `AI_FALLBACK_*` 不填就复用主通道（等于重试一次）。建议填另一家，主通道 429 时自动切换。

变量优先级（代码里写死的顺序）：

| 用途 | 优先 | 其次 |
|---|---|---|
| base | `OPENAI_BASE_URL` | `LLM_BASE` |
| key | `LLM_KEY` | `OPENAI_API_KEY` |
| model | `AI_MODEL` | `LLM_MODEL` |
| fallback | `AI_FALLBACK_BASE_URL` / `AI_FALLBACK_API_KEY` / `AI_FALLBACK_MODEL` | 回落到主通道 |

为了避免歧义，主通道统一只写 `LLM_*`，不要同时设 `AI_MODEL` 和 `LLM_MODEL`。

### ASR 的两条通道

**通道 1：OpenAI 兼容转写（`ASR_ENDPOINT`）**

`apps/web/src/lib/asr.ts` 把视频音轨抽成 16k 单声道 wav，用 ffmpeg `silencedetect` 找停顿，切成约 14 秒的窗口（最长 20 秒），每个窗口发一次：

```http
POST {ASR_ENDPOINT}
Authorization: Bearer {ASR_API_KEY}
Content-Type: multipart/form-data

model={ASR_MODEL}
response_format=json
file=@chunk.wav
```

- `ASR_ENDPOINT` 要写**完整地址**，包含 `/audio/transcriptions`。
- 只读返回里的 `text`。时间轴来自切片窗口，不依赖服务商返回 segment。所以 SenseVoice 这种「只有文本」的模型也能用，代价是句子边界只能按标点和字数比例估算。
- `ASR_MODEL` 必须和服务商文档里的 ID 完全一致。

**通道 2：faster-whisper sidecar（`ASR_SIDECAR_URL`）**

有 sidecar 时优先走这条，因为它返回词级时间戳，能按句末标点还原更准的字幕：

```http
POST {ASR_SIDECAR_URL}/transcribe
Content-Type: multipart/form-data

file=@audio.wav
word_timestamps=1
language=en        # 可选；不传则自动识别
```

期望返回：

```json
{
  "text": "full transcript",
  "language": "en",
  "segments": [{"start": 0.0, "end": 2.4, "text": "..."}],
  "words": [{"start": 0.0, "end": 0.3, "word": "Hello"}]
}
```

`words` 和 `segments` 至少有其一；有 `words` 时按句末标点重新组句。

**词级时间戳只有 `ASR_SIDECAR_URL` 能给。** 只配云端 OpenAI 兼容接口时，视频字幕仍可用，但句子边界只能按标点和字数比例估算。

---

## 端点实测

探测时间 2026-12-04，命令：

```bash
curl -sS -o /dev/null -w '%{http_code}\n' -X POST '<endpoint>' \
  -H 'Content-Type: application/json' -d '{}'
```

| 服务 | 端点 | 实测 | 结论 |
|---|---|---|---|
| Groq LLM | `https://api.groq.com/openai/v1/chat/completions` | `401` | 可用 |
| Groq ASR | `https://api.groq.com/openai/v1/audio/transcriptions` | `401` | 可用 |
| Gemini OpenAI 兼容 | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` | `400`（缺 model） | 可用 |
| OpenRouter | `https://openrouter.ai/api/v1/chat/completions` | `401` | 可用 |
| Cerebras | `https://api.cerebras.ai/v1/chat/completions` | `401` | 可用，但无永久免费层 |
| 硅基流动 | `https://api.siliconflow.cn/v1/chat/completions` | `401` | 可用 |
| 硅基流动 ASR | `https://api.siliconflow.cn/v1/audio/transcriptions` | `401` | 可用 |
| Mistral | `https://api.mistral.ai/v1/chat/completions` | `401` | 可用 |
| Mistral ASR | `https://api.mistral.ai/v1/audio/transcriptions` | `401` | 可用 |
| Cloudflare Workers AI | `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1/chat/completions` | `401` | 可用（仅 LLM） |
| OpenAI ASR | `https://api.openai.com/v1/audio/transcriptions` | `401` | 可用 |
| DeepInfra ASR | `https://api.deepinfra.com/v1/openai/audio/transcriptions` | `401` | 可用 |
| Together ASR | `https://api.together.xyz/v1/audio/transcriptions` | `415`（要求 multipart） | 可用 |
| GitHub Models | — | — | **2026-07-30 已整体下线**，不要接 |

补充：

- 部分地区直连 Groq 会返回 `403 Forbidden`，换网络后同一地址是 `401`。这是地区限制，不是地址错误。
- Cloudflare 的 Whisper 走 `/ai/run/@cf/openai/whisper-large-v3-turbo`，请求体是 base64 JSON，不是 multipart `/audio/transcriptions`，本项目不能直接用。
- 许多文档站对无浏览器 UA 的请求返回 `403`。验证文档地址时用浏览器打开，别拿 `curl` 的 403 当死链。

---

## LLM 候选

| 服务 | Base URL | 可用 model id 示例 | 免费额度 / 限流 | 信用卡 | 官方文档 |
|---|---|---|---|---|---|
| Groq | `https://api.groq.com/openai/v1` | `openai/gpt-oss-120b`、`openai/gpt-oss-20b`、`qwen/qwen3.8-27b` | 有免费层，无需卡。2026-12-04：30 RPM / 1,000 RPD / 8K TPM / 200K TPD；官方公告 2026-12-14 起降为 10 RPM / 100 RPD | 否 | [OpenAI 兼容](https://console.groq.com/docs/openai) · [限流](https://console.groq.com/docs/rate-limits) |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-3.5-flash-lite`（免费层）、`gemini-4-hydrogen` | 有免费层，无需卡；RPM/RPD 按项目在 AI Studio 显示，官方不逐模型公开。免费层输入会用于改进产品。`gemini-2.5-flash` 已废弃，请求会转到 3.5 Flash-Lite | 否 | [OpenAI 兼容](https://ai.google.dev/gemini-api/docs/openai) · [价格](https://ai.google.dev/gemini-api/docs/pricing) |
| OpenRouter | `https://openrouter.ai/api/v1` | `openrouter/free`（自动路由）、`google/gemma-4-31b-it:free`、`nvidia/nemotron-3.5-lightning:free` | `:free` 模型 20 RPM / 50 RPD；累计买过 $10 额度后 1,000 RPD。免费模型可能被上游用于训练 | 否（50/天档） | [API](https://openrouter.ai/docs/api-reference/overview) · [免费模型](https://openrouter.ai/collections/free-models) |
| Cerebras | `https://api.cerebras.ai/v1` | `gpt-oss-120b`、`qwen-3.8-27b` | **没有永久免费层**。新账号 $5 试用额度，30 天过期；需先绑卡。gpt-oss-120b 试用限 5 RPM / 1M TPD | 是 | [Chat API](https://inference-docs.cerebras.ai/api-reference/chat-completions) · [限流](https://inference-docs.cerebras.ai/support/rate-limits) |
| 硅基流动 | `https://api.siliconflow.cn/v1`（国内）<br>`https://api.siliconflow.com/v1`（国际） | 免费：`Qwen/Qwen3-8B`、`Qwen/Qwen3.5-4B`、`THUDM/GLM-4-9B-0414`；付费：`Qwen/Qwen3.5-27B` | 部分模型长期免费；免费模型限额固定（控制台模型广场显示，常见约 1,000 RPM / 50K TPM）。国内站需手机号 + 实名，免费模型才能全部使用 | 否 | [Chat API](https://docs.siliconflow.com/en/api-reference/chat-completions/chat-completions) · [价格](https://www.siliconflow.cn/pricing) |
| Mistral | `https://api.mistral.ai/v1` | `mistral-small-latest`、`mistral-medium-latest` | Free mode 默认开启、无需卡，含每月额度；具体 RPS/TPM 只在控制台 Limits 显示。免费模式数据可能用于训练 | 否 | [API](https://docs.mistral.ai/api/) · [限流说明](https://docs.mistral.ai/admin/billing-usage/usage-limits/) |
| Cloudflare Workers AI | `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1` | `@cf/meta/llama-3.1-8b-instruct`、`@cf/openai/gpt-oss-20b` | 每天 10,000 Neurons，免费账户也有；超出后当天 429，次日 00:00 UTC 重置 | 否 | [OpenAI 兼容](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/) · [价格](https://developers.cloudflare.com/workers-ai/platform/pricing/) |
| GitHub Models | — | — | 2026-07-30 起 playground、模型目录、推理 API 全部下线 | — | [下线公告](https://docs.github.com/en/github-models/use-github-models/prototyping-with-ai-models) |

选型提示：

- 每天几十次查词 + 几段字幕翻译：Groq 免费层够；超了换 Gemini 或 OpenRouter。
- 要国内直连、不想挂代理：硅基流动最省事，免费小模型写 JSON 还行，复杂句型分析换 `Qwen/Qwen3.5-27B`。
- Cloudflare 适合已经有账号的人做备用，模型 ID 以 `@cf/` 开头，和常规 OpenAI 模型名不一样。

## ASR 候选

| 服务 | Base URL | 可用 model id | 免费额度 / 限流 | 信用卡 | segment 时间戳 | 官方文档 |
|---|---|---|---|---|---|---|
| Groq Whisper | `https://api.groq.com/openai/v1` | `whisper-large-v3-turbo`、`whisper-large-v3` | 免费层：20 RPM / 2,000 RPD，2 小时音频/小时、8 小时/天（2026-12-14 起改为 10 RPM / 100 RPD，30 分钟/小时、2 小时/天）。单文件免费层 25 MB | 否 | 是（`response_format=verbose_json` + `timestamp_granularities[]=segment/word`） | [Speech to text](https://console.groq.com/docs/speech-to-text) · [限流](https://console.groq.com/docs/rate-limits) |
| 硅基流动 | `https://api.siliconflow.cn/v1` | `FunAudioLLM/SenseVoiceSmall`、`TeleAI/TeleSpeechASR`、`XingChenAGI/XingChenASR-V3.2` | 这几个模型标价免费；需实名。单文件 ≤ 50 MB、≤ 1 小时 | 否 | 否，只返回 `text`。本项目用静音切窗补时间轴 | [Audio transcriptions](https://docs.siliconflow.com/en/api-reference/audio/create-audio-transcriptions) |
| Mistral Voxtral | `https://api.mistral.ai/v1` | `voxtral-mini-transcribe-3`（别名 `voxtral-mini-transcribe-latest`）、`voxtral-small-transcribe-3` | Free mode 含每月额度，无需卡；具体限流在控制台。付费 $0.0035/分钟起 | 否 | 是，但只有 segment；请求 `timestamp_granularities=segment`，word 会 400 | [文件转写](https://docs.mistral.ai/studio/audio/speech-to-text/transcribe-files) |
| OpenAI | `https://api.openai.com/v1` | `whisper-1`（有时间戳，2027-02-26 下线）、`gpt-transcribe`（当前推荐，无 `timestamp_granularities`） | 无免费层；`whisper-1` $0.006/分钟，`gpt-transcribe` $0.0045/分钟 | 是 | `whisper-1` 是；`gpt-transcribe` 不支持 word/segment 参数 | [Speech to text](https://developers.openai.com/api/docs/guides/speech-to-text) |
| DeepInfra | `https://api.deepinfra.com/v1/openai` | `openai/whisper-large-v3`、`openai/whisper-large-v3-turbo` | 无免费层，按量：large-v3 $0.00045/分钟（约 $0.027/小时），turbo $0.0002/分钟 | 是 | 本项目只取 `text`；要词级时间戳请接 sidecar | [OpenAI API](https://deepinfra.com/docs/openai_api) · [模型页](https://deepinfra.com/openai/whisper-large-v3/api) |
| Together | `https://api.together.xyz/v1` | `openai/whisper-large-v3` | 无免费试用；首次至少充值 $15。$0.0015/分钟 | 是 | 支持 `timestamp_granularities`（word/segment） | [转写 API](https://docs.together.ai/reference/audio-transcriptions) · [概览](https://docs.together.ai/docs/inference/transcription/overview) |

时间戳不是硬需求：`ASR_ENDPOINT` 通道固定请求 `response_format=json`，只读 `text`，服务商返回的 segment 也不会被使用。想要更准的句子边界，只能接 `ASR_SIDECAR_URL`。

---

## 方案 A：零成本起步

一个 Groq Key 同时解决 LLM 和 ASR，Gemini 做 LLM 兜底。

```dotenv
# ---- LLM：Groq ----
LLM_BASE=https://api.groq.com/openai/v1
LLM_KEY=gsk_你的key
LLM_MODEL=openai/gpt-oss-120b

# ---- LLM 兜底：Gemini（可选，但建议填）----
AI_FALLBACK_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
AI_FALLBACK_API_KEY=AIza_你的key
AI_FALLBACK_MODEL=gemini-3.5-flash-lite

# ---- ASR：Groq Whisper ----
ASR_ENDPOINT=https://api.groq.com/openai/v1/audio/transcriptions
ASR_API_KEY=gsk_同一个key
ASR_MODEL=whisper-large-v3-turbo
```

解锁：点词 AI 释义、词根词缀、7–9 次语境例句、文档句型剖析、英文字幕自动补中文、无字幕视频转写。

注意：

- Groq 免费层按组织算，多个 Key 不叠加额度。
- Whisper 免费层单文件 25 MB；本项目按约 14 秒切片，不会触发上限。
- 每天 2 小时音频对个人够用；批量补字幕会撞日限。
- 国内访问不了 Groq / Google 时，把 LLM 换 OpenRouter，ASR 换硅基流动（见方案 B 的 ASR 替代）。

## 方案 B：稳定自用

国内直连的 LLM + 便宜的海外 Whisper。两边都是按量付费，不会因为免费额度用完突然停。

```dotenv
# ---- LLM：硅基流动 ----
LLM_BASE=https://api.siliconflow.cn/v1
LLM_KEY=sk_你的key
LLM_MODEL=Qwen/Qwen3.5-27B

# ---- ASR：DeepInfra Whisper ----
ASR_ENDPOINT=https://api.deepinfra.com/v1/openai/audio/transcriptions
ASR_API_KEY=你的DeepInfraKey
ASR_MODEL=openai/whisper-large-v3
```

解锁：与 A 相同，但限流更宽、模型更稳。成本参考：

| 项目 | 量级 | 费用 |
|---|---|---|
| 1 小时视频转写 | DeepInfra large-v3 | 约 $0.027 |
| 一集 45 分钟剧 | 同上 | 约 $0.02 |
| 每天 100 次查词 / 翻译 | 硅基流动 27B | 几分钱到几毛钱 |

如果不想让音频出国：把 ASR 换成硅基流动的 `FunAudioLLM/SenseVoiceSmall`（免费、只返回文本），时间轴由本项目静音切窗生成，句子边界会比 Whisper 粗一点。

```dotenv
ASR_ENDPOINT=https://api.siliconflow.cn/v1/audio/transcriptions
ASR_API_KEY=sk_同一个key
ASR_MODEL=FunAudioLLM/SenseVoiceSmall
```

## 方案 C：完全离线

LLM 用 Ollama，ASR 用 faster-whisper。素材、字幕、查词记录都不出本机。

### 1. Ollama

```bash
ollama pull qwen2.5:7b-instruct
ollama serve          # 默认监听 127.0.0.1:11434
```

Ollama 自带 OpenAI 兼容层，base 是 `http://127.0.0.1:11434/v1`。容器里的 web 要访问宿主机，加一个 override：

```yaml
# deploy/docker-compose.override.yml
services:
  web:
    extra_hosts:
      - 'host.docker.internal:host-gateway'
```

### 2. faster-whisper sidecar

新建一个最小服务（依赖 `fastapi uvicorn faster-whisper python-multipart`），实现本项目要的 `/transcribe`：

```python
# app.py
import os, tempfile
from fastapi import FastAPI, File, Form, UploadFile
from faster_whisper import WhisperModel

app = FastAPI()
model = WhisperModel(os.getenv("WHISPER_MODEL", "large-v3"),
                     device=os.getenv("WHISPER_DEVICE", "cuda"),
                     compute_type=os.getenv("WHISPER_COMPUTE", "float16"))

@app.post("/transcribe")
async def transcribe(file: UploadFile = File(...),
                     word_timestamps: str = Form("1"),
                     language: str | None = Form(None)):
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        f.write(await file.read())
        path = f.name
    segments, info = model.transcribe(
        path, language=language or None,
        word_timestamps=word_timestamps == "1", vad_filter=True)
    segs, words = [], []
    for s in segments:
        segs.append({"start": s.start, "end": s.end, "text": s.text})
        for w in (s.words or []):
            words.append({"start": w.start, "end": w.end, "word": w.word})
    os.unlink(path)
    return {"text": "".join(s["text"] for s in segs).strip(),
            "language": info.language, "segments": segs, "words": words}
```

```bash
pip install fastapi uvicorn faster-whisper python-multipart
uvicorn app:app --host 0.0.0.0 --port 8000
```

CPU 机器把 `WHISPER_DEVICE=cpu`、`WHISPER_COMPUTE=int8`，`large-v3` 会很慢；改成 `medium` 或 `small`。

### 3. `.env`

```dotenv
# 本地 Ollama（容器内；本机直接跑 npm dev 时用 127.0.0.1）
LLM_BASE=http://host.docker.internal:11434/v1
LLM_KEY=ollama
LLM_MODEL=qwen2.5:7b-instruct

# 本地 faster-whisper sidecar（注意：只写到端口，不要带 /transcribe）
ASR_SIDECAR_URL=http://host.docker.internal:8000
```

解锁：与 A/B 相同，且没有日限流。代价是首次下载模型、转写速度取决于显卡。

说明：

- 只配 `ASR_SIDECAR_URL` 就够视频字幕用；`ASR_ENDPOINT` 可以不填。
- 如果改用现成的 `speaches` / `faster-whisper-server`，它们提供的是 `/v1/audio/transcriptions`，把它填到 `ASR_ENDPOINT`，`ASR_MODEL` 填服务里加载的模型名。这样能用，但拿不到词级时间戳。

---

## 不配会怎样

| 缺什么 | 受影响入口 | 实际表现 | 建议提示文案 |
|---|---|---|---|
| `LLM_BASE` / `LLM_KEY` / `LLM_MODEL` | 播放页点词卡的「CCC 词根同化」「7–9 次语境」 | 请求失败被组件吞掉，面板为空；词典本身和音标仍可用 | 「未配置 AI，词根与语境例句不可用。配置方法见 docs/PROVIDERS.md」 |
| 同上 | 文档精读「句型剖析」 | 服务端返回 500，前端 toast 显示 `LLM Gateway Error (...)` 或「语法剖析失败」 | 「句型剖析需要 LLM，请先在 .env 配置 LLM_BASE」 |
| 同上 | 只有英文字幕的视频 | `translateSubtitleLines` 捕获异常并返回空串，双语变单语，不崩 | 「未配置 LLM，暂不生成中文对照」 |
| 同上 | `/patterns` | 预置句式库和已有索引照常浏览；重建索引依赖后台索引服务，失败不影响已入库数据 | 「句式库可浏览；重建索引服务未运行」 |
| `ASR_ENDPOINT` 且 `ASR_SIDECAR_URL` 都为空 | 无字幕视频、导入时勾选 ASR | 没有字幕轨，播放器只显示画面；任务报 `fetch failed` 或 `ASR HTTP ...` | 「未配置语音识别，先放同名 .srt/.vtt，或配置 ASR_ENDPOINT」 |
| `XINFERENCE_URL` / `EDGE_TTS_URL` 为空 | 播放页朗读、跟读 | 朗读按钮不可用或请求失败，不影响播放 | 「未配置 TTS，朗读不可用」 |

容错设计：

- LLM 失败不会阻塞播放和词典，最坏是某个卡片空着。
- ASR 失败不会破坏已入库的媒体；只是没有新字幕。
- 字幕翻译失败时保留英文字幕，不会出现「中英同一行」。
- 建议在 `/settings` 增加一个「AI 状态」区块，用一次最小请求探测 LLM/ASR，失败时给出上面的话术，而不是把原始 500 错误抛到界面。

## 常见错误

| 现象 | 原因 | 处理 |
|---|---|---|
| `LLM Gateway Error (401)` | Key 错、Key 与 base 不匹配 | 确认 base 和 key 来自同一家 |
| `LLM Gateway Error (404)` | base 多写/少写 `/v1`，或模型 ID 不存在 | base 写到 `/v1` 为止，代码自己拼 `/chat/completions` |
| `LLM returned empty content` | 模型把答案放进了 reasoning 字段，或只返回了 markdown | 换指令跟随更好的模型；不要用纯推理模型做 JSON 任务 |
| `ASR HTTP 400` | `ASR_MODEL` 不是该服务商的 ID | 例如 Groq 用 `whisper-large-v3-turbo`，硅基流动用 `FunAudioLLM/SenseVoiceSmall` |
| `ASR HTTP 413` | 单文件超过服务商上限 | 本项目已切片；若手动调用，Groq 免费层 25 MB |
| 字幕能出但句子被切断 | 用的是 `ASR_ENDPOINT` 文本通道 | 接 `ASR_SIDECAR_URL` 拿词级时间戳 |
| 429 | 免费额度用完 | 配 `AI_FALLBACK_*`，或换方案 B |

## 变量速查

| 变量 | 必填 | 作用 | 代码位置 |
|---|---|---|---|
| `LLM_BASE` | 用 AI 时 | OpenAI 兼容 base，写到 `/v1` | `lib/ai.ts` |
| `LLM_KEY` | 用 AI 时 | Bearer Key | `lib/ai.ts` |
| `LLM_MODEL` | 用 AI 时 | 模型 ID | `lib/ai.ts` |
| `AI_FALLBACK_BASE_URL` | 否 | 兜底 base | `lib/ai.ts` |
| `AI_FALLBACK_API_KEY` | 否 | 兜底 Key | `lib/ai.ts` |
| `AI_FALLBACK_MODEL` | 否 | 兜底模型 | `lib/ai.ts` |
| `ASR_ENDPOINT` | 用云端 ASR 时 | 完整转写地址 | `lib/asr.ts` |
| `ASR_API_KEY` | 用云端 ASR 时 | Bearer Key | `lib/asr.ts` |
| `ASR_MODEL` | 用云端 ASR 时 | 默认 `SenseVoiceSmall`，其他服务商必须显式填 | `lib/asr.ts` |
| `ASR_SIDECAR_URL` | 用本地 Whisper 时 | sidecar 根地址，代码拼 `/transcribe` | `lib/asr.ts` |

所有地址都只写 base，不要带 `/chat/completions`、`/audio/transcriptions`（`ASR_ENDPOINT` 例外，它就是要完整地址）。
