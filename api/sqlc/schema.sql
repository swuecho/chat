CREATE TABLE IF NOT EXISTS jwt_secrets (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    secret TEXT NOT NULL,
    audience TEXT NOT NULL,
    lifetime smallint NOT NULL default 24
);

ALTER TABLE jwt_secrets ADD COLUMN IF NOT EXISTS lifetime smallint NOT NULL default 24;

UPDATE jwt_secrets SET lifetime = 240;

CREATE TABLE IF NOT EXISTS chat_model (
  id SERIAL PRIMARY KEY,  
  -- model name 'claude-v1', 'gpt-3.5-turbo'
  name TEXT UNIQUE  DEFAULT '' NOT NULL,   
  -- model label 'Claude', 'GPT-3.5 Turbo'
  label TEXT  DEFAULT '' NOT NULL,   
  is_default BOOLEAN DEFAULT false NOT NULL,
  url TEXT  DEFAULT '' NOT NULL,  
  api_auth_header TEXT DEFAULT '' NOT NULL,   
  -- env var that contains the api key
  -- for example: OPENAI_API_KEY, which means the api key is stored in an env var called OPENAI_API_KEY
  api_auth_key TEXT DEFAULT '' NOT NULL,
  user_id INTEGER NOT NULL default 1,
  enable_per_mode_ratelimit BOOLEAN DEFAULT false NOT NULL,
  max_token INTEGER,
  default_token INTEGER,
  order_number INTEGER NOT NULL default 1,
  http_time_out INTEGER NOT NULL default 120
);

ALTER TABLE chat_model ADD COLUMN IF NOT EXISTS user_id INTEGER NOT NULL default 1;
ALTER TABLE chat_model ADD COLUMN IF NOT EXISTS enable_per_mode_ratelimit BOOLEAN DEFAULT false NOT NULL;
ALTER TABLE chat_model ADD COLUMN IF NOT EXISTS max_token INTEGER;
ALTER TABLE chat_model ADD COLUMN IF NOT EXISTS default_token INTEGER;
ALTER TABLE chat_model ALTER COLUMN max_token DROP DEFAULT;
ALTER TABLE chat_model ALTER COLUMN max_token DROP NOT NULL;
ALTER TABLE chat_model ALTER COLUMN default_token DROP DEFAULT;
ALTER TABLE chat_model ALTER COLUMN default_token DROP NOT NULL;
ALTER TABLE chat_model ADD COLUMN IF NOT EXISTS order_number INTEGER NOT NULL default 1;
ALTER TABLE chat_model ADD COLUMN IF NOT EXISTS http_time_out INTEGER NOT NULL default 120;
ALTER TABLE chat_model ADD COLUMN IF NOT EXISTS is_enable BOOLEAN DEFAULT true NOT NULL;
ALTER TABLE chat_model ADD COLUMN IF NOT EXISTS api_type VARCHAR(50) NOT NULL DEFAULT 'openai';
ALTER TABLE chat_model ADD COLUMN IF NOT EXISTS is_title_model BOOLEAN DEFAULT false NOT NULL;
ALTER TABLE chat_model ADD COLUMN IF NOT EXISTS is_suggestion_model BOOLEAN DEFAULT false NOT NULL;



