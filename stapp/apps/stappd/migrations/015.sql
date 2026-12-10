-- As with the robot view, preserve existing custom views with the same name.
WITH RECURSIVE candidates(n, name) AS (
    VALUES(1, 'gallery')
    UNION ALL
    SELECT n + 1, 'gallery-' || (n + 1) FROM candidates WHERE name IN (SELECT name FROM views)
)
INSERT INTO views(name, spec)
SELECT name, '{"kind":"gallery"}' FROM candidates
WHERE name NOT IN (SELECT name FROM views)
  AND NOT EXISTS (SELECT 1 FROM views WHERE json_extract(spec,'$.kind') = 'gallery');
UPDATE panel SET revision = revision + 1 WHERE id = 1 AND changes() > 0;
PRAGMA user_version=15;
