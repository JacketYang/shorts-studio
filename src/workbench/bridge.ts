import type {
  EndingType,
  HookStyle,
  RenderRecord,
  SpecRecord,
  TitlePattern,
  VideoRecord,
  VideoSpec,
  WorkbenchRecipeMeta,
} from '../domain/types.ts';
import type { VideoSpec as WorkbenchSpec } from './engine/types.ts';
import { SONGS } from './catalog/songs.ts';
import { clampTempoScale } from './engine/presets.ts';
import { THEMES } from './engine/util.ts';
import { buildScene } from './scenes/index.ts';
import type { RemoteWorkbenchMatch } from './reconcile.ts';

export interface WorkbenchEnqueueItem {
  id: string;
  baseId: string;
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
  durationSec: number;
}

export interface WorkbenchChannelStatus {
  inChannel: boolean;
  status: 'available' | 'spec_ready' | 'in_review' | 'rejected' | 'scheduled' | 'published';
  specId: string | null;
  renderId: string | null;
  videoId: string | null;
  scheduledAt: string | null;
  mediaReady: boolean;
  mediaExt: 'mp4' | 'webm' | null;
  mediaBytes: number | null;
  remoteMatch?: RemoteWorkbenchMatch | null;
}

const ENGINE_TO_TEMPLATE: Record<string, string> = {
  hop: 'melody-bounce',
  rain: 'melody-bounce',
  ring: 'melody-bounce',
  multiply: 'melody-bounce',
  canon: 'melody-bounce',
  plinko: 'ball-sort',
  sorting: 'ball-sort',
  sortrace: 'ball-sort',
  rps: 'ball-sort',
  pendwave: 'pendulum-wave',
  orbits: 'orbit-sync',
  chladni: 'pendulum-wave',
  gravity: 'orbit-sync',
  polyrhythm: 'orbit-sync',
  torus3d: 'orbit-sync',
  escape: 'ball-sort',
  chamfer: 'ball-sort',
};

const DEFAULT_ENGINE_VOICE: Record<string, string> = {
  hop: 'marimba',
  rain: 'celesta',
  ring: 'kalimba',
  multiply: 'rhodes',
  canon: 'marimba',
  plinko: 'marimba',
  sorting: 'blip',
  sortrace: 'blip',
  pendwave: 'kalimba',
  orbits: 'celesta',
  pi: 'click',
  rps: 'marimba',
  chladni: 'celesta',
  gravity: 'rhodes',
  polyrhythm: 'marimba',
  torus3d: 'celesta',
  spiro: 'kalimba',
  lissa: 'rhodes',
  epicycle: 'celesta',
  times: 'celesta',
  phyllo: 'pizzicato',
  dpend: 'rhodes',
  lorenz: 'kalimba',
  galton: 'tick',
  race: 'celesta',
  sieve: 'marimba',
  escape: 'pingpong',
  chamfer: 'marimba',
};

const CANONICAL_SONG_ID: Record<string, string> = {
  canon: 'pd:canon-in-d',
  ode: 'pd:ode-to-joy',
  elise: 'pd:fur-elise',
};

function asObj(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' ? (val as Record<string, unknown>) : {};
}

function resolvePaletteFamily(
  themeIdx: number,
  explicit?: 'neon' | 'pastel' | 'mono' | 'warm' | 'cool'
): 'neon' | 'pastel' | 'mono' | 'warm' | 'cool' {
  if (explicit) return explicit;
  const th = THEMES[((themeIdx % THEMES.length) + THEMES.length) % THEMES.length];
  if (th.style === 'paper' || th.style === 'bauhaus') return 'pastel';
  if (th.style === 'blueprint' || th.style === 'oscilloscope') return 'cool';
  if (th.style === 'editorial') return 'warm';
  return 'neon';
}

export function extractInstrument(item: WorkbenchEnqueueItem): string {
  const p = asObj(item.params);
  if (typeof p.voice === 'string' && p.voice.trim()) return p.voice.trim();
  return DEFAULT_ENGINE_VOICE[item.engine] ?? 'marimba';
}

export function extractMusicPiece(item: WorkbenchEnqueueItem): string {
  const p = asObj(item.params);
  const song = asObj(p.song);
  const transpose = typeof p.transpose === 'number' && p.transpose !== 0 ? `:t${p.transpose}` : '';
  if (typeof song.id === 'string' && song.id.trim()) {
    const rawId = song.id.trim();
    const base = CANONICAL_SONG_ID[rawId] ?? `wb:song:${rawId}`;
    return `${base}${transpose}`;
  }
  const scaleIdx = typeof p.scale === 'number' ? p.scale : 0;
  const voice = extractInstrument(item);
  return `wb:scale-${scaleIdx}-${voice}`;
}