INSERT INTO chat_model(name, label, is_default, url, api_auth_header, api_auth_key, max_token, default_token, order_number)
VALUES  ('gpt-3.5-turbo', 'gpt-3.5-turbo(chatgpt)', true, 'https://api.openai.com/v1/chat/completions', 'Authorization', 'OPENAI_API_KEY', 4096, 4096, 0),
        ('gemini-2.0-flash', 'gemini-2.0-flash', false, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash', 'Authorization', 'GEMINI_API_KEY', 4096, 4096, 0),
        ('gpt-3.5-turbo-16k', 'gpt-3.5-16k', false, 'https://api.openai.com/v1/chat/completions', 'Authorization', 'OPENAI_API_KEY', 16384, 8192, 2),
        ('claude-3-7-sonnet-20250219', 'claude-3-7-sonnet-20250219', false, 'https://api.anthropic.com/v1/messages', 'x-api-key', 'CLAUDE_API_KEY', 4096, 4096, 4),
        ('gpt-4', 'gpt-4(chatgpt)', false, 'https://api.openai.com/v1/chat/completions', 'Authorization', 'OPENAI_API_KEY',  9192, 4096, 5),
        ('deepseek-chat', 'deepseek-chat', false, 'https://api.deepseek.com/v1/chat/completions', 'Authorization', 'DEEPSEEK_API_KEY', 8192, 8192, 0),
        ('gpt-4-32k', 'gpt-4-32k(chatgpt)', false, 'https://api.openai.com/v1/chat/completions', 'Authorization', 'OPENAI_API_KEY',  9192, 2048, 6),
        ('text-davinci-003', 'text-davinci-003', false, 'https://api.openai.com/v1/completions', 'Authorization', 'OPENAI_API_KEY', 4096, 2048, 7),
        ('echo','echo',false,'https://bestqa_workerd.bestqa.workers.dev/echo','Authorization','ECHO_API_KEY', 40960, 20480, 8),
        ('deepseek-reasoner','deepseek-reasoner',false,'https://api.deepseek.com/v1/chat/completions','Authorization','DEEPSEEK API KEY', 8192, 8192, 2)
ON CONFLICT(name) DO NOTHING;

UPDATE chat_model SET enable_per_mode_ratelimit = true WHERE name = 'gpt-4';
UPDATE chat_model SET enable_per_mode_ratelimit = true WHERE name = 'gpt-4-32k';
DELETE FROM chat_model where name = 'claude-v1';
DELETE FROM chat_model where name = 'claude-v1-100k';
DELETE FROM chat_model where name = 'claude-instant-v1';

-- Update existing records with appropriate api_type values
UPDATE chat_model SET api_type = 'openai' WHERE name LIKE 'gpt-%' OR name LIKE 'text-davinci-%' OR name LIKE 'deepseek-%';
UPDATE chat_model SET api_type = 'claude' WHERE name LIKE 'claude-%';
UPDATE chat_model SET api_type = 'gemini' WHERE name LIKE 'gemini-%';
UPDATE chat_model SET api_type = 'ollama' WHERE name LIKE 'ollama-%';
UPDATE chat_model SET api_type = 'custom' WHERE name LIKE 'custom-%' OR name = 'echo';
DELETE FROM chat_model WHERE name = 'debug';
-- create index on name
CREATE INDEX IF NOT EXISTS jwt_secrets_name_idx ON jwt_secrets (name);


CREATE TABLE IF NOT EXISTS auth_user (
  id SERIAL PRIMARY KEY,
  password VARCHAR(128) NOT NULL,
  last_login TIMESTAMP default now() NOT NULL,
  is_superuser BOOLEAN default false NOT NULL,
  username VARCHAR(150) UNIQUE NOT NULL,
  first_name VARCHAR(30) default '' NOT NULL,
  last_name VARCHAR(30) default '' NOT NULL,
  email VARCHAR(254) UNIQUE NOT NULL,
  is_staff BOOLEAN default false NOT NULL,
  is_active BOOLEAN default true NOT NULL,
  date_joined TIMESTAMP default now() NOT NULL
);

-- Admin approval gate for LLM requests. Existing users are backfilled as
-- approved when the column is first added; new signups default to unapproved.
ALTER TABLE auth_user ADD COLUMN IF NOT EXISTS is_approved BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE auth_user ALTER COLUMN is_approved SET DEFAULT false;

-- Keep title generation independent from the default model used for new chats.
-- Existing installations retain the historical Gemini choice when it exists.
UPDATE chat_model
SET is_title_model = true
WHERE user_id IN (SELECT id FROM auth_user WHERE is_superuser = true)
  AND name = 'gemini-2.0-flash'
  AND NOT EXISTS (SELECT 1 FROM chat_model WHERE is_title_model = true);

CREATE UNIQUE INDEX IF NOT EXISTS chat_model_single_title_model_idx
    ON chat_model (is_title_model)
    WHERE is_title_model = true;

-- Explore-mode follow-up suggestions use at most one admin-selected model.
CREATE UNIQUE INDEX IF NOT EXISTS chat_model_single_suggestion_model_idx
    ON chat_model (is_suggestion_model)
    WHERE is_suggestion_model = true;

-- add index on email
CREATE INDEX IF NOT EXISTS auth_user_email_idx ON auth_user (email);

CREATE TABLE IF NOT EXISTS auth_user_management (
    id SERIAL PRIMARY KEY,
    user_id INTEGER UNIQUE NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    rate_limit INTEGER NOT NULL,
    created_at TIMESTAMP DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW() NOT NULL
);

-- User-owned credentials for the OpenAI-compatible gateway. The plaintext key is
-- returned once at creation time; only its SHA-256 hash is persisted.
CREATE TABLE IF NOT EXISTS virtual_api_key (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    key_prefix VARCHAR(24) NOT NULL,
    key_hash CHAR(64) UNIQUE NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    requests_per_minute INTEGER NOT NULL DEFAULT 60,
    expires_at TIMESTAMP NULL,
    last_used_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT NOW() NOT NULL,
    revoked_at TIMESTAMP NULL,
    CONSTRAINT virtual_api_key_status_check CHECK (status IN ('active', 'revoked'))
);

ALTER TABLE virtual_api_key ADD COLUMN IF NOT EXISTS requests_per_minute INTEGER NOT NULL DEFAULT 60;

CREATE INDEX IF NOT EXISTS virtual_api_key_user_id_idx ON virtual_api_key(user_id);
CREATE INDEX IF NOT EXISTS virtual_api_key_prefix_idx ON virtual_api_key(key_prefix);

-- Gateway observability log. Full hashes and counts are retained alongside
-- bounded request/response samples. Rows expire according to retention_until.
CREATE TABLE IF NOT EXISTS gateway_request (
    id BIGSERIAL PRIMARY KEY,
    request_uuid UUID UNIQUE NOT NULL,
    api_key_id BIGINT NOT NULL REFERENCES virtual_api_key(id) ON DELETE RESTRICT,
    user_id INTEGER NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    chat_model_id INTEGER NULL REFERENCES chat_model(id) ON DELETE SET NULL,
    requested_model TEXT NOT NULL,
    provider VARCHAR(50) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'started',
    stream BOOLEAN NOT NULL DEFAULT false,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    latency_ms BIGINT NOT NULL DEFAULT 0,
    provider_request_id TEXT NOT NULL DEFAULT '',
    error_code TEXT NOT NULL DEFAULT '',
    request_bytes BIGINT NOT NULL DEFAULT 0,
    response_bytes BIGINT NOT NULL DEFAULT 0,
    request_sha256 CHAR(64) NOT NULL DEFAULT '',
    response_sha256 CHAR(64) NOT NULL DEFAULT '',
    request_sample BYTEA NOT NULL DEFAULT ''::BYTEA,
    response_sample BYTEA NOT NULL DEFAULT ''::BYTEA,
    request_truncated BOOLEAN NOT NULL DEFAULT false,
    response_truncated BOOLEAN NOT NULL DEFAULT false,
    request_classification JSONB NOT NULL DEFAULT '{}'::JSONB,
    response_classification JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMP DEFAULT NOW() NOT NULL,
    completed_at TIMESTAMP NULL,
    retention_until TIMESTAMP NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
    CONSTRAINT gateway_request_status_check CHECK (status IN ('started', 'succeeded', 'failed', 'cancelled'))
);

ALTER TABLE gateway_request ADD COLUMN IF NOT EXISTS request_bytes BIGINT NOT NULL DEFAULT 0;
ALTER TABLE gateway_request ADD COLUMN IF NOT EXISTS response_bytes BIGINT NOT NULL DEFAULT 0;
ALTER TABLE gateway_request ADD COLUMN IF NOT EXISTS request_sha256 CHAR(64) NOT NULL DEFAULT '';
ALTER TABLE gateway_request ADD COLUMN IF NOT EXISTS response_sha256 CHAR(64) NOT NULL DEFAULT '';
ALTER TABLE gateway_request ADD COLUMN IF NOT EXISTS request_sample BYTEA NOT NULL DEFAULT ''::BYTEA;
ALTER TABLE gateway_request ADD COLUMN IF NOT EXISTS response_sample BYTEA NOT NULL DEFAULT ''::BYTEA;
ALTER TABLE gateway_request ADD COLUMN IF NOT EXISTS request_truncated BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE gateway_request ADD COLUMN IF NOT EXISTS response_truncated BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE gateway_request ADD COLUMN IF NOT EXISTS request_classification JSONB NOT NULL DEFAULT '{}'::JSONB;
ALTER TABLE gateway_request ADD COLUMN IF NOT EXISTS response_classification JSONB NOT NULL DEFAULT '{}'::JSONB;
ALTER TABLE gateway_request ADD COLUMN IF NOT EXISTS retention_until TIMESTAMP NOT NULL DEFAULT (NOW() + INTERVAL '7 days');

CREATE INDEX IF NOT EXISTS gateway_request_key_created_idx ON gateway_request(api_key_id, created_at DESC);
CREATE INDEX IF NOT EXISTS gateway_request_user_created_idx ON gateway_request(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS gateway_request_retention_idx ON gateway_request(retention_until);

-- add index on user_id
CREATE INDEX IF NOT EXISTS auth_user_management_user_id_idx ON auth_user_management (user_id);


-- control specific model ratelimit, like gpt4
-- if not find gpt4 on privilege than forbiden
-- if found, then check the acess count (session messages).
-- get rate_limit by user_id, chat_session_uuid
CREATE TABLE IF NOT EXISTS user_chat_model_privilege(
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    chat_model_id INT NOT NULL REFERENCES chat_model(id) ON DELETE CASCADE,
    rate_limit INTEGER NOT NULL,
    created_at TIMESTAMP DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW() NOT NULL,
    created_by INTEGER NOT NULL DEFAULT 0,
    updated_by INTEGER NOT NULL DEFAULT 0, 
    CONSTRAINT chat_usage_user_model_unique UNIQUE (user_id, chat_model_id)
);

CREATE TABLE IF NOT EXISTS chat_workspace (
    id SERIAL PRIMARY KEY,
    uuid VARCHAR(255) UNIQUE NOT NULL,
    user_id INTEGER NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    color VARCHAR(7) NOT NULL DEFAULT '#6366f1',
    icon VARCHAR(50) NOT NULL DEFAULT 'folder',
    created_at TIMESTAMP DEFAULT now() NOT NULL,
    updated_at TIMESTAMP DEFAULT now() NOT NULL,
    is_default BOOLEAN DEFAULT false NOT NULL,
    order_position INTEGER DEFAULT 0 NOT NULL
);

-- add index on user_id for workspace
CREATE INDEX IF NOT EXISTS chat_workspace_user_id_idx ON chat_workspace (user_id);

-- add index on uuid for workspace
CREATE INDEX IF NOT EXISTS chat_workspace_uuid_idx ON chat_workspace using hash (uuid);

-- Keep exactly one default workspace per user.
-- If duplicates exist in old data, keep the newest default and unset the rest.
WITH ranked_default_workspaces AS (
    SELECT
        id,
        ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY updated_at DESC, id DESC) AS row_num
    FROM chat_workspace
    WHERE is_default = true
)
UPDATE chat_workspace cw
SET is_default = false, updated_at = now()
FROM ranked_default_workspaces rdw
WHERE cw.id = rdw.id AND rdw.row_num > 1;

CREATE UNIQUE INDEX IF NOT EXISTS chat_workspace_single_default_per_user_idx
    ON chat_workspace (user_id)
    WHERE is_default = true;

CREATE TABLE IF NOT EXISTS chat_session (
    id SERIAL PRIMARY KEY,
    user_id integer NOT NULL,
    --ALTER TABLE chat_session ADD COLUMN uuid character varying(255) NOT NULL DEFAULT '';
    uuid character varying(255) UNIQUE NOT NULL,
    topic character varying(255) NOT NULL,
    created_at timestamp  DEFAULT now() NOT NULL,
    updated_at timestamp  DEFAULT now() NOT NULL,
    active boolean default true NOT NULL,
    model character varying(255) NOT NULL DEFAULT 'gpt-3.5-turbo',
    max_length integer DEFAULT 0 NOT NULL,
    temperature float DEFAULT 1.0 NOT NUll,
    top_p float DEFAULT 1.0 NOT NUll,
    max_tokens int DEFAULT 4096 NOT NULL,
    n  integer DEFAULT 1 NOT NULL,
    summarize_mode boolean DEFAULT false NOT NULL,
    workspace_id INTEGER REFERENCES chat_workspace(id) ON DELETE SET NULL,
    artifact_enabled boolean DEFAULT false NOT NULL
);


-- chat_session
ALTER TABLE chat_session DROP COLUMN IF EXISTS code_runner_enabled;
ALTER TABLE chat_session ADD COLUMN IF NOT EXISTS temperature float DEFAULT 1.0 NOT NULL;
ALTER TABLE chat_session ADD COLUMN IF NOT EXISTS top_p float DEFAULT 1.0 NOT NULL;
ALTER TABLE chat_session ADD COLUMN IF NOT EXISTS max_tokens int DEFAULT 4096 NOT NULL; 
ALTER TABLE chat_session DROP COLUMN IF EXISTS debug;
ALTER TABLE chat_session ADD COLUMN IF NOT EXISTS explore_mode boolean DEFAULT false NOT NULL; 
-- New sessions start in explore mode; existing sessions keep their setting.
ALTER TABLE chat_session ALTER COLUMN explore_mode SET DEFAULT true;
ALTER TABlE chat_session ADD COLUMN IF NOT EXISTS model character varying(255) NOT NULL DEFAULT 'gpt-3.5-turbo';
ALTER TABLE chat_session ADD COLUMN IF NOT EXISTS n INTEGER DEFAULT 1 NOT NULL;
ALTER TABLE chat_session ADD COLUMN IF NOT EXISTS summarize_mode boolean DEFAULT false NOT NULL;
ALTER TABLE chat_session ADD COLUMN IF NOT EXISTS workspace_id INTEGER REFERENCES chat_workspace(id) ON DELETE SET NULL;
ALTER TABLE chat_session ADD COLUMN IF NOT EXISTS artifact_enabled boolean DEFAULT false NOT NULL;


-- add hash index on uuid
CREATE INDEX IF NOT EXISTS chat_session_uuid_idx ON chat_session using hash (uuid) ;

-- add index on user_id
CREATE INDEX IF NOT EXISTS chat_session_user_id_idx ON chat_session (user_id);

-- add index on workspace_id
CREATE INDEX IF NOT EXISTS chat_session_workspace_id_idx ON chat_session (workspace_id);

CREATE TABLE IF NOT EXISTS chat_message (
    id SERIAL PRIMARY KEY,
    --ALTER TABLE chat_message ADD COLUMN uuid character varying(255) NOT NULL DEFAULT '';
    uuid character varying(255) NOT NULL,
    chat_session_uuid character varying(255) NOT NUll,
    role character varying(255) NOT NULL,
    content character varying NOT NULL,
    reasoning_content character varying NOT NULL,
    model character varying(255) NOT NULL DEFAULT '',
    llm_summary character varying(1024) NOT NULL DEFAULT '',
    score double precision NOT NULL,
    user_id integer NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    updated_at timestamp DEFAULT now() Not NULL,
    created_by integer NOT NULL,
    updated_by integer NOT NULL,
    is_deleted BOOLEAN  NOT NULL DEFAULT false,
    is_pin BOOLEAN  NOT NULL DEFAULT false,
    token_count INTEGER DEFAULT 0 NOT NULL,
    raw jsonb default '{}' NOT NULL
);

-- chat_messages
ALTER TABLE chat_message ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN  NOT NULL DEFAULT false;
ALTER TABLE chat_message ADD COLUMN IF NOT EXISTS token_count INTEGER DEFAULT 0 NOT NULL;
ALTER TABLE chat_message ADD COLUMN IF NOT EXISTS is_pin BOOLEAN  NOT NULL DEFAULT false;
ALTER TABLE chat_message ADD COLUMN IF NOT EXISTS llm_summary character varying(1024) NOT NULL DEFAULT '';
ALTER TABLE chat_message ADD COLUMN IF NOT EXISTS model character varying(255) NOT NULL DEFAULT '';
ALTER TABLE chat_message ADD COLUMN IF NOT EXISTS reasoning_content character varying NOT NULL DEFAULT '';
ALTER TABLE chat_message ADD COLUMN IF NOT EXISTS artifacts JSONB DEFAULT '[]' NOT NULL;
ALTER TABLE chat_message ADD COLUMN IF NOT EXISTS suggested_questions JSONB DEFAULT '[]' NOT NULL;

-- add hash index on uuid
CREATE INDEX IF NOT EXISTS chat_message_uuid_idx ON chat_message using hash (uuid) ;

-- Reconcile legacy duplicate UUIDs before enforcing active-message uniqueness.
-- Keep the oldest row as the canonical message and soft-delete later copies so
-- no conversation data is irreversibly removed.
DROP INDEX IF EXISTS chat_message_session_uuid_unique_idx;

WITH ranked_duplicate_messages AS (
    SELECT
        id,
        ROW_NUMBER() OVER (
            PARTITION BY chat_session_uuid, uuid
            ORDER BY id ASC
        ) AS duplicate_rank
    FROM chat_message
    WHERE is_deleted = false
)
UPDATE chat_message AS message
SET is_deleted = true, updated_at = now()
FROM ranked_duplicate_messages AS duplicate
WHERE message.id = duplicate.id
  AND duplicate.duplicate_rank > 1;

-- A client retry must not create a second active copy of the same logical
-- message. Deleted history remains available for recovery and auditing.
CREATE UNIQUE INDEX IF NOT EXISTS chat_message_session_uuid_unique_idx
ON chat_message (chat_session_uuid, uuid)
WHERE is_deleted = false;

CREATE TABLE IF NOT EXISTS chat_request (
    id BIGSERIAL PRIMARY KEY,
    uuid VARCHAR(255) NOT NULL,
    chat_session_uuid VARCHAR(255) NOT NULL REFERENCES chat_session(uuid) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    status VARCHAR(32) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'streaming', 'completed', 'failed', 'cancelled')),
    assistant_uuid VARCHAR(255) NOT NULL DEFAULT '',
    error_code VARCHAR(255) NOT NULL DEFAULT '',
    attempt_count INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT now() NOT NULL,
    updated_at TIMESTAMP DEFAULT now() NOT NULL,
    UNIQUE (chat_session_uuid, uuid)
);

