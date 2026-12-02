export interface Box3D {
  id: string;
  class: 'car' | 'motorbike' | 'pedestrian' | string;
  cx: number;
  cy: number;
  cz: number;
  dx: number;
  dy: number;
  dz: number;
  yaw: number;
  source?: string;
  score?: number;
  false_positive?: boolean;
}

export interface WeatherParams {
  rain_rate_mm_h: number;
  wet_road_level: number;
  enable_spray: boolean;
  sensor_max_range: number;
  seed: number;
}

export interface SceneManifest {
  scene_id: string;
  binary_file: string;
  num_points: number;
  weather: WeatherParams;
  gt_boxes: Box3D[];
  pred_e0: Box3D[];
  pred_e5: Box3D[];
  metadata: {
    title?: string;
    location?: string;
    note?: string;
  };
}

export interface SceneIndexItem {
  scene_id: string;
  title: string;
  rain_rate_mm_h: number;
  wet_road_level: number;
  num_points: number;
  gt_count: number;
  e0_detected: number;
  e0_fp: number;
  e5_detected: number;
}

export type ColorMode = 'physics' | 'intensity' | 'height';
export type DetectorView = 'compare' | 'e5' | 'e0' | 'gt';
export type CameraPreset = 'ego3d' | 'bev' | 'orbit';
