-- Janet 数据库结构（27 张表）
-- 幂等：全部 CREATE TABLE IF NOT EXISTS / ALTER TABLE ADD COLUMN IF NOT EXISTS，
-- 部署即迁移，执行顺序即依赖顺序，请勿调整块间顺序。
-- 由 src/lib/db.ts 的 ensureSchema() 在首次查询前整段执行。

CREATE TABLE IF NOT EXISTS dict_words (
  word TEXT PRIMARY KEY,
  display_word TEXT NOT NULL,
  uk_phonetic TEXT,
  us_phonetic TEXT,
  exam_types TEXT[] NOT NULL DEFAULT '{}',
  explains JSONB NOT NULL DEFAULT '[]',
  phrases JSONB NOT NULL DEFAULT '[]',
  rem_method TEXT,
  source TEXT NOT NULL DEFAULT 'offline',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_dict_words_exam_types ON dict_words USING GIN (exam_types);

CREATE TABLE IF NOT EXISTS user_words (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  word TEXT NOT NULL,
  uk_phonetic TEXT,
  us_phonetic TEXT,
  explains JSONB NOT NULL DEFAULT '[]',
  exam_types TEXT[] NOT NULL DEFAULT '{}',
  media_id TEXT,
  media_title TEXT,
  cue_index INTEGER,
  cue_start_ms INTEGER,
  cue_text TEXT,
  cue_trans TEXT,
  note TEXT,
  mastery SMALLINT NOT NULL DEFAULT 0,
  review_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, word)
);
CREATE INDEX IF NOT EXISTS idx_user_words_user ON user_words (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS subtitle_marks (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  media_id TEXT NOT NULL,
  cue_index INTEGER NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  primary_text TEXT NOT NULL,
  secondary_text TEXT,
  is_marked BOOLEAN NOT NULL DEFAULT FALSE,
  note_text TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, media_id, cue_index)
);
CREATE INDEX IF NOT EXISTS idx_subtitle_marks_user_media ON subtitle_marks (user_id, media_id);

CREATE TABLE IF NOT EXISTS user_patterns (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  pattern TEXT NOT NULL,
  media_id TEXT,
  media_title TEXT,
  cue_index INTEGER,
  cue_start_ms INTEGER,
  cue_text TEXT,
  cue_trans TEXT,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, pattern)
);
CREATE INDEX IF NOT EXISTS idx_user_patterns_user ON user_patterns (user_id, created_at DESC);

-- 跟读首遍中文释义缓存（词 + 句子哈希），避免重复调用 LLM
CREATE TABLE IF NOT EXISTS word_gloss (
  word TEXT NOT NULL,
  sentence_hash TEXT NOT NULL,
  gloss TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (word, sentence_hash)
);

-- 同源词形（economy → economic/economically…），由 scripts/build-word-family.py 生成
CREATE TABLE IF NOT EXISTS word_family (
  base TEXT NOT NULL,
  variant TEXT NOT NULL,
  pos TEXT,
  uk TEXT,
  us TEXT,
  PRIMARY KEY (base, variant)
);
CREATE INDEX IF NOT EXISTS idx_word_family_variant ON word_family (variant);