function extractArena(item: WorkbenchEnqueueItem): string {
  const p = asObj(item.params);
  const th = THEMES[((item.theme % THEMES.length) + THEMES.length) % THEMES.length];
  let layout = item.category;
  if (item.engine === 'hop' && typeof p.layout === 'string') layout = p.layout;
  else if (item.engine === 'plinko' && typeof p.pegLayout === 'string') layout = p.pegLayout;
  else if ((item.engine === 'sorting' || item.engine === 'pendwave') && typeof p.view === 'string') layout = p.view;
  else if (item.engine === 'sortrace') layout = `${String(p.leftAlgo ?? 'bubble')}-vs-${String(p.rightAlgo ?? 'quick')}`;
  else if (item.engine === 'canon') layout = `${String(p.preset ?? 'pachelbel')}-${p.voices ?? 3}v`;
  else if (item.engine === 'rps') layout = `arena-${(Number(p.perFaction ?? 25) || 25) * 3}`;
  else if (item.engine === 'ring') layout = `k${p.k ?? 3}m${p.m ?? 7}`;
  else if (item.engine === 'multiply') layout = Number(p.gravity ?? 0) > 0 ? 'gravity' : 'zero-g';
  else if ((item.engine === 'spiro' || item.engine === 'phyllo' || item.engine === 'race' || item.engine === 'dpend') && typeof p.mode === 'string') layout = p.mode;
  else if (item.engine === 'epicycle' && typeof p.shape === 'string') layout = p.shape;
  else if (item.engine === 'gravity' && typeof p.preset === 'string') layout = p.preset;
  else if (item.engine === 'chladni') layout = `plate-${Array.isArray(p.modes) ? p.modes.length : 4}m`;
  else if (item.engine === 'polyrhythm') layout = `mandala-${Array.isArray(p.ratios) ? p.ratios.length : 6}r`;
  else if (item.engine === 'torus3d') layout = `knot-${Array.isArray(p.pq) ? p.pq.join('x') : `${p.p ?? 3}x${p.q ?? 5}`}`;
  else if (item.engine === 'escape') layout = `escape-${p.rings ?? 5}r`;
  else if (item.engine === 'chamfer') layout = `chamfer-${p.startSides ?? 3}-to-${p.targetSides ?? 360}`;
  return `${layout}@${th.style}-${th.isLight ? 'light' : 'dark'}`;
}

function extractRule(item: WorkbenchEnqueueItem): string {
  const p = asObj(item.params);
  switch (item.engine) {
    case 'hop':
      return p.rounds ? `speedup-${p.rounds}r-t${p.target ?? 23}` : `hop-${String(p.layout ?? 'flat')}`;
    case 'rain':
      return `rain-t${p.transpose ?? 0}`;
    case 'ring':
      return `star-${p.k ?? 3}-${p.m ?? 7}-d${Math.round(Number(p.drift ?? 0) * 1000)}`;
    case 'multiply':
      return `g${p.gravity ?? 0}-cap${p.cap ?? 70}`;
    case 'canon':
      return `canon-${String(p.preset ?? 'pachelbel')}-v${p.voices ?? 3}`;
    case 'plinko':
      return `bins${p.bins ?? 4}-b${p.balls ?? 16}-${String(p.pegLayout ?? 'stagger')}`;
    case 'sorting':
      return `${String(p.algo ?? 'quick')}-${String(p.view ?? 'bars')}-n${p.n ?? 64}`;
    case 'sortrace':
      return `${String(p.leftAlgo ?? 'bubble')}-vs-${String(p.rightAlgo ?? 'quick')}-n${p.n ?? 36}`;
    case 'pendwave':
      return `n${p.n ?? 20}-T${p.T ?? 22}-K${p.K ?? 15}-${String(p.view ?? 'rails')}${p.loopFade ? '-mk2' : ''}`;
    case 'orbits':
      return `n${p.n ?? 14}-T${p.T ?? 22}-K${p.K ?? 3}-${p.connect ? 'link' : 'free'}`;
    case 'pi':
      return `digits-${p.digits ?? 2}`;
    case 'rps':
      return `rps-n${(Number(p.perFaction ?? 25) || 25) * 3}`;
    case 'chladni':
      return `chladni-g${p.grains ?? 1100}-${Array.isArray(p.modes) ? p.modes.length : 4}stages`;
    case 'gravity':
      return `gravity-${String(p.preset ?? 'figure8')}`;
    case 'polyrhythm':
      return `poly-${Array.isArray(p.ratios) ? p.ratios.join('-') : '3-4-5-6-7-8'}-T${p.T ?? 22}`;
    case 'torus3d':
      return `torus-${Array.isArray(p.pq) ? p.pq.join('-') : `${p.p ?? 3}-${p.q ?? 5}`}-b${p.beads ?? 6}`;
    case 'spiro':
      return p.mode === 'rose' ? `rose-${p.n ?? 3}-${p.dn ?? 1}` : `hypo-${p.R ?? 7}-${p.r ?? 2}`;
    case 'lissa':
      return `ratio-${p.a ?? 3}-${p.b ?? 2}-L${p.layers ?? 2}`;
    case 'epicycle':
      return `shape-${String(p.shape ?? 'heart')}-t${p.terms ?? 70}`;
    case 'times':
      return `n${p.n ?? 200}-k${p.k1 ?? 10}${p.loop ? '-loop' : ''}`;
    case 'phyllo':
      return `${String(p.mode ?? 'grow')}-n${p.n ?? 1400}`;
    case 'dpend':
      return `n${p.n ?? 40}-${String(p.mode ?? 'lines')}`;
    case 'lorenz':
      return `n${p.n ?? 10}-s${item.seed % 97}`;
    case 'galton':
      return `r${p.rows ?? 12}-b${p.balls ?? 250}`;
    case 'race':
      return `${String(p.mode ?? 'brachi')}-n${p.n ?? (Array.isArray(p.curves) ? p.curves.length : 4)}`;
    case 'sieve':
      return `n${p.n ?? 100}-c${p.cols ?? 10}`;
    case 'escape':
      return `escape-${p.rings ?? 5}r-${String(p.ballSkin ?? 'classic')}`;
    case 'chamfer':
      return `chamfer-${p.startSides ?? 3}-to-${p.targetSides ?? 360}`;
    default:
      return `seed-${item.seed}`;
  }
}

function inferTitlePattern(title: string): TitlePattern {
  const t = title.trim();
  if (t.endsWith('?') || t.includes('? ') || /^(?:how|why|can|what|which|when|who)\b/i.test(t)) return 'question';
  if (/^[\d]+|\b\d+\s+(?:marbles|spheres|pendulums|orbits|rotating|ramps|trials|points|tempo|release|bouncing)/i.test(t)) {
    return 'number-contrast';
  }
  if (/test|compare|guess|race|count|spot|vs\.?/i.test(t)) return 'challenge';
  if (t.includes('…') || t.includes('...')) return 'ellipsis';
  return 'statement';
}

