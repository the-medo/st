-- Keep any user-created view already called robot and give the built-in the next free name.
WITH RECURSIVE candidates(n, name) AS (
    VALUES(1, 'robot')
    UNION ALL
    SELECT n + 1, 'robot-' || (n + 1) FROM candidates WHERE name IN (SELECT name FROM views)
)
INSERT INTO views(name, spec)
SELECT name, '{"kind":"scene","model":"robot"}' FROM candidates
WHERE name NOT IN (SELECT name FROM views);
UPDATE panel SET revision = revision + 1 WHERE id = 1;
PRAGMA user_version=9;
