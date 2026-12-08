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
  /** Track mode: same id on every frame the object spans (CVAT-style track). Absent = single-frame shape. */
  track_id?: string;
  /** Track mode: true where the annotator placed / edited the box, false where it is interpolated. */
  keyframe?: boolean;
  /** CVAT "outside": the object is not in this frame (e.g. a track that has left the scene). Not exported as an object to training formats. */
  outside?: boolean;
  /** CVAT "occluded": the object is partly hidden by something in front of it. */
  occluded?: boolean;
  /** Custom attributes defined per label (Dataset > Label classes), CVAT-style: name -> value (string, as in CVAT). */
  attributes?: Record<string, string>;
  /** Inserted from the real-object bank: id of the bank object whose points this box carries. */
  bank_id?: string;
  /** Inserted object used left/right mirrored (its second real view angle). */
  mirror?: boolean;
  /** Ground speed (m/s), measured from a track's neighbouring frames; drives tyre spray. */
  speed?: number;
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
    sample_token?: string;
  };
}

export type ColorMode = 'cinema' | 'physics' | 'intensity' | 'height';
export type DetectorView = 'compare' | 'e5' | 'e0' | 'e0_missed' | 'gt' | 'annotate' | 'none';
export type CameraPreset = 'ego3d' | 'bev' | 'orbit' | 'flythrough';
export type AppRoute = 'landing' | 'studio' | 'video' | 'login' | 'register';
export type StudioTool = 'orbit' | 'place_motorbike' | 'place_pedestrian' | 'place_car' | 'draw_box';

export interface PhysicsControls {
  rainMmH: number;
  wetRoadLevel: number;
  enableSpray: boolean;
  enableOcclusion: boolean;
}