CREATE INDEX IF NOT EXISTS chat_request_user_id_idx ON chat_request (user_id);
CREATE INDEX IF NOT EXISTS chat_request_status_idx ON chat_request (status);

-- add index on chat_session_uuid
CREATE INDEX IF NOT EXISTS chat_message_chat_session_uuid_idx ON chat_message (chat_session_uuid);

-- add index on user_id
CREATE INDEX IF NOT EXISTS chat_message_user_id_idx ON chat_message (user_id);

-- add brin index on created_at
CREATE INDEX IF NOT EXISTS chat_message_created_at_idx ON chat_message using brin (created_at) ;

CREATE TABLE IF NOT EXISTS chat_prompt (
    id SERIAL PRIMARY KEY,
    uuid character varying(255) NOT NULL,
    chat_session_uuid character varying(255) NOT NULL, -- store the session_uuid
    role character varying(255) NOT NULL,
    content character varying NOT NULL,
    score double precision  default 0 NOT NULL,
    user_id integer default 0 NOT NULL,
    created_at timestamp  DEFAULT now() NOT NULL ,
    updated_at timestamp  DEFAULT now() NOT NULL,
    created_by integer NOT NULL,
    updated_by integer NOT NULL,
    is_deleted BOOLEAN  NOT NULL DEFAULT false,
    token_count INTEGER DEFAULT 0 NOT NULL
    -- raw jsonb default '{}' NOT NULL
);

