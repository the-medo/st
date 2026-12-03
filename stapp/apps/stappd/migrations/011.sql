DROP TRIGGER house_settings_changed;
ALTER TABLE panel_house RENAME TO panel_house_builtin;
CREATE TABLE panel_house (
    panel_id INTEGER PRIMARY KEY REFERENCES panel(id),
    camera TEXT NOT NULL DEFAULT 'follow'
        CHECK (length(camera) BETWEEN 1 AND 80 AND camera NOT GLOB '*[^a-zA-Z0-9_-]*'),
    lighting TEXT NOT NULL DEFAULT 'auto' CHECK (lighting IN ('auto','day','night'))
);
INSERT INTO panel_house SELECT panel_id, camera, lighting FROM panel_house_builtin;
DROP TABLE panel_house_builtin;
CREATE TRIGGER house_settings_changed AFTER UPDATE ON panel_house
WHEN OLD.camera != NEW.camera OR OLD.lighting != NEW.lighting
BEGIN
    UPDATE panel SET revision=revision+1 WHERE id=NEW.panel_id;
END;
PRAGMA user_version=11;
