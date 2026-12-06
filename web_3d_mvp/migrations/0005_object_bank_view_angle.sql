-- Object Bank: scan pose relative to the sensor, needed to re-insert an object physically
-- (rotate it about the sensor's vertical axis, keeping range, height and view angle).
--
--   original_view_angle  = yaw - atan2(cy, cx) of the box in the source LiDAR frame, radians in (-pi, pi].
--                          Invariant to how the source frame is rotated, so it is known even when
--                          original_yaw is not (static nuScenes bank).
--   original_center_z    = box centre height in the source LiDAR frame (metres); NULL when unknown.
--
-- Additive only: two nullable columns, no existing data changed. Rows created before this migration
-- keep NULL until backfilled (scripts/backfill-object-bank-view.mjs for the dataset objects).

ALTER TABLE object_bank ADD COLUMN original_view_angle REAL;
ALTER TABLE object_bank ADD COLUMN original_center_z REAL;