ALTER TABLE chat_prompt ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN  NOT NULL DEFAULT false;
ALTER TABLE chat_prompt ADD COLUMN IF NOT EXISTS token_count INTEGER DEFAULT 0 NOT NULL;

-- add hash index on uuid
CREATE INDEX IF NOT EXISTS chat_prompt_uuid_idx ON chat_prompt using hash (uuid) ;

-- add index on chat_session_uuid
CREATE INDEX IF NOT EXISTS chat_prompt_chat_session_uuid_idx ON chat_prompt (chat_session_uuid);

-- add index on user_id
CREATE INDEX IF NOT EXISTS chat_prompt_user_id_idx ON chat_prompt (user_id);

-- Keep only one active system prompt per session.
-- If historical duplicates exist, soft-delete newer duplicates first so
-- unique index creation succeeds in existing databases.
WITH duplicate_system_prompts AS (
    SELECT
        id,
        ROW_NUMBER() OVER (PARTITION BY chat_session_uuid ORDER BY id ASC) AS row_num
    FROM chat_prompt
    WHERE role = 'system' AND is_deleted = false
)
UPDATE chat_prompt cp
SET is_deleted = true, updated_at = now()
FROM duplicate_system_prompts dsp
WHERE cp.id = dsp.id AND dsp.row_num > 1;