-- 每个视频的字幕词汇统计（批处理写入）：列表/详情页的「核心词占比」，
-- 以及「看过的视频 → 核心词接触面」都靠它，core_bits 是 4957 位位图。
CREATE TABLE IF NOT EXISTS media_vocab (
  media_id TEXT PRIMARY KEY,
  tokens INTEGER NOT NULL DEFAULT 0,
  unique_words INTEGER NOT NULL DEFAULT 0,
  core3000 INTEGER NOT NULL DEFAULT 0,
  core5000 INTEGER NOT NULL DEFAULT 0,
  levels JSONB NOT NULL DEFAULT '{}'::jsonb,
  token_levels JSONB NOT NULL DEFAULT '{}'::jsonb,
  core_bits BYTEA,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE media_vocab ADD COLUMN IF NOT EXISTS token_levels JSONB NOT NULL DEFAULT '{}'::jsonb;
-- 2026-12-03 词汇口径 v2：内容词分布 + 非考纲拆分 + 版本/字幕指纹
ALTER TABLE media_vocab ADD COLUMN IF NOT EXISTS content_levels JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE media_vocab ADD COLUMN IF NOT EXISTS content_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_vocab ADD COLUMN IF NOT EXISTS off_lexical INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_vocab ADD COLUMN IF NOT EXISTS off_proper INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_vocab ADD COLUMN IF NOT EXISTS off_filler INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_vocab ADD COLUMN IF NOT EXISTS off_types INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_vocab ADD COLUMN IF NOT EXISTS stats_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_vocab ADD COLUMN IF NOT EXISTS source_key TEXT;

-- 手动「我认识」：修正只用生词本估覆盖率导致的系统性低估
-- （the/go 这类简单词用户不会收录，但仍属于已掌握）
CREATE TABLE IF NOT EXISTS user_known_words (
  user_id TEXT NOT NULL,
  word TEXT NOT NULL,
  lemma TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, word)
);
CREATE INDEX IF NOT EXISTS idx_user_known_words_user ON user_known_words (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_users (
  user_id TEXT PRIMARY KEY,
  email TEXT,
  name TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  quota_bytes BIGINT NOT NULL DEFAULT 2147483648,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS system_catalog (
  id TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS media_renditions (
  media_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  s3_key TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  progress INTEGER NOT NULL DEFAULT 0,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (media_id, kind)
);
-- Duty 打通：source='duty' 表示任务已由 App 直接提交到 Duty，
-- 宿主适配器只做结果回填，不再重复提交。
ALTER TABLE media_renditions ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'local';
ALTER TABLE media_renditions ADD COLUMN IF NOT EXISTS duty_item_id TEXT;
ALTER TABLE media_renditions ADD COLUMN IF NOT EXISTS duty_story TEXT;
ALTER TABLE media_renditions ADD COLUMN IF NOT EXISTS requester_id TEXT;
ALTER TABLE media_renditions ADD COLUMN IF NOT EXISTS out_key TEXT;
-- 多用户共享同一条转码任务：谁发起、什么时候发起、最后一次进度心跳
ALTER TABLE media_renditions ADD COLUMN IF NOT EXISTS requested_by TEXT;
ALTER TABLE media_renditions ADD COLUMN IF NOT EXISTS requested_at TIMESTAMPTZ;
ALTER TABLE media_renditions ADD COLUMN IF NOT EXISTS last_progress_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS subtitle_regen_jobs (
  id SERIAL PRIMARY KEY,
  media_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  progress INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  backup_key TEXT,
  new_key TEXT,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_subtitle_regen_media ON subtitle_regen_jobs (media_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_subtitle_regen_status ON subtitle_regen_jobs (status, id);
ALTER TABLE subtitle_regen_jobs ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'local';
ALTER TABLE subtitle_regen_jobs ADD COLUMN IF NOT EXISTS duty_item_id TEXT;
ALTER TABLE subtitle_regen_jobs ADD COLUMN IF NOT EXISTS duty_story TEXT;
ALTER TABLE subtitle_regen_jobs ADD COLUMN IF NOT EXISTS requester_id TEXT;

CREATE TABLE IF NOT EXISTS bili_upload_jobs (
  id BIGSERIAL PRIMARY KEY,
  media_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  progress INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  title TEXT,
  description TEXT,
  tags TEXT,
  tid INTEGER NOT NULL DEFAULT 208,
  copyright INTEGER NOT NULL DEFAULT 1,
  source TEXT,
  bvid TEXT,
  aid BIGINT,
  url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_bili_upload_media ON bili_upload_jobs (media_id, created_at DESC);

CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'private',
  kind TEXT NOT NULL,
  s3_key TEXT NOT NULL,
  title TEXT NOT NULL,
  series TEXT NOT NULL DEFAULT '',
  series_slug TEXT NOT NULL DEFAULT '',
  episode_number INTEGER,
  filename TEXT,
  ext TEXT,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  duration_sec INTEGER,
  subtitle_s3_key TEXT,
  subtitle_format TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ
);
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS payload JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS idx_media_assets_owner ON media_assets (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_assets_public ON media_assets (visibility) WHERE visibility = 'public';

CREATE TABLE IF NOT EXISTS pattern_index (
  id TEXT PRIMARY KEY,
  canonical TEXT NOT NULL,
  zh TEXT,
  tag TEXT,
  kind TEXT NOT NULL DEFAULT 'syntax',
  count INTEGER NOT NULL DEFAULT 0,
  videos INTEGER NOT NULL DEFAULT 0,
  examples JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pattern_index_count ON pattern_index (count DESC);

CREATE TABLE IF NOT EXISTS pattern_index_jobs (
  id BIGSERIAL PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'queued',
  progress INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS watch_progress (
  user_id TEXT NOT NULL,
  media_id TEXT NOT NULL,
  position_ms INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  playback_rate REAL NOT NULL DEFAULT 1.0,
  subtitle_offset_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, media_id)
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY,
  preferences JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS custom_subtitles (
  user_id TEXT NOT NULL,
  media_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  format TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, media_id)
);

CREATE TABLE IF NOT EXISTS resource_sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  source_type TEXT NOT NULL DEFAULT 'local_dir',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  include_types TEXT[] NOT NULL DEFAULT '{video,audio,pdf,document,text}',
  last_scanned_at TIMESTAMPTZ,
  item_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 学习统计：原始事件 → 会话 → 日聚合（口径见 design.md）
CREATE TABLE IF NOT EXISTS learn_events (
  id UUID PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  media_id TEXT,
  kind TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL,
  pos_ms INTEGER,
  dur_ms INTEGER,
  rate REAL,
  cue_index INTEGER,
  shadow BOOLEAN NOT NULL DEFAULT FALSE,
  state TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_learn_events_user_at ON learn_events (user_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_learn_events_session ON learn_events (session_id, at);

CREATE TABLE IF NOT EXISTS learn_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  media_id TEXT,
  title TEXT,
  kind TEXT NOT NULL DEFAULT 'video',
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ NOT NULL,
  listening_ms BIGINT NOT NULL DEFAULT 0,
  shadow_ms BIGINT NOT NULL DEFAULT 0,
  reading_ms BIGINT NOT NULL DEFAULT 0,
  hidden_ms BIGINT NOT NULL DEFAULT 0,
  content_ms BIGINT NOT NULL DEFAULT 0,
  watched_ms BIGINT NOT NULL DEFAULT 0,
  duration_ms BIGINT NOT NULL DEFAULT 0,
  effective_ms BIGINT NOT NULL DEFAULT 0,
  avg_rate REAL NOT NULL DEFAULT 1,
  max_pos_ms INTEGER NOT NULL DEFAULT 0,
  lookups INTEGER NOT NULL DEFAULT 0,
  words_saved INTEGER NOT NULL DEFAULT 0,
  repeats INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'web',
  app_version TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_learn_sessions_user ON learn_sessions (user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS learn_daily (
  user_id TEXT NOT NULL,
  day DATE NOT NULL,
  listening_ms BIGINT NOT NULL DEFAULT 0,
  shadow_ms BIGINT NOT NULL DEFAULT 0,
  reading_ms BIGINT NOT NULL DEFAULT 0,
  hidden_ms BIGINT NOT NULL DEFAULT 0,
  content_ms BIGINT NOT NULL DEFAULT 0,
  effective_ms BIGINT NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  media_count INTEGER NOT NULL DEFAULT 0,
  lookups BIGINT NOT NULL DEFAULT 0,
  words_saved BIGINT NOT NULL DEFAULT 0,
  first_at TIMESTAMPTZ,
  last_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX IF NOT EXISTS idx_learn_daily_day ON learn_daily (day);

-- 社区：需求板（投票 + 评论 + 状态）。轻量自建，不引外部论坛。
CREATE TABLE IF NOT EXISTS community_posts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  author_name TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'idea',
  status TEXT NOT NULL DEFAULT 'open',
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_community_posts_created ON community_posts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_community_posts_status ON community_posts (status, created_at DESC);

CREATE TABLE IF NOT EXISTS community_votes (
  post_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_community_votes_post ON community_votes (post_id);

CREATE TABLE IF NOT EXISTS community_comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  author_name TEXT,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_community_comments_post ON community_comments (post_id, created_at ASC);

INSERT INTO community_posts (id, user_id, author_name, title, body, category, status, pinned)
VALUES (
  'post-welcome-2026',
  COALESCE(current_setting('app.admin_user_id', true), 'system'),
  'Janet',
  '这里决定 Janet 接下来做什么',
  E'把你想要的功能、卡住你的问题、或者想讨论的学习方法发在这里，大家投票，票多的先做。\n\n发帖前先搜一下有没有重复的；投票不用写理由，评论才需要。',
  'discuss',
  'open',
  TRUE
)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS document_extracts (
  resource_id TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,
  file_mtime_ms BIGINT NOT NULL DEFAULT 0,
  file_size BIGINT NOT NULL DEFAULT 0,
  format TEXT NOT NULL,
  title TEXT NOT NULL,
  page_count INTEGER NOT NULL DEFAULT 1,
  is_scanned BOOLEAN NOT NULL DEFAULT FALSE,
  is_encrypted BOOLEAN NOT NULL DEFAULT FALSE,
  ocr_engine TEXT,
  full_text TEXT NOT NULL DEFAULT '',
  folded_text TEXT NOT NULL DEFAULT '',
  segments JSONB NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ready',
  error_msg TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
