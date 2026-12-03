CREATE TABLE IF NOT EXISTS droid_proposals (
    job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    -- A NULL deadline records final delivery across daemon and tool retries.
    next_check INTEGER DEFAULT 0
);
PRAGMA user_version=12;