CREATE UNIQUE INDEX IF NOT EXISTS chat_prompt_unique_active_system_per_session_idx
ON chat_prompt (chat_session_uuid)
WHERE role = 'system' AND is_deleted = false;

CREATE TABLE IF NOT EXISTS chat_logs (
	id SERIAL PRIMARY KEY,  -- Auto-incrementing ID as primary key
	session JSONB default '{}' NOT NULL,         -- JSONB column to store chat session info
	question JSONB default '{}' NOT NULL,        -- JSONB column to store the question
	answer JSONB default '{}' NOT NULL,          -- JSONB column to store the answer 
    created_at timestamp  DEFAULT now() NOT NULL 
);

-- add brin index on created_at
CREATE INDEX IF NOT EXISTS chat_logs_created_at_idx ON chat_logs using brin (created_at) ;


-- user_id is the user who created the session
-- uuid is the session uuid
CREATE TABLE IF NOT EXISTS user_active_chat_session (
    id SERIAL PRIMARY KEY,
    user_id integer UNIQUE default '0' NOT NULL ,
    chat_session_uuid character varying(255) NOT NULL,
    created_at timestamp  DEFAULT now() NOT NULL,
    updated_at timestamp  DEFAULT now() NOT NULL
);

-- add index on user_id
CREATE INDEX IF NOT EXISTS user_active_chat_session_user_id_idx ON user_active_chat_session using hash (user_id) ;

