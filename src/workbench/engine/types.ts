export const W = 1080;
export const H = 1920;

export type Voice =
  | 'piano'
  | 'harp'
  | 'musicbox'
  | 'marimba'
  | 'bell'
  | 'pluck'
  | 'click'
  | 'blip'
  | 'thud'
  | 'pad'
  | 'tick'
  | 'kalimba'
  | 'celesta'
  | 'rhodes'
  | 'pizzicato'
  | 'billiard'
  | 'tennis'
  | 'pingpong';

export type BallSkin = 'classic' | 'billiard' | 'tennis' | 'pingpong' | 'marble';

export type StageStyle = 'paper' | 'bauhaus' | 'blueprint' | 'oscilloscope' | 'editorial' | 'concert';

export interface AudioEvent {
  t: number;
  f: number;
  v?: number;
  voice: Voice;
  d?: number;
  pan?: number;
}

export interface Theme {
  name: string;
  labelZh: string;
  style: StageStyle;
  isLight: boolean;
  bg: [string, string];
  accent: string[];
  ink: string;
  subInk: string;
  accentInk: string;
  muted: string;
  grid: string;
  successInk: string;
}

export type Ctx = CanvasRenderingContext2D;

export interface Scene {
  duration: number;
  audio: AudioEvent[];
  echo?: boolean;
  hideHudBar?: boolean;
  hideHook?: boolean;
  seamlessLoop?: boolean;
  draw: (ctx: Ctx, t: number) => void;
}

export interface LayoutSpec {
  w: number;
  h: number;
  kind: 'portrait' | 'landscape';
}

export const PORTRAIT_LAYOUT: LayoutSpec = { w: W, h: H, kind: 'portrait' };
export const LANDSCAPE_LAYOUT: LayoutSpec = { w: 1920, h: 1080, kind: 'landscape' };

export interface BuildCtx {
  rng: () => number;
  theme: Theme;
  seed: number;
  layout?: LayoutSpec;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Builder = (c: BuildCtx, p: any) => Scene;

export interface VideoSpec {
  id: string;
  engine: string;
  params: unknown;
  seed: number;
  theme: number;
  category: string;
  catLabel: string;
  title: string;
  hook: string;
  description: string;
  tags: string[];
  filename: string;
}
