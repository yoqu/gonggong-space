-- 标记 merges into 星标: a flagged group stays marked as a pinned one. The column stays until no running server reads it.
UPDATE "group_members" SET "pinned" = true WHERE "flagged";