-- Extend user_active_chat_session to support per-workspace active sessions
ALTER TABLE user_active_chat_session ADD COLUMN IF NOT EXISTS workspace_id INTEGER REFERENCES chat_workspace(id) ON DELETE CASCADE;

-- Clean up old constraints
ALTER TABLE user_active_chat_session DROP CONSTRAINT IF EXISTS user_active_chat_session_user_id_key;
ALTER TABLE user_active_chat_session DROP CONSTRAINT IF EXISTS unique_user_id;

-- Clean up duplicate records first
-- Keep only the most recent record per user/workspace combination
DELETE FROM user_active_chat_session 
WHERE id NOT IN (
    SELECT DISTINCT ON (user_id, COALESCE(workspace_id, -1)) id 
    FROM user_active_chat_session 
    ORDER BY user_id, COALESCE(workspace_id, -1), updated_at DESC
);

-- Create a single unique constraint using COALESCE to handle NULLs
-- This treats NULL workspace_id as -1 for uniqueness purposes
DROP INDEX IF EXISTS unique_user_global_active_session_idx;
DROP INDEX IF EXISTS unique_user_workspace_active_session_idx;
DROP INDEX IF EXISTS unique_user_workspace_active_session_coalesce_idx;

CREATE UNIQUE INDEX unique_user_workspace_active_session_coalesce_idx 
    ON user_active_chat_session (user_id, COALESCE(workspace_id, -1));

