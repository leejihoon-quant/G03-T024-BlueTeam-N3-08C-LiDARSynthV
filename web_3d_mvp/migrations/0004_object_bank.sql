-- Object Bank: library of LiDAR objects (point cloud crops in object-local coordinates).
-- Source spec: object_bank_d1.json (schema_version 1) + object_bank_r2.json.
--
-- D1 stores metadata only. Points live in the private R2 bucket (binding R2_BUCKET) under
--   object-bank/system/{class_name}/{object_id}.bin   (source_type = 'dataset', user_id NULL)
--   object-bank/users/{user_id}/{object_id}.bin       (user objects)
-- BIN format: float32 little-endian, interleaved x,y,z,intensity (16 bytes / point), no header.
-- Coordinates: object_local_z_up = cuboid center at origin, yaw normalised to 0, metres.
--
-- Additive only: creates a new table and its indexes; no existing table is changed.
-- Rows are never hard-deleted by the API (status 'disabled' instead), so future scene
-- references stay valid. Geometry is immutable: a new geometry is a new object id.

CREATE TABLE IF NOT EXISTS object_bank (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT,
    name TEXT NOT NULL,
    class_name TEXT NOT NULL,
    source_type TEXT NOT NULL CHECK(source_type IN ('dataset','user_manual','user_prelabel','user_ai')),
    source_dataset TEXT,
    source_point_cloud_id TEXT,
    source_annotation_id TEXT,
    r2_key TEXT NOT NULL UNIQUE,
    thumbnail_key TEXT,
    file_size INTEGER NOT NULL CHECK(file_size > 0),
    point_count INTEGER NOT NULL CHECK(point_count > 0),
    point_dimension INTEGER NOT NULL DEFAULT 4 CHECK(point_dimension = 4),
    point_schema_json TEXT NOT NULL DEFAULT '["x","y","z","intensity"]',
    length REAL NOT NULL CHECK(length > 0),
    width REAL NOT NULL CHECK(width > 0),
    height REAL NOT NULL CHECK(height > 0),
    original_distance REAL CHECK(original_distance >= 0),
    original_yaw REAL,
    coordinate_system TEXT NOT NULL DEFAULT 'object_local_z_up' CHECK(coordinate_system = 'object_local_z_up'),
    visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('public','private')),
    status TEXT NOT NULL DEFAULT 'processing' CHECK(status IN ('processing','ready','failed','disabled')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id),
    -- Composite key: a user object can only cite a point cloud owned by the same user
    -- (point_cloud_files has UNIQUE (id, user_id)). Not checked when source_point_cloud_id is NULL.
    FOREIGN KEY (source_point_cloud_id, user_id) REFERENCES point_cloud_files(id, user_id),
    CHECK ((source_type = 'dataset' AND user_id IS NULL AND source_dataset IS NOT NULL AND source_point_cloud_id IS NULL) OR (source_type <> 'dataset' AND user_id IS NOT NULL)),
    CHECK (file_size = point_count * point_dimension * 4)
);

CREATE INDEX IF NOT EXISTS idx_object_bank_class ON object_bank(class_name);
CREATE INDEX IF NOT EXISTS idx_object_bank_user ON object_bank(user_id);
CREATE INDEX IF NOT EXISTS idx_object_bank_visibility ON object_bank(visibility, status);
CREATE INDEX IF NOT EXISTS idx_object_bank_source ON object_bank(source_type);
