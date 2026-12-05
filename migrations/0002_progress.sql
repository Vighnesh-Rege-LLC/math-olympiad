-- One progress blob per account, versioned so two devices cannot silently overwrite each other.
CREATE TABLE progress (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, rev INTEGER NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