-- Add index on workspace_id for efficient queries
CREATE INDEX IF NOT EXISTS user_active_chat_session_workspace_id_idx ON user_active_chat_session (workspace_id);


-- for share chat feature
CREATE TABLE IF NOT EXISTS chat_snapshot (
    id SERIAL PRIMARY KEY,
    typ VARCHAR(255) NOT NULL default 'snapshot',
    uuid VARCHAR(255) NOT NULL default '',
    user_id INTEGER NOT NULL default 0,
    title VARCHAR(255) NOT NULL default '',
    summary TEXT NOT NULL default '',
    model VARCHAR(255) NOT NULL default '',
    tags JSONB DEFAULT '{}' NOT NULL,
    session JSONB DEFAULT '{}' NOT NULL,
    conversation JSONB DEFAULT '{}' NOT NULL,
    created_at TIMESTAMP DEFAULT now() NOT NULL,
    text text DEFAULT '' NOT NULL,
    search_vector tsvector generated always as (setweight(to_tsvector('simple', coalesce(title, '')), 'A') || ' ' || setweight(to_tsvector('simple', coalesce(text, '')), 'B') :: tsvector) stored
);

ALTER TABLE chat_snapshot ADD COLUMN IF NOT EXISTS typ VARCHAR(255) NOT NULL default 'snapshot' ;
ALTER TABLE chat_snapshot ADD COLUMN IF NOT EXISTS model VARCHAR(255) NOT NULL default '' ;
ALTER TABLE chat_snapshot ADD COLUMN IF NOT EXISTS session JSONB DEFAULT '{}' NOT NULL;
ALTER TABLE chat_snapshot ADD COLUMN IF NOT EXISTS text text DEFAULT '' NOT NULL;
ALTER TABLE chat_snapshot ADD COLUMN IF NOT EXISTS search_vector tsvector generated always as (
	setweight(to_tsvector('simple', coalesce(title, '')), 'A') || ' ' || setweight(to_tsvector('simple', coalesce(text, '')), 'B') :: tsvector
) stored; 

