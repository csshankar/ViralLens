CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  normalized_title TEXT NOT NULL,
  doc_type TEXT,
  summary TEXT,
  key_topics JSONB NOT NULL DEFAULT '[]'::jsonb,
  outline JSONB NOT NULL DEFAULT '[]'::jsonb,
  suggested_questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  active_version_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_documents_user_updated
  ON documents (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_documents_user_norm_title
  ON documents (user_id, normalized_title);

CREATE TABLE IF NOT EXISTS document_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_number INT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing', 'ready', 'superseded', 'failed')),
  is_active BOOLEAN NOT NULL DEFAULT false,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size BIGINT NOT NULL,
  file_hash TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  page_count INT,
  table_count INT,
  error_message TEXT,
  superseded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (document_id, version_number)
);

-- Guarantees at most one active version per document at the database level
CREATE UNIQUE INDEX IF NOT EXISTS uniq_active_version_per_doc
  ON document_versions (document_id)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_versions_user_doc
  ON document_versions (user_id, document_id, version_number DESC);

CREATE TABLE IF NOT EXISTS document_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id UUID NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_active BOOLEAN NOT NULL DEFAULT false,
  chunk_index INT NOT NULL,
  chunk_type TEXT NOT NULL CHECK (chunk_type IN ('prose', 'table', 'list')),
  section_path TEXT,
  page_start INT,
  page_end INT,
  table_title TEXT,
  content TEXT NOT NULL,
  token_count INT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  embedding vector(768) NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (
    to_tsvector(
      'english',
      coalesce(section_path, '') || ' ' || coalesce(table_title, '') || ' ' || content
    )
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (version_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_chunks_user_active_doc
  ON document_chunks (user_id, is_active, document_id);

CREATE INDEX IF NOT EXISTS idx_chunks_active_vec
  ON document_chunks USING hnsw (embedding vector_cosine_ops)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_chunks_active_tsv
  ON document_chunks USING gin (tsv)
  WHERE is_active = true;

CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conversations_user_updated
  ON conversations (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  status TEXT CHECK (status IS NULL OR status IN ('answered', 'partial', 'insufficient_evidence')),
  citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  unverified_warning TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_messages_conv_created
  ON messages (conversation_id, user_id, created_at ASC);
