/** Y-up, metres, rotations in degrees (XYZ Euler order). */
export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

export type Geometry =
  | { type: 'box'; width: number; height: number; depth: number; bevel?: number }
  | { type: 'sphere'; radius: number }
  | { type: 'cylinder'; radiusTop: number; radiusBottom: number; height: number; segments?: number }
  | { type: 'cone'; radius: number; height: number; segments?: number }
  | { type: 'torus'; radius: number; tube: number }
  | { type: 'plane'; width: number; depth: number }
  | { type: 'extrude'; points: Vec2[]; holes?: Vec2[][]; depth: number; bevel?: number }
  | { type: 'lathe'; points: Vec2[]; segments?: number }
  /** Produced by boolean operations and scans. Flat vertex and index arrays; colors are sRGB bytes per vertex. */
  | { type: 'mesh'; positions: number[]; indices: number[]; colors?: number[] };

export interface Material {
  color: string;
  metalness: number;
  roughness: number;
  opacity: number;
  emissive: string;
}

export interface SceneObject {
  id: string;
  name: string;
  geometry: Geometry;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  material: Material;
  visible: boolean;
}

export interface Environment {
  background: string;
  ambientIntensity: number;
  sunIntensity: number;
  sunColor: string;
  /** Direction the light comes from, relative to the origin. */
  sunPosition: Vec3;
}

export interface SceneDoc {
  rev: number;
  objects: SceneObject[];
  environment: Environment;
}

export interface Activity {
  at: number;
  tool: string;
  summary: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: number;
  /** How many photos came with it. The photos themselves are not kept in the document. */
  photos?: number;
  /** User messages are always 'done'. */
  state: 'running' | 'done' | 'stopped' | 'error';
}

/** Messages only ever flow server -> viewer. A viewer has nothing it can send. */
export type ServerMessage =
  | { type: 'snapshot'; doc: SceneDoc; activity: Activity[]; aiActiveAt: number | null; chat: ChatMessage[] }
  /** A new message, or the new content of the one with the same id. */
  | { type: 'chat'; message: ChatMessage }
  | { type: 'patch'; patch: ScenePatch; activity: Activity }
  | { type: 'ai'; at: number };

export interface ScenePatch {
  baseRev: number;
  rev: number;
  upsert: SceneObject[];
  remove: string[];
  /** Full id order, so that viewers list objects the way the server does. */
  order: string[];
  environment?: Environment;
}

export const DEFAULT_MATERIAL: Material = {
  color: '#b8bcc4',
  metalness: 0,
  roughness: 0.7,
  opacity: 1,
  emissive: '#000000',
};

export const DEFAULT_ENVIRONMENT: Environment = {
  background: '#1b1e25',
  ambientIntensity: 1.2,
  sunIntensity: 2.5,
  sunColor: '#ffffff',
  sunPosition: [5, 10, 7],
};

export const emptyScene = (): SceneDoc => ({
  rev: 0,
  objects: [],
  environment: DEFAULT_ENVIRONMENT,
});
