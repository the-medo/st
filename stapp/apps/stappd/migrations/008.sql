ALTER TABLE jobs ADD COLUMN room_voice INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN reply_event INTEGER REFERENCES events(seq);
CREATE UNIQUE INDEX one_room_followup ON jobs(reply_event) WHERE reply_event IS NOT NULL;
PRAGMA user_version=8;