function inferHookStyle(item: WorkbenchEnqueueItem): HookStyle {
  const text = `${item.title} ${item.hook}`.toLowerCase();
  if (item.engine === 'pendwave' || item.engine === 'orbits' || item.engine === 'polyrhythm' || /\bt\s*=|\d+s\b|seconds/.test(text)) {
    return 'countdown';
  }
  if (
    item.engine === 'multiply' ||
    item.engine === 'canon' ||
    item.engine === 'chladni' ||
    item.engine === 'escape' ||
    item.engine === 'chamfer' ||
    (item.engine === 'hop' && Boolean(asObj(item.params).rounds)) ||
    /speedup|acceleration|compress|climb|cascade|faster|speeds up|[34]×|3 voices|hz/.test(text)
  ) {
    return 'escalation';
  }
  if (item.engine === 'race' || item.engine === 'pi' || item.engine === 'sortrace' || /beats|wins|zero|errors|tie|vs\b/.test(text)) {
    return 'contrast';
  }
  if (item.engine === 'rps' || item.engine === 'gravity' || text.includes('?') || /predict|guess|pick|ratio|survives/.test(text)) {
    return 'prediction';
  }
  return 'mystery';
}

function inferEnding(engine: string): EndingType {
  if (['pi', 'plinko', 'sorting', 'sortrace', 'rps', 'race', 'sieve', 'galton', 'epicycle', 'chladni'].includes(engine)) return 'reveal';
  if (['dpend', 'lorenz', 'gravity'].includes(engine)) return 'cut';
  return 'loop';
}