CREATE INDEX IF NOT EXISTS search_vector_gin_idx on chat_snapshot using GIN(search_vector);

-- add index on user id
CREATE INDEX IF NOT EXISTS chat_snapshot_user_id_idx ON chat_snapshot (user_id);

-- add index on created_at(brin)
CREATE INDEX IF NOT EXISTS chat_snapshot_created_at_idx ON chat_snapshot using brin (created_at) ;

UPDATE chat_snapshot SET model = 'gpt-3.5-turbo' WHERE model = '';


CREATE TABLE IF NOT EXISTS chat_file (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    data BYTEA NOT NULL,
    created_at TIMESTAMP DEFAULT now() NOT NULL,
    user_id INTEGER NOT NULL default 1,
    -- foreign key chat_session_uuid
    chat_session_uuid VARCHAR(255) NOT NULL REFERENCES chat_session(uuid) ON DELETE CASCADE,
    mime_type VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_answer_history (
    id SERIAL PRIMARY KEY,
    bot_uuid VARCHAR(255) NOT NULL,
    user_id INTEGER NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    answer TEXT NOT NULL,
    model VARCHAR(255) NOT NULL,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT now() NOT NULL,
    updated_at TIMESTAMP DEFAULT now() NOT NULL
);

-- Indexes for faster queries
CREATE INDEX IF NOT EXISTS bot_answer_history_bot_uuid_idx ON bot_answer_history (bot_uuid);
CREATE INDEX IF NOT EXISTS bot_answer_history_user_id_idx ON bot_answer_history (user_id);
CREATE INDEX IF NOT EXISTS bot_answer_history_created_at_idx ON bot_answer_history USING BRIN (created_at);

CREATE TABLE IF NOT EXISTS chat_comment (
    id SERIAL PRIMARY KEY,
    uuid VARCHAR(255) NOT NULL,
    chat_session_uuid VARCHAR(255) NOT NULL,
    chat_message_uuid VARCHAR(255) NOT NULL,
    content TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT now() NOT NULL,
    updated_at TIMESTAMP DEFAULT now() NOT NULL,
    created_by INTEGER NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    updated_by INTEGER NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE
);

-- Add indexes for faster lookups
CREATE INDEX IF NOT EXISTS chat_comment_chat_session_uuid_idx ON chat_comment (chat_session_uuid);
CREATE INDEX IF NOT EXISTS chat_comment_created_by_idx ON chat_comment (created_by);
