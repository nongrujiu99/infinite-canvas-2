CREATE TABLE IF NOT EXISTS workspace_state (
    workspace_id TEXT PRIMARY KEY,
    latest_revision INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_entities (
    workspace_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    payload_json TEXT,
    payload_r2_key TEXT,
    content_hash TEXT NOT NULL,
    updated_by TEXT,
    PRIMARY KEY (workspace_id, kind, id)
);

CREATE INDEX IF NOT EXISTS idx_sync_entities_revision
    ON sync_entities (workspace_id, revision);

CREATE TABLE IF NOT EXISTS media_objects (
    workspace_id TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    r2_key TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    last_referenced_at TEXT NOT NULL,
    uploaded_by TEXT,
    PRIMARY KEY (workspace_id, storage_key)
);

INSERT OR IGNORE INTO workspace_state (workspace_id, latest_revision, updated_at)
VALUES ('shared', 0, datetime('now'));
