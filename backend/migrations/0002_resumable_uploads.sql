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