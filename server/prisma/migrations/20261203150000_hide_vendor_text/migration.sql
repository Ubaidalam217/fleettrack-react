-- Client, 2026-12-02: nobody may see where the data comes from. Text saved before the
-- wording change still names the data providers; reword it. Idempotent, text only.

-- Stored alert events of the request-overload monitor.
UPDATE "AlertEvent"
SET "title" = replace("title", 'Flespi request overload', 'Request overload'),
    "message" = replace(replace(replace("message", 'FleetmaxX''s Flespi usage', 'FleetmaxX''s usage'), 'Flespi request', 'request'), 'Flespi', 'the platform')
WHERE "title" ~* 'flespi|uffizio' OR "message" ~* 'flespi|uffizio';

-- Reallocation history rows written by the automatic fuel-vehicle sync.
UPDATE "VehicleMove"
SET "movedByName" = 'System',
    "note" = CASE WHEN "note" ~* 'uffizio' THEN 'Added automatically' ELSE "note" END
WHERE "movedByName" ~* 'uffizio' OR "note" ~* 'uffizio' OR "movedByName" = 'The fuel data sync';