function buildFirstComment(item: WorkbenchEnqueueItem): string {
  const p = asObj(item.params);
  const songObj = asObj(p.song);
  const songName = typeof songObj.name === 'string' && songObj.name.trim() ? songObj.name.trim() : null;
  const voice = extractInstrument(item);
  const dur = item.durationSec || (typeof p.T === 'number' ? p.T : 25);
  const pickBySeed = (options: string[]) => options[item.seed % options.length];

  switch (item.engine) {
    case 'hop':
      if (p.rounds) {
        const rounds = Math.max(2, Number(p.rounds) || 3);
        const prevRound = Math.max(1, rounds - 1);
        const roundList = Array.from({ length: rounds }, (_, idx) => idx + 1).join(', ');
        return pickBySeed([
          `Did your brain keep up on Round ${rounds} of ${songName ?? 'this tune'}, or did Round ${prevRound} break you?`,
          `Which round sounded the cleanest on ${voice} — Round ${roundList}?`,
          `If we add a Round ${rounds + 1} at 2× speed for ${songName ?? 'this melody'}, what piece should go next?`,
        ]);
      }
      return pickBySeed([
        `How many seconds did it take you to recognize ${songName ?? 'this melody'} on ${voice}?`,
        `Would ${songName ?? 'this piece'} hit harder on marimba or bell? Drop your vote below.`,
        `Which note jump looked the most impossible under gravity?`,
      ]);
    case 'rain':
      return pickBySeed([
        `Did you spot the tallest ball before it dropped into the chord of ${songName ?? 'this piece'}?`,
        `Guess the tune by timestamp — when did ${songName ?? 'the melody'} click for you?`,
        `Should the next falling-notes episode use ${voice} or try glass celesta?`,
      ]);
    case 'ring':
      return pickBySeed([
        `Did you watch the ball, or did you watch the ${p.k ?? 3}-point star close inside the ring?`,
        `How early did you recognize ${songName ?? 'this song'} from the ring bounces alone?`,
        `Should we try an 11-point star or speed up the ${voice} tempo next?`,
      ]);
    case 'multiply':
      return pickBySeed([
        `At what second did the swarm of balls stop sounding calm and go full storm on ${voice}?`,
        `Pick one: 1 solo ball or 64 clones playing ${songName ?? 'this piece'}?`,
        `Should the next splitting-balls video keep zero gravity or turn gravity ON?`,
      ]);
    case 'pendwave':
      return pickBySeed([
        `Did the ${Math.round((Number(p.T ?? dur) / 2) * 10) / 10}s criss-cross or the ${p.T ?? dur}s full snap hit harder?`,
        `Try tracking just ONE pendulum all the way to ${p.T ?? dur}s — did it fool your eyes?`,
        `Next up: 40 pendulums for 30s, or 15 pendulums twice as fast? Vote A or B.`,
      ]);
    case 'orbits':
      return pickBySeed([
        `Which second had the cleanest star pattern before all ${p.n ?? 14} orbits snapped straight at ${p.T ?? dur}s?`,
        `Should we double the planet count to ${(Number(p.n ?? 14) || 14) * 2} or add connecting chord lines next?`,
        `Listening with headphones or phone speaker? The ${voice} crossings pan across each ring.`,
      ]);
    case 'plinko':
      return pickBySeed([
        `Did you bet on the first color finishing cleanly, or did a last-second bounce throw you off?`,
        `What's more satisfying here: 30 small marbles or 12 fast heavy drops?`,
        `Pick your favorite color lane — did it fill up first or last?`,
      ]);
    case 'canon':
      return pickBySeed([
        `Notice how one single melody transforms the instant Voice 2 and Voice 3 layer on top?`,
        `Put headphones on — Voice 1 pans left, Voice 2 sits center, Voice 3 enters on the right.`,
        `Which canon next: Frère Jacques in 4 parts or Bach's Two-Part Invention?`,
      ]);
    case 'sortrace': {
      const lAlgo = String(p.leftAlgo ?? 'bubble').toUpperCase();
      const rAlgo = String(p.rightAlgo ?? 'quick').toUpperCase();
      return pickBySeed([
        `Did you predict how huge the speed gap between ${lAlgo} and ${rAlgo} actually is?`,
        `Vote for next week's matchup: Insertion vs Merge, or Heap vs Selection?`,
        `Headphones pick up both sorts simultaneously — ${lAlgo} in left ear, ${rAlgo} in right.`,
      ]);
    }
    case 'rps':
      return pickBySeed([
        `Who did you back at 0:02 — Rock, Paper, or Scissors? And how early did they flip?`,
        `Wild how a tiny 2-agent lead cascades into total sweep. Run 150 agents next?`,
        `Try tracking just ONE survivor from 0:00 until the whole arena flips.`,
      ]);
    case 'sorting': {
      const algoName = typeof p.algo === 'string' ? p.algo.toUpperCase() : 'THIS';
      return pickBySeed([
        `${algoName} Sort vs Quick Sort — which sound triggers your brain better?`,
        `Rate that final rainbow verification sweep out of 10.`,
        `Should we race Bubble Sort against Merge Sort side-by-side next?`,
      ]);
    }
    case 'pi':
      return pickBySeed([
        `Did you expect the wall bounces to stop right at ${['3', '31', '314', '3,141'][Number(p.digits ?? 2)] ?? '314'}?`,
        `Should we try the 1,000,000 kg block next for 3,141 collisions?`,
        `Zero π constants were typed in — pure bounce math. What other math trick should we visualize?`,
      ]);
    case 'race':
      return pickBySeed([
        `Be honest: did you pick the straight line before the balls dropped?`,
        `Steeper dive beats shorter distance every time. What track shape should we add next?`,
        `Wait — did all those balls actually hit the bottom at the exact same millisecond?`,
      ]);
    case 'dpend':
    case 'lorenz':
      return pickBySeed([
        `Which second did your eyes lose the group synchrony and chaos take over?`,
        `Try picking ONE color trail at 0:01 and see where it ends up by ${dur}s.`,
        `Should we zoom closer to the split moment or run 2× more trails next?`,
      ]);
    case 'spiro':
    case 'epicycle':
    case 'times':
    case 'lissa':
      return pickBySeed([
        `How early did you guess the final shape before the trace closed?`,
        `Which multiplier/ratio frame looked prettiest halfway through?`,
        `Drop a shape or musical chord ratio you want drawn with pure circles next.`,
      ]);
    case 'phyllo':
      return pickBySeed([
        `Did you spot the exact angle where the sunflower spirals suddenly locked into place?`,
        `Crazy how 0.2° difference breaks the whole pattern. What other nature pattern should we code next?`,
        `Count the spiral arms going clockwise vs counter-clockwise — hint: both are Fibonacci numbers.`,
      ]);
    case 'chladni':
      return pickBySeed([
        `Which resonant frequency drew the sharpest geometric web on the Chladni sand plate?`,
        `Wild watching 1,100 grains flee vibrating peaks and settle purely on silent nodal lines.`,
        `Should the next Chladni plate test higher eigenmodes (7,11) or slower frequency sweeps?`,
      ]);
    case 'gravity':
      return pickBySeed([
        `Which close-encounter slingshot whip almost flung a body clear out of the system?`,
        `Impossible-looking figure-8 balance with zero pre-drawn paths — pure Newton gravity.`,
        `Should we simulate a 4-body Lagrange dance or a rogue black hole flyby next?`,
      ]);
    case 'polyrhythm':
      return pickBySeed([
        `Could you count the overlapping ${Array.isArray(p.ratios) ? p.ratios.join(':') : '3:4:5:6:7:8'} polyrhythm beats before the final unison lock?`,
        `Wear headphones for this one — each ring voice pans cleanly from left to right on impact.`,
        `Which polyrhythm stack sounds tighter: consecutive integers or Fibonacci ratios?`,
      ]);
    case 'torus3d':
      return pickBySeed([
        `Did you trace just ONE glowing bead all the way around the 3D torus knot loop?`,
        `Try a (5,8) or (7,11) torus knot next on celesta? Drop your favorite winding numbers below.`,
        `Notice how the foreground strand crosses smoothly in front while depth fades the back loops.`,
      ]);
    case 'escape':
      return pickBySeed([
        `Which ring had the nastiest near-miss before the final shatter? Drop the timestamp below 👇`,
        `Should the next escape challenge use 7 rings, faster spin, or a billiard ball instead?`,
        `Count how many bounces it took to break Ring #1 vs the final ring — speed climbs fast!`,
      ]);
    case 'chamfer':
      return pickBySeed([
        `At how many sides did it start looking like a real wheel to you — 14, 28, or 57?`,
        `Wait… so is a circle actually just a polygon with 360+ corners? Drop your take below.`,
        `Look at all those shaved corners piling up behind it — which bounce felt the smoothest?`,
      ]);
    default:
      return pickBySeed([
        `What second caught your eye the most — the midpoint pattern or the final lock?`,
        `Should the next variation run faster or pack 2× more elements?`,
        `Tried this on headphones yet? Every hit pans stereo left-to-right across the screen.`,
      ]);
  }
}

export function toWorkbenchEnqueueItem(spec: WorkbenchSpec, durationSec: number): WorkbenchEnqueueItem {
  return {
    id: spec.id,
    baseId: spec.id.split('~')[0],
    engine: spec.engine,
    params: spec.params,
    seed: spec.seed,
    theme: spec.theme,
    category: spec.category,
    catLabel: spec.catLabel,
    title: spec.title,
    hook: spec.hook,
    description: spec.description,
    tags: spec.tags,
    filename: spec.filename,
    durationSec: Math.max(5, Math.min(180, Math.round(durationSec) || 25)),
  };
}

