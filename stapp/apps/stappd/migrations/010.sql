CREATE TABLE IF NOT EXISTS panel_house (
    panel_id INTEGER PRIMARY KEY REFERENCES panel(id),
    camera TEXT NOT NULL DEFAULT 'follow'
        CHECK (camera IN ('follow','greenhouse','patio','kitchen','workroom','charging','reading')),
    lighting TEXT NOT NULL DEFAULT 'auto' CHECK (lighting IN ('auto','day','night'))
);
INSERT OR IGNORE INTO panel_house(panel_id) VALUES(1);
CREATE TRIGGER IF NOT EXISTS house_settings_changed AFTER UPDATE ON panel_house
WHEN OLD.camera != NEW.camera OR OLD.lighting != NEW.lighting
BEGIN
    UPDATE panel SET revision=revision+1 WHERE id=NEW.panel_id;
END;
PRAGMA user_version=10;
