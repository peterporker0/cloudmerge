PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_subject TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS connected_drives (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  google_subject TEXT NOT NULL,
  google_email TEXT NOT NULL,
  display_name TEXT,
  picture_url TEXT,
  encrypted_access_token TEXT,
  encrypted_refresh_token TEXT NOT NULL,
  token_expiry TEXT,
  total_storage_bytes INTEGER,
  used_storage_bytes INTEGER,
  connection_status TEXT NOT NULL DEFAULT 'connected' CHECK(connection_status IN ('connected','reauth_required','disconnected','error')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_synced_at TEXT,
  UNIQUE(user_id, google_subject)
);
CREATE INDEX IF NOT EXISTS idx_drives_user ON connected_drives(user_id);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  drive_id TEXT NOT NULL REFERENCES connected_drives(id) ON DELETE CASCADE,
  google_file_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT,
  file_size_bytes INTEGER,
  parent_google_folder_id TEXT,
  created_at TEXT,
  modified_at TEXT,
  is_starred INTEGER NOT NULL DEFAULT 0 CHECK(is_starred IN (0,1)),
  is_trashed INTEGER NOT NULL DEFAULT 0 CHECK(is_trashed IN (0,1)),
  UNIQUE(drive_id, google_file_id)
);
CREATE INDEX IF NOT EXISTS idx_files_user ON files(user_id);
CREATE INDEX IF NOT EXISTS idx_files_drive ON files(drive_id);
CREATE INDEX IF NOT EXISTS idx_files_name ON files(user_id, file_name);
CREATE INDEX IF NOT EXISTS idx_files_modified ON files(user_id, modified_at);

CREATE TABLE IF NOT EXISTS upload_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  drive_id TEXT NOT NULL REFERENCES connected_drives(id),
  google_file_id TEXT,
  file_name TEXT NOT NULL,
  file_size_bytes INTEGER,
  upload_status TEXT NOT NULL CHECK(upload_status IN ('pending','uploading','completed','failed','cancelled')),
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_uploads_user_created ON upload_history(user_id, created_at);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  allocation_strategy TEXT NOT NULL DEFAULT 'best_fit' CHECK(allocation_strategy IN ('best_fit','balanced','manual','preferred')),
  preferred_drive_id TEXT REFERENCES connected_drives(id) ON DELETE SET NULL,
  warning_threshold_percent INTEGER NOT NULL DEFAULT 90 CHECK(warning_threshold_percent BETWEEN 50 AND 99),
  theme TEXT NOT NULL DEFAULT 'light' CHECK(theme IN ('light','dark','system'))
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  code_verifier TEXT NOT NULL,
  intent TEXT NOT NULL CHECK(intent IN ('login','link')),
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_oauth_states_expiry ON oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);


CREATE TABLE IF NOT EXISTS resumable_uploads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  drive_id TEXT NOT NULL REFERENCES connected_drives(id) ON DELETE CASCADE,
  encrypted_session_uri TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL CHECK(file_size_bytes > 0),
  uploaded_bytes INTEGER NOT NULL DEFAULT 0 CHECK(uploaded_bytes >= 0),
  status TEXT NOT NULL DEFAULT 'uploading' CHECK(status IN ('uploading','completed','failed','cancelled')),
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_resumable_uploads_user ON resumable_uploads(user_id,status);
CREATE INDEX IF NOT EXISTS idx_resumable_uploads_expiry ON resumable_uploads(expires_at);
