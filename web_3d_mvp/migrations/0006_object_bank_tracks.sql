-- Object Bank tracks: one real object followed over consecutive LiDAR frames, so a moving object can be
-- inserted into a LiDAR sequence with a physically consistent pose in every frame.
-- Spec: docs/OBJECT_BANK_TRACKS.md. Producer: python_pipeline/extract_object_bank_tracks.py.
--
-- D1 stores metadata only. Points live in the private R2 bucket (binding R2_BUCKET) under
--   object-bank/tracks/{bank_version}/{track_id}.bin
-- BIN format: float32 little-endian, interleaved x,y,z,intensity(0..1),ring (20 bytes / point), no header,
-- object_local_z_up (box centre at origin, yaw 0, X = length). Frames are concatenated in frame_idx order;
-- a frame's points are [point_offset, point_offset + point_count) in units of points.
--
-- Additive only: two new tables and their indexes; `object_bank` is not changed.
-- Tracks are never hard-deleted by the API ('disabled' instead). Geometry is immutable.

CREATE TABLE IF NOT EXISTS object_bank_tracks (
    id TEXT PRIMARY KEY NOT NULL,                 -- nuScenes instance_token, "-k" suffix when split at a gap
    bank_version TEXT NOT NULL,
    source_dataset TEXT NOT NULL,
    instance_token TEXT NOT NULL,
    category TEXT NOT NULL,                       -- dataset category, e.g. vehicle.motorcycle
    vn_class TEXT NOT NULL,                       -- Object Bank class slug (worker normalizeClassName)
    scene_token TEXT,
    scene_name TEXT,
    num_frames INTEGER NOT NULL CHECK(num_frames > 0),
    num_usable INTEGER NOT NULL CHECK(num_usable >= 0 AND num_usable <= num_frames),
    longest_usable_run INTEGER NOT NULL CHECK(longest_usable_run >= 0 AND longest_usable_run <= num_usable),
    hz INTEGER NOT NULL CHECK(hz IN (2, 20)),
    l REAL NOT NULL CHECK(l > 0),
    w REAL NOT NULL CHECK(w > 0),
    h REAL NOT NULL CHECK(h > 0),
    speed_mean_mps REAL,
    path_length_m REAL,
    duration_s REAL,
    range_min REAL,
    range_max REAL,
    r2_key TEXT NOT NULL UNIQUE,
    file_size INTEGER NOT NULL CHECK(file_size > 0),
    point_count INTEGER NOT NULL CHECK(point_count > 0),
    point_dimension INTEGER NOT NULL DEFAULT 5 CHECK(point_dimension = 5),
    point_schema_json TEXT NOT NULL DEFAULT '["x","y","z","intensity","ring"]',
    coordinate_system TEXT NOT NULL DEFAULT 'object_local_z_up' CHECK(coordinate_system = 'object_local_z_up'),
    visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('public','private')),
    status TEXT NOT NULL DEFAULT 'processing' CHECK(status IN ('processing','ready','failed','disabled')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (file_size = point_count * point_dimension * 4)
);

-- One row per frame of a track, including frames that are not usable (0 points) so a track never has holes.
CREATE TABLE IF NOT EXISTS object_bank_track_samples (
    track_id TEXT NOT NULL REFERENCES object_bank_tracks(id) ON DELETE CASCADE,
    frame_idx INTEGER NOT NULL CHECK(frame_idx >= 0),
    timestamp_us INTEGER NOT NULL,
    sample_data_token TEXT,
    annotation_token TEXT,                        -- NULL for interpolated (sweep) frames
    interpolated INTEGER NOT NULL DEFAULT 0 CHECK(interpolated IN (0, 1)),
    -- Box in the source LIDAR_TOP frame of this sample (metres, radians).
    cx REAL NOT NULL,
    cy REAL NOT NULL,
    cz REAL NOT NULL,
    yaw REAL NOT NULL,
    range_xy REAL NOT NULL CHECK(range_xy >= 0),
    view_angle REAL NOT NULL,                     -- wrap(yaw - atan2(cy, cx)), (-pi, pi]
    elevation REAL NOT NULL,                      -- atan2(cz, range_xy)
    vx REAL,                                      -- velocity in the source LIDAR_TOP frame (m/s)
    vy REAL,
    num_points INTEGER NOT NULL CHECK(num_points >= 0),   -- points inside the exact box
    nusc_visibility INTEGER CHECK(nusc_visibility BETWEEN 0 AND 4),
    usable INTEGER NOT NULL CHECK(usable IN (0, 1)),
    point_offset INTEGER NOT NULL CHECK(point_offset >= 0),
    point_count INTEGER NOT NULL CHECK(point_count >= 0), -- points stored (box + crop margin)
    PRIMARY KEY (track_id, frame_idx),
    CHECK (usable = 1 OR point_count = 0)
);

CREATE INDEX IF NOT EXISTS idx_obt_class ON object_bank_tracks(vn_class, status);
CREATE INDEX IF NOT EXISTS idx_obt_visibility ON object_bank_tracks(visibility, status);
CREATE INDEX IF NOT EXISTS idx_obt_version ON object_bank_tracks(bank_version);
CREATE INDEX IF NOT EXISTS idx_obt_instance ON object_bank_tracks(instance_token);
CREATE INDEX IF NOT EXISTS idx_obts_view ON object_bank_track_samples(usable, range_xy, view_angle);
