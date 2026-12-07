-- Owned devices: structured facts for the Devices page, prose in a linked note,
-- files in Paperless. 013 is reserved for the gallery view on another branch.
CREATE TABLE IF NOT EXISTS devices (
    id INTEGER PRIMARY KEY,
    note_id INTEGER NOT NULL UNIQUE REFERENCES notes(id),
    name TEXT NOT NULL,
    brand TEXT,
    model TEXT,
    category TEXT,
    status TEXT NOT NULL DEFAULT 'owned'
        CHECK (status IN ('planned','ordered','owned','rented','returned','sold','retired')),
    summary TEXT,
    location TEXT,
    serial_number TEXT,
    shop TEXT,
    order_number TEXT,
    purchased_on TEXT,
    price REAL,
    currency TEXT,
    warranty_until TEXT,
    product_url TEXT,
    support_url TEXT,
    -- A small product image, stored as an attachment of the device's note.
    thumbnail_id TEXT REFERENCES note_attachments(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_devices_category ON devices(category, name);

CREATE TABLE IF NOT EXISTS device_documents (
    device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    paperless_id INTEGER NOT NULL CHECK (paperless_id > 0),
    kind TEXT NOT NULL
        CHECK (kind IN ('manual','quick_start','invoice','warranty','datasheet','other')),
    title TEXT NOT NULL,
    language TEXT,
    source_url TEXT,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (device_id, paperless_id)
);

CREATE INDEX IF NOT EXISTS idx_device_documents_paperless ON device_documents(paperless_id);

PRAGMA user_version = 14;