export function workbenchItemToStudioSpec(
  item: WorkbenchEnqueueItem,
  channelSlug: string,
  paletteFamily?: 'neon' | 'pastel' | 'mono' | 'warm' | 'cool'
): VideoSpec {
  const safeKey = `wb-${item.id.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`.slice(0, 72);
  const template = ENGINE_TO_TEMPLATE[item.engine] ?? 'melody-bounce';
  const duration = Math.max(10, Math.min(60, Math.round(item.durationSec) || 25));
  const cleanTitle = item.title.replace(/#\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 100) || `Workbench ${item.engine} Simulation`;
  const cleanHook = (item.hook || cleanTitle).trim().slice(0, 80);

  const th = THEMES[((item.theme % THEMES.length) + THEMES.length) % THEMES.length];
  const resolvedPalette = resolvePaletteFamily(item.theme, paletteFamily);
  const instrument = extractInstrument(item);
  const musicPiece = extractMusicPiece(item);
  const arena = extractArena(item);
  const rule = extractRule(item);
  const hookStyle = inferHookStyle(item);
  const titlePattern = inferTitlePattern(cleanTitle);
  const ending = inferEnding(item.engine);
  const p = asObj(item.params);
  const transpose = typeof p.transpose === 'number' ? p.transpose : 0;
  const tempoScale = typeof p.tempoScale === 'number' && Number.isFinite(p.tempoScale) ? Math.max(0.5, Math.min(2.5, p.tempoScale)) : 1;
  const effectiveTempoBpm = Math.max(40, Math.min(240, Math.round(108 * tempoScale)));

  return {
    schema: 'videospec/1',
    spec_key: safeKey,
    channel_slug: channelSlug,
    concept: {
      working_title: cleanTitle,
      hook_line: cleanHook,
      hook_style: hookStyle,
      payoff: `${item.catLabel} (${item.engine} / ${th.name}) acoustic-visual simulation`,
      emotion: hookStyle === 'contrast' || hookStyle === 'prediction' ? 'curious' : 'awe',
      series: null,
      novelty_notes: `Workbench ${item.engine} on ${th.name} (${arena}) with ${instrument} (${musicPiece})`,
      twist: `${rule} progression voiced by ${instrument}`,
    },
    format: {
      aspect: '9:16',
      width: 1080,
      height: 1920,
      fps: 30,
      duration_sec: duration,
      loop: { enabled: ending === 'loop', mode: 'audio-return' },
    },
    scene: {
      template,
      template_version: '^1.0',
      seed: item.seed,
      style: {
        palette: {
          family: resolvedPalette,
          colors: th.accent.slice(0, 4),
        },
        background: { type: 'gradient', colors: th.bg },
        trail: { enabled: true, length_frames: 16, fade: 0.85 },
        fx: { level: th.isLight ? 1 : 2 },
      },
      arc: {
        preset: 'ramp',
        climax_at: 0.85,
        hook_peek: true,
      },
      params: {
        workbench_engine: item.engine,
        workbench_params: item.params,
        workbench_theme: item.theme,
        workbench_category: item.category,
        workbench_cat_label: item.catLabel,
        workbench_hook: cleanHook,
        workbench_filename: item.filename,
      },
    },
    timeline: [
      {
        t: 0,
        dur: 2.0,
        type: 'text',
        role: 'hook',
        text: cleanHook,
        position: 'top-safe',
        style: th.isLight ? 'clean-dark-ink' : 'bold-white-shadow',
      },
    ],
    audio: {
      mode: 'sim-driven',
      music: {
        melody_ref: { source: 'library', id: musicPiece },
        transpose,
        tempo_bpm: effectiveTempoBpm,
        instrument,
        note_mapping: 'per_collision',
        wrap: 'loop',
        reverb: p.echo === false ? 0 : 0.12,
      },
      mix: { target_lufs: -14, true_peak_db: -1 },
    },
    publish: {
      title: cleanTitle,
      description: item.description,
      tags: item.tags.slice(0, 15),
      category_id: '28',
      made_for_kids: false,
      contains_synthetic_media: false,
      default_language: 'en',
      first_comment: buildFirstComment(item),
      schedule: { mode: 'auto', window_local: ['17:00', '22:00'] },
    },
    axes: {
      mechanic: item.engine,
      arena,
      rule,
      music_piece: musicPiece,
      hook_style: hookStyle,
      title_pattern: titlePattern,
      ending,
      palette_family: resolvedPalette,
      instrument,
    },
    provenance: {
      generator: {
        kind: 'bot',
        model: `workbench:${item.engine}`,
        prompt_version: 'video-workbench-2',
      },
      created_at: new Date().toISOString(),
    },
  };
}

export function matchWorkbenchChannelStatus(
  workbenchId: string,
  baseId: string,
  specs: SpecRecord[],
  renders: RenderRecord[],
  videos: VideoRecord[],
  remoteMatch?: RemoteWorkbenchMatch | null
): WorkbenchChannelStatus {
  const exactKey = `wb-${workbenchId.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`.slice(0, 72);
  const spec =
    specs.find((s) => s.workbench_id === workbenchId || s.spec.spec_key === exactKey) ??
    specs.find((s) => s.workbench_id?.split('~')[0] === baseId);

  if (!spec) {
    return {
      inChannel: false,
      status: remoteMatch ? 'published' : 'available',
      specId: null,
      renderId: null,
      videoId: null,
      scheduledAt: null,
      mediaReady: false,
      mediaExt: null,
      mediaBytes: null,
      remoteMatch: remoteMatch ?? null,
    };
  }

  const render = renders.find((r) => r.spec_id === spec.id) ?? null;
  const video = videos.find((v) => v.spec_id === spec.id && v.state !== 'withdrawn') ?? null;

  let status: WorkbenchChannelStatus['status'] = 'in_review';
  if (
    video?.state === 'published' ||
    spec.status === 'published' ||
    spec.status === 'measured' ||
    remoteMatch
  ) {
    status = 'published';
  } else if (video && video.state !== 'withdrawn') {
    status = 'scheduled';
  } else if (
    spec.status === 'spec_ready' ||
    spec.status === 'idea' ||
    spec.status === 'queued' ||
    spec.status === 'rendering'
  ) {
    status = 'spec_ready';
  } else if (spec.status === 'rejected' || spec.status === 'qa_failed') {
    status = 'rejected';
  } else if (spec.status === 'scheduled' || spec.status === 'approved') {
    status = 'scheduled';
  } else {
    status = 'in_review';
  }

  return {
    inChannel: true,
    status,
    specId: spec.id,
    renderId: render?.id ?? null,
    videoId: video?.id ?? null,
    scheduledAt: video?.scheduled_at ?? null,
    mediaReady: Boolean(render?.media_ready),
    mediaExt: render?.media_ext ?? null,
    mediaBytes: render?.media_bytes ?? null,
    remoteMatch: remoteMatch ?? null,
  };
}

export const WORKBENCH_ENGINE_LABELS: Record<string, string> = {
  hop: '旋律跳跃球 (Hop)',
  rain: '音符雨阵琴键 (Rain)',
  ring: '圆环弹奏多边形 (Ring)',
  multiply: '裂变共振琴球 (Multiply)',
  canon: '卡农复调拆解 (Canon)',
  plinko: '高尔顿彩色分拣机 (Plinko)',
  sorting: '排序算法可视化之声 (Sorting)',
  sortrace: '双算法排序竞速 (Sort Race)',
  pendwave: '谐波钟摆共振波 (Pendulum Wave)',
  orbits: '行星轨道相位合奏 (Orbits)',
  pi: '弹性碰撞计算圆周率 (Pi)',
  rps: '石头剪刀布吞噬生态 (RPS Arena)',
  chladni: '克拉尼驻波共振沙盘 (Chladni)',
  gravity: '三体引力弹弓舞蹈 (N-Body Gravity)',
  polyrhythm: '欧几里得多节奏曼陀罗 (Polyrhythm)',
  torus3d: '3D 环面纽结空间流 (Torus Knot 3D)',
  spiro: '万花尺几何繁花 (Spirograph)',
  lissa: '利萨如和谐波曲线 (Lissajous)',
  epicycle: '傅里叶本轮叠画 (Epicycle)',
  times: '模乘心形丝网表 (Times Table)',
  phyllo: '黄金角向日葵螺旋 (Phyllotaxis)',
  dpend: '双摆混沌轨迹光影 (Double Pendulum)',
  lorenz: '洛伦兹奇异吸引子 (Lorenz)',
  galton: '高尔顿钉板正态分布 (Galton)',
  race: '随机物理赛道竞速 (Race)',
  sieve: '埃拉托色尼质数筛音画 (Prime Sieve)',
  escape: '多层旋转破环逃生 (Ring Escape)',
  chamfer: '切角变圆滚动演化 (Corner-Cut to Circle)',
};

export function workbenchMetaToWorkbenchSpec(
  meta: WorkbenchRecipeMeta,
  title: string,
  description: string,
  tags: string[]
): WorkbenchSpec {
  return {
    id: meta.id,
    engine: meta.engine,
    params: meta.params,
    seed: meta.seed,
    theme: meta.theme,
    category: meta.category,
    catLabel: meta.cat_label,
    title,
    hook: meta.hook,
    description,
    tags,
    filename: meta.filename,
  };
}

export function extractWorkbenchMetaFromSpec(spec: VideoSpec): WorkbenchRecipeMeta | null {
  const params = spec.scene.params as Record<string, unknown> | undefined;
  const engine = typeof params?.workbench_engine === 'string' ? params.workbench_engine : null;
  if (!engine) return null;
  const rawTheme = typeof params?.workbench_theme === 'number' && Number.isFinite(params.workbench_theme)
    ? Math.trunc(params.workbench_theme)
    : 0;
  const rawCategory = typeof params?.workbench_category === 'string' && params.workbench_category.trim()
    ? params.workbench_category.trim()
    : (spec.axes.arena || 'music');
  const rawCatLabel = typeof params?.workbench_cat_label === 'string' && params.workbench_cat_label.trim()
    ? params.workbench_cat_label.trim()
    : (WORKBENCH_ENGINE_LABELS[engine] ?? engine);
  const rawHook = typeof params?.workbench_hook === 'string' && params.workbench_hook.trim()
    ? params.workbench_hook.trim()
    : (spec.concept.hook_line || spec.publish.title);
  const rawFilename = typeof params?.workbench_filename === 'string' && params.workbench_filename.trim()
    ? params.workbench_filename.trim()
    : spec.spec_key;
  return {
    id: spec.spec_key,
    base_id: spec.spec_key,
    engine,
    params: params?.workbench_params ?? {},
    seed: spec.scene.seed,
    theme: ((rawTheme % THEMES.length) + THEMES.length) % THEMES.length,
    category: rawCategory,
    cat_label: rawCatLabel,
    hook: rawHook,
    filename: rawFilename,
    duration_sec: spec.format.duration_sec,
  };
}

const HIGH_IMPACT_ENGINES = new Set([
  'hop',
  'rain',
  'ring',
  'multiply',
  'canon',
  'pendwave',
  'orbits',
  'plinko',
  'sorting',
  'sortrace',
  'spiro',
  'epicycle',
  'times',
  'dpend',
  'lorenz',
  'pi',
  'rps',
  'race',
  'chladni',
  'gravity',
  'polyrhythm',
  'torus3d',
  'escape',
  'chamfer',
]);

const HIGH_ENERGY_SONGS = [
  'mountain',
  'turkish',
  'carol',
  'beethoven5',
  'canon',
  'elise',
  'prelude',
  'ode',
  'nachtmusik',
  'saints',
] as const;

const PUNCHY_VOICES = ['marimba', 'celesta', 'kalimba', 'bell', 'pizzicato', 'rhodes', 'pluck'] as const;
// Prioritize vivid dark themes (Warm Obsidian, Blueprint, Phosphor Scope, Velvet) + punchy Bauhaus/Paper
const HIGH_IMPACT_THEMES = [4, 1, 3, 7, 2, 0] as const;

function resolveWorkbenchSongId(musicPiece: string, songChoice: unknown, seed: number, step: number): string {
  if (typeof songChoice === 'string' && songChoice.trim()) {
    const clean = songChoice.trim().toLowerCase();
    const direct = SONGS.find((s) => s.id === clean || s.name.toLowerCase() === clean);
    if (direct) return direct.id;
  }
  const lower = musicPiece.toLowerCase();
  const byToken =
    SONGS.find((s) => lower.includes(s.id)) ??
    (lower.includes('canon') ? SONGS.find((s) => s.id === 'canon') : undefined) ??
    (lower.includes('ode') ? SONGS.find((s) => s.id === 'ode') : undefined) ??
    (lower.includes('elise') ? SONGS.find((s) => s.id === 'elise') : undefined) ??
    (lower.includes('mountain') ? SONGS.find((s) => s.id === 'mountain') : undefined) ??
    (lower.includes('turkish') ? SONGS.find((s) => s.id === 'turkish') : undefined) ??
    (lower.includes('carol') ? SONGS.find((s) => s.id === 'carol') : undefined) ??
    (lower.includes('beethoven') ? SONGS.find((s) => s.id === 'beethoven5') : undefined);
  if (byToken) return byToken.id;
  return HIGH_ENERGY_SONGS[(Math.abs(seed) + step) % HIGH_ENERGY_SONGS.length];
}

export interface WorkbenchDraftBinding {
  engine: string;
  params: Record<string, unknown>;
  themeIndex: number;
  category: string;
  catLabel: string;
  paletteFamily: 'neon' | 'pastel' | 'mono' | 'warm' | 'cool';
  paletteColors: string[];
  bgColors: [string, string];
  instrument: string;
  tempoBpm: number;
  durationSec: number;
  melodyRefId: string;
}

export function buildWorkbenchBindingForDraft(opts: {
  mechanic: string;
  arena: string;
  rule: string;
  musicPiece: string;
  durationSec: number;
  seed: number;
  step: number;
  hookLine: string;
  title: string;
  specKey: string;
  engineChoice?: unknown;
  songChoice?: unknown;
  voiceChoice?: unknown;
  tempoScaleChoice?: unknown;
  themeIndexChoice?: unknown;
}): WorkbenchDraftBinding {
  const step = Math.max(0, opts.step);
  const sIdx = Math.abs(opts.seed + step);

  // 1. Engine selection: honor valid AI choice, else vary dynamically by mechanic/arena/rule/step
  const rawEngine = typeof opts.engineChoice === 'string' ? opts.engineChoice.trim().toLowerCase() : '';
  let engine = HIGH_IMPACT_ENGINES.has(rawEngine) ? rawEngine : '';
  if (!engine) {
    if (opts.mechanic === 'pendulum-wave') {
      engine = 'pendwave';
    } else if (opts.mechanic === 'orbit-sync') {
      engine = 'orbits';
    } else if (opts.mechanic === 'ball-sort') {
      engine = step % 2 === 1 ? 'sorting' : 'plinko';
    } else {
      const r = `${opts.arena} ${opts.rule}`.toLowerCase();
      if (/split|multiply|grow|swarm/.test(r)) {
        engine = step % 3 === 1 ? 'rain' : 'multiply';
      } else if (/speed|accel|ramp|climb/.test(r)) {
        engine = 'hop';
      } else if (/circle|polygon|star|ring/.test(r)) {
        engine = step % 2 === 0 ? 'ring' : 'multiply';
      } else {
        const cycle = ['multiply', 'rain', 'hop', 'ring'] as const;
        engine = cycle[step % cycle.length];
      }
    }
  }

  // 2. Song, voice, tempo, theme
  const songId = resolveWorkbenchSongId(opts.musicPiece, opts.songChoice, opts.seed, step);
  const rawVoice = typeof opts.voiceChoice === 'string' ? opts.voiceChoice.trim().toLowerCase() : '';
  const voice = (PUNCHY_VOICES as readonly string[]).includes(rawVoice)
    ? rawVoice
    : PUNCHY_VOICES[sIdx % PUNCHY_VOICES.length];

  const defaultTempo = ['pendwave', 'orbits', 'dpend', 'lorenz'].includes(engine)
    ? 1.08 + (step % 3) * 0.06
    : 1.16 + (step % 3) * 0.08;
  const tempoScale = clampTempoScale(
    typeof opts.tempoScaleChoice === 'number' && Number.isFinite(opts.tempoScaleChoice)
      ? Math.max(0.9, Math.min(1.65, opts.tempoScaleChoice))
      : defaultTempo
  );

  const rawThemeIdx =
    typeof opts.themeIndexChoice === 'number' && Number.isFinite(opts.themeIndexChoice)
      ? Math.trunc(opts.themeIndexChoice)
      : HIGH_IMPACT_THEMES[sIdx % HIGH_IMPACT_THEMES.length];
  const themeIndex = ((rawThemeIdx % THEMES.length) + THEMES.length) % THEMES.length;
  const th = THEMES[themeIndex];
  const transpose = step % 3 === 1 ? 2 : step % 3 === 2 ? -2 : 0;
  const scaleIdx = (sIdx * 3) % 8;

  // 3. Build rich Workbench engine parameters
  let wbParams: Record<string, unknown>;
  let category = 'music';
  switch (engine) {
    case 'hop':
      wbParams = {
        song: songId,
        rounds: 3,
        speedup: 0.74,
        target: 23,
        layout: (['stairs', 'arc', 'wave'] as const)[step % 3],
        voice,
        tempoScale,
        echo: true,
        transpose,
      };
      break;
    case 'rain':
      wbParams = {
        song: songId,
        target: 21.5,
        fall: 0.66,
        voice,
        tempoScale,
        echo: true,
        transpose,
      };
      break;
    case 'ring':
      wbParams = {
        song: songId,
        target: 21.5,
        k: [3, 4, 5, 7][step % 4],
        m: [7, 9, 11, 12][step % 4],
        drift: 0.015,
        voice,
        tempoScale,
        echo: true,
        transpose,
      };
      break;
    case 'multiply':
      wbParams = {
        song: songId,
        duration: 22,
        cap: 72,
        gravity: step % 2 === 0 ? 480 : 0,
        speed: 700,
        ballR: 18,
        voice,
        tempoScale,
        echo: true,
        transpose,
      };
      break;
    case 'pendwave':
      category = 'phys';
      wbParams = {
        n: 16 + (step % 3) * 4,
        T: 20,
        K: 14,
        view: step % 2 === 0 ? 'wave' : 'rails',
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'orbits':
      category = 'phys';
      wbParams = {
        n: 12 + (step % 3) * 2,
        T: 20,
        K: 3,
        connect: true,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'plinko':
      category = 'sort';
      wbParams = {
        balls: 18 + (step % 3) * 4,
        bins: 4,
        gap: 0.42,
        rows: 7,
        pegLayout: (['stagger', 'diamond', 'funnel', 'grid'] as const)[step % 4],
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'sorting':
      category = 'algo';
      wbParams = {
        algo: (['quick', 'merge', 'heap', 'radix', 'shell'] as const)[step % 5],
        view: step % 2 === 0 ? 'bars' : 'dots',
        n: 64,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'spiro':
      category = 'math';
      wbParams = {
        mode: 'hypo',
        R: 7 + (step % 4),
        r: 2 + (step % 3),
        d: 0.85,
        dur: 21,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'epicycle':
      category = 'math';
      wbParams = {
        shape: (['heart', 'star', 'butterfly', 'clover'] as const)[step % 4],
        terms: 70,
        dur: 21,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'dpend':
      category = 'phys';
      wbParams = {
        n: 40,
        mode: step % 2 === 0 ? 'lines' : 'tips',
        dur: 21,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'lorenz':
      category = 'math';
      wbParams = {
        n: 12,
        dur: 21,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'pi':
      category = 'math';
      wbParams = { digits: 2, voice: 'click', tempoScale: 1.05, echo: true };
      break;
    case 'canon':
      category = 'music';
      wbParams = {
        preset: step % 3 === 2 ? 'frere' : 'pachelbel',
        voices: step % 2 === 0 ? 3 : 4,
        beatSec: 0.58,
        tempoScale,
        echo: true,
      };
      break;
    case 'sortrace':
      category = 'algo';
      wbParams = {
        leftAlgo: (['bubble', 'insertion', 'selection', 'cocktail'] as const)[step % 4],
        rightAlgo: (['quick', 'merge', 'heap', 'radix'] as const)[step % 4],
        n: 36,
        dur: 28,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: false,
      };
      break;
    case 'rps':
      category = 'phys';
      wbParams = {
        perFaction: 25,
        dur: 28,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'race':
      category = 'phys';
      wbParams = { mode: 'brachi', n: 5, scale: scaleIdx, voice, tempoScale, echo: true };
      break;
    case 'chladni':
      category = 'phys';
      wbParams = {
        modes: [[2, 3, 1, 1], [3, 5, 1, -1], [4, 7, 1, 1], [5, 8, 1, -1]],
        freqs: [220, 329.63, 440, 587.33],
        grains: 1100,
        dur: 24,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'gravity':
      category = 'phys';
      wbParams = {
        preset: (['figure8', 'slingshot', 'lagrange', 'pythagorean'] as const)[step % 4],
        dur: 24,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'polyrhythm':
      category = 'phys';
      wbParams = {
        ratios: step % 2 === 0 ? [3, 4, 5, 6, 7, 8] : [2, 3, 5, 8, 13],
        T: 22,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    case 'torus3d':
      category = 'math';
      wbParams = {
        pq: step % 2 === 0 ? [3, 5] : [4, 7],
        beads: 7,
        dur: 23,
        scale: scaleIdx,
        voice,
        tempoScale,
        echo: true,
      };
      break;
    default:
      wbParams = {
        song: songId,
        duration: 22,
        cap: 72,
        gravity: 480,
        speed: 700,
        ballR: 18,
        voice,
        tempoScale,
        echo: true,
        transpose,
      };
      break;
  }

  let effectiveDuration = Math.min(34, Math.max(12, Math.round(opts.durationSec) || 21));
  try {
    const built = buildScene({
      id: opts.specKey,
      engine,
      params: wbParams,
      seed: opts.seed,
      theme: themeIndex,
      category,
      catLabel: WORKBENCH_ENGINE_LABELS[engine] ?? engine,
      title: opts.title,
      hook: opts.hookLine,
      description: opts.title,
      tags: [],
      filename: opts.specKey,
    });
    effectiveDuration = Math.min(34, Math.max(12, Math.round(built.duration)));
  } catch {
    // Keep safe duration fallback
  }

  const melodyRefId = CANONICAL_SONG_ID[songId] ?? opts.musicPiece;

  return {
    engine,
    params: wbParams,
    themeIndex,
    category,
    catLabel: WORKBENCH_ENGINE_LABELS[engine] ?? engine,
    paletteFamily: resolvePaletteFamily(themeIndex),
    paletteColors: th.accent.slice(0, 4),
    bgColors: th.bg,
    instrument: voice,
    tempoBpm: Math.max(60, Math.min(220, Math.round(112 * tempoScale))),
    durationSec: effectiveDuration,
    melodyRefId,
  };
}
