"""Unit tests for the LiDAR physics core (python_pipeline/physics_engine.py).

Run from the repository root:  python -m pytest tests -q
Each test builds a small synthetic scan (a flat road plus a wall), so no dataset download is needed.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python_pipeline"))

from physics_engine import (  # noqa: E402
    WeatherParams,
    estimate_ground_mask,
    insert_objects_with_occlusion,
    simulate_tropical_rain,
)

SENSOR_Z = -1.8  # road height under a roof-mounted sensor, metres


def make_scene(seed: int = 0) -> np.ndarray:
    """Road points on z = SENSOR_Z out to 60 m, plus a vertical wall 30 m ahead."""
    rng = np.random.default_rng(seed)
    road = np.column_stack([
        rng.uniform(-60, 60, 20000),
        rng.uniform(-60, 60, 20000),
        SENSOR_Z + rng.normal(0, 0.02, 20000),
        rng.uniform(0.2, 0.6, 20000),
    ])
    wall = np.column_stack([
        np.full(4000, 30.0),
        rng.uniform(-10, 10, 4000),
        rng.uniform(SENSOR_Z, 1.0, 4000),
        rng.uniform(0.3, 0.8, 4000),
    ])
    return np.vstack([road, wall]).astype(np.float32)


def labels_for(points: np.ndarray) -> np.ndarray:
    ground, _ = estimate_ground_mask(points)
    return np.where(ground, 1, 0).astype(np.int8)


# ---------------------------------------------------------------- ground segmentation

def test_ground_mask_finds_the_road_not_the_wall():
    pts = make_scene()
    ground, ground_z = estimate_ground_mask(pts)
    road, wall = ground[:20000], ground[20000:]
    assert road.mean() > 0.95, "most road points must be classified as ground"
    assert wall[pts[20000:, 2] > SENSOR_Z + 0.5].mean() < 0.05, "wall points above 0.5 m are not ground"
    assert np.allclose(np.median(ground_z[:20000]), SENSOR_Z, atol=0.1)


# ---------------------------------------------------------------- rain simulation

def test_clear_weather_is_identity():
    pts = make_scene()
    out, lbl = simulate_tropical_rain(pts, [], labels_for(pts), WeatherParams(rain_rate_mm_h=0.0, wet_road_level=0.0))
    assert np.array_equal(out, pts)
    assert len(lbl) == len(pts)


def test_rain_is_deterministic_for_a_seed():
    pts = make_scene()
    lbl = labels_for(pts)
    a, la = simulate_tropical_rain(pts, [], lbl, WeatherParams(rain_rate_mm_h=35, seed=7))
    b, lb = simulate_tropical_rain(pts, [], lbl, WeatherParams(rain_rate_mm_h=35, seed=7))
    assert np.array_equal(a, b) and np.array_equal(la, lb)


def test_heavier_rain_removes_more_real_points():
    pts = make_scene()
    lbl = labels_for(pts)
    kept = []
    for rate in (5, 35, 55):
        out, out_lbl = simulate_tropical_rain(pts, [], lbl, WeatherParams(rain_rate_mm_h=rate, wet_road_level=0.9))
        kept.append(int(np.isin(out_lbl, (0, 1)).sum()))
    assert kept[0] > kept[1] > kept[2], f"surviving real points must fall as rain grows: {kept}"


def test_backscatter_noise_stays_near_the_sensor():
    pts = make_scene()
    out, out_lbl = simulate_tropical_rain(pts, [], labels_for(pts), WeatherParams(rain_rate_mm_h=55))
    noise = out[out_lbl == 3]
    assert len(noise) > 0, "heavy rain must add backscatter points"
    rng = np.linalg.norm(noise[:, :3], axis=1)
    assert rng.max() <= 24.5 and rng.min() >= 1.0, "backscatter is a near-field effect (1.2 to 24 m)"


def test_intensity_stays_in_unit_range():
    pts = make_scene()
    out, _ = simulate_tropical_rain(pts, [], labels_for(pts), WeatherParams(rain_rate_mm_h=55, wet_road_level=1.0))
    assert out[:, 3].min() >= 0.0 and out[:, 3].max() <= 1.0


def test_tyre_spray_appears_only_for_vehicles_on_wet_road():
    pts = make_scene()
    car = {"id": "c1", "class": "car", "cx": 12.0, "cy": 0.0, "cz": SENSOR_Z + 0.8, "dx": 4.5, "dy": 1.9, "dz": 1.6, "yaw": 0.0}
    ped = dict(car, id="p1", **{"class": "pedestrian"})
    _, wet_car = simulate_tropical_rain(pts, [car], labels_for(pts), WeatherParams(rain_rate_mm_h=35, wet_road_level=0.9))
    _, dry_car = simulate_tropical_rain(pts, [car], labels_for(pts), WeatherParams(rain_rate_mm_h=35, wet_road_level=0.1))
    _, wet_ped = simulate_tropical_rain(pts, [ped], labels_for(pts), WeatherParams(rain_rate_mm_h=35, wet_road_level=0.9))
    assert (wet_car == 4).sum() > 0
    assert (dry_car == 4).sum() == 0
    assert (wet_ped == 4).sum() == 0


# ---------------------------------------------------------------- object insertion and occlusion

def motorbike_points(cx: float, cy: float) -> tuple[np.ndarray, dict]:
    rng = np.random.default_rng(3)
    p = np.column_stack([
        cx + rng.uniform(-0.9, 0.9, 600),
        cy + rng.uniform(-0.35, 0.35, 600),
        SENSOR_Z + rng.uniform(0.0, 1.4, 600),
        rng.uniform(0.3, 0.9, 600),
    ]).astype(np.float32)
    box = {"id": "m1", "class": "motorbike", "cx": cx, "cy": cy, "cz": SENSOR_Z + 0.7,
           "dx": 1.8, "dy": 0.7, "dz": 1.4, "yaw": 0.0}
    return p, box


def test_inserted_object_gets_a_label_box_and_points():
    pts = make_scene()
    obj = motorbike_points(15.0, 0.0)
    merged, boxes, lbl = insert_objects_with_occlusion(pts, [], [obj])
    assert any(b["class"] == "motorbike" for b in boxes), "inserted object must ship its 3D box"
    assert (lbl == 2).sum() > 0, "inserted object must keep visible points"


def test_inserted_object_hides_the_wall_behind_it():
    pts = make_scene()
    obj = motorbike_points(15.0, 0.0)
    merged, _, lbl = insert_objects_with_occlusion(pts, [], [obj])

    def wall_patch(cloud, labels):
        sel = (labels != 2) & (np.abs(cloud[:, 0] - 30.0) < 0.2) & (np.abs(cloud[:, 1]) < 0.4) & (cloud[:, 2] > SENSOR_Z + 0.3) & (cloud[:, 2] < SENSOR_Z + 1.2)
        return int(sel.sum())

    before = wall_patch(pts, labels_for(pts))
    after = wall_patch(merged, lbl)
    assert before > 0
    assert after < before * 0.5, f"Z-buffer must remove wall points in the motorbike's shadow ({before} -> {after})"


@pytest.mark.parametrize("rate", [0, 15, 35, 55])
def test_output_shape_is_n_by_4_float32(rate):
    pts = make_scene()
    out, lbl = simulate_tropical_rain(pts, [], labels_for(pts), WeatherParams(rain_rate_mm_h=rate))
    assert out.ndim == 2 and out.shape[1] == 4 and out.dtype == np.float32
    assert len(out) == len(lbl)
