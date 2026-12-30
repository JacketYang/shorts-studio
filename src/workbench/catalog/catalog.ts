import type { VideoSpec, Voice } from '../engine/types.ts';
import { SONGS } from './songs.ts';
import { ALGOS } from '../scenes/sorting.ts';

export interface Recipe {
  id: string;
  category: string;
  catLabel: string;
  engine: string;
  spec: (v: number) => VideoSpec;
}

export const CATEGORIES: { id: string; label: string }[] = [
  { id: 'music', label: '🎵 旋律·球体奏乐' },
  { id: 'sort', label: '🌈 小球分拣' },
  { id: 'algo', label: '🔊 排序算法之声' },
  { id: 'phys', label: '⚛️ 物理现象' },
  { id: 'math', label: '📐 数学图形' },
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
const pick = <T,>(a: readonly T[], v: number): T => a[((v % a.length) + a.length) % a.length];
const fill = (s: string, m: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(m[k] ?? ''));
function hashStr(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

interface Def {
  id: string;
  engine: string;
  cat: string;
  params: (v: number) => unknown;
  vars?: Record<string, string | number>;
  titles: string[];
  hooks: string[];
  intro: string[];
  detail: string;
  extra?: string;
  tags: string[];
  hash: string;
  theme?: number;
}

const VOICES: readonly Voice[] = ['marimba', 'kalimba', 'celesta', 'rhodes', 'bell', 'pizzicato', 'pluck'];
const TRANSPOSES: readonly number[] = [0, 2, -2, 5, -5, 7, -3, 4];
const LAYOUTS = ['flat', 'stairs', 'arc', 'wave'] as const;
const PEG_LAYOUTS = ['grid', 'stagger', 'funnel', 'diamond'] as const;

const VOICE_LABELS: Record<Voice, string> = {
  marimba: 'wooden marimba',
  kalimba: 'thumb kalimba',
  celesta: 'glass celesta',
  rhodes: 'electric Rhodes piano',
  bell: 'tubular chime bell',
  pizzicato: 'plucked string pizzicato',
  pluck: 'warm acoustic pluck',
  click: 'crisp percussive click',
  blip: 'clean sine pulse',
  thud: 'low resonant strike',
  pad: 'warm harmonic pad',
  tick: 'chronometer tick',
  billiard: 'billiard ball clack',
  pingpong: 'ping-pong bounce',
  tennis: 'tennis court thump',
};

const SCALE_LABELS = [
  'C major pentatonic',
  'Dorian mode',
  'Lydian bright mode',
  'Natural minor',
  'Whole-tone harmonic',
  'Hirajoshi Japanese pentatonic',
  'Mixolydian mode',
  'Blues hexatonic',
] as const;

const BASE_TAGS = ['simulation', 'physics engine', 'synthesized audio', 'procedural art'];

const FOOTERS = [
  'Simulated with custom code (no real footage) — 60 fps deterministic physics and real-time stereo audio.',
  'Simulated with custom code, no real footage. Headphones reveal the stereo left-to-right soundstage.',
  'Procedural simulation written in custom TypeScript & WebAudio synthesis (no real-world footage).',
  'Computed directly from governing math with synthesized chimes — simulated with custom code, no real footage.',
];

function def(d: Def): Recipe {
  const label = CATEGORIES.find((c) => c.id === d.cat)!.label;
  const salt = hashStr(d.id);
  return {
    id: d.id,
    category: d.cat,
    catLabel: label,
    engine: d.engine,
    spec(v: number): VideoSpec {
      const pObj = d.params(v) as Record<string, unknown>;
      const voice = (typeof pObj?.voice === 'string' ? pObj.voice : 'marimba') as Voice;
      const scaleIdx = typeof pObj?.scale === 'number' ? pObj.scale : 0;
      const vars: Record<string, string | number> = {
        ...(d.vars ?? {}),
        voice: VOICE_LABELS[voice] ?? voice,
        scale: SCALE_LABELS[scaleIdx % SCALE_LABELS.length],
      };

      let title = fill(pick(d.titles, v + salt), vars).replace(/#\S+/g, '').replace(/\s+/g, ' ').trim();
      if (title.length > 96) title = title.slice(0, 95).trimEnd();
      const hook = fill(pick(d.hooks, v + (salt >> 3)), vars).replace(/#\S+/g, '').replace(/\s+/g, ' ').trim();
      const footer = FOOTERS[(salt + v) % FOOTERS.length];

      const desc = [
        fill(pick(d.intro, v + (salt >> 6)), vars),
        '',
        fill(d.detail, vars),
        d.extra ? fill(d.extra, vars) : '',
        footer,
        '',
        d.hash,
      ]
        .filter((l, i, a) => !(l === '' && a[i - 1] === ''))
        .join('\n');

      return {
        id: v === 0 ? d.id : `${d.id}~${v}`,
        engine: d.engine,
        params: pObj,
        seed: (salt + v * 7919) >>> 0,
        theme: ((d.theme ?? salt % 8) + v * 3) % 8,
        category: d.cat,
        catLabel: label,
        title,
        hook,
        description: desc,
        tags: [...new Set([...d.tags, voice, ...BASE_TAGS])],
        filename: slug(d.id) + (v ? `-v${v + 1}` : ''),
      };
    },
  };
}

const RING_SHAPES: [number, number][] = [
  [2, 5],
  [3, 7],
  [2, 7],
  [3, 8],
  [5, 12],
  [4, 9],
  [2, 9],
  [3, 10],
  [5, 11],
  [7, 16],
];

function musicRecipes(): Recipe[] {
  const out: Recipe[] = [];
  SONGS.forEach((song, i) => {
    const s = song.name;
    const vars = { s };
    const mel = `Piece: ${s} (public-domain score arranged for {voice}).`;
    const tagsM = ['melody', 'bouncing ball', 'classical music', s.toLowerCase()];

    out.push(
      def({
        id: `hop-${song.id}`,
        engine: 'hop',
        cat: 'music',
        vars,
        theme: i,
        params: (v) => ({
          song,
          layout: LAYOUTS[(i + v) % 4],
          voice: VOICES[(i + v) % VOICES.length],
          transpose: v === 0 && i % 5 === 0 ? 0 : TRANSPOSES[(i + v) % TRANSPOSES.length],
        }),
        titles: [
          'Gravity Plays {s} on a Bouncing {voice} 🎶',
          'Can One Bouncing Ball Play {s} Perfectly?',
          'Every Bounce Hits the Exact Beat of {s}',
          'One Ball, Zero Cuts: {s} on {voice}',
          'Name {s} Before Bounce #8 on {voice}',
          'Watch Gravity Perform {s} Note by Note',
        ],
        hooks: [
          'Name this tune fast',
          'Gravity sets the beat',
          'Every bounce is real',
          '1 ball, 0 cuts',
        ],
        intro: [
          'A single ball leaps between tuned bars under pure gravity, hitting every note of {s} on {voice}.',
          'Jump heights are solved from the sheet music so each landing locks cleanly onto the beat of {s}.',
          'No hand-tuned keyframes: gravity alone sets the spacing and rhythm of {s} on {voice}.',
        ],
        detail:
          'Vertical gravity pulls the striker onto each pitch bar at exact beat timestamps derived from the score.',
        extra: mel,
        tags: [...tagsM, 'xylophone'],
        hash: '#kineticmusic #acoustics #sounddesign',
      })
    );

    out.push(
      def({
        id: `rain-${song.id}`,
        engine: 'rain',
        cat: 'music',
        vars,
        theme: i + 2,
        params: (v) => ({
          song,
          voice: VOICES[(i + 2 + v) % VOICES.length],
          transpose: TRANSPOSES[(i + 1 + v) % TRANSPOSES.length],
        }),
        titles: [
          'Falling Spheres Play {s} Live on {voice} 🎹',
          'Dropped From Different Heights to Play {s}',
          'How Falling Balls Sync Every Chord of {s}',
          'Freefall Choir: {s} Played by Dropping Spheres',
          'Every Drop Height Equals One Note of {s}',
          'Can Falling Gravity Hit Every Chord of {s}?',
        ],
        hooks: [
          'Every drop hits a chord',
          'Heights match the beat',
          'Freefall plays every chord',
          'Watch the chord drops',
        ],
        intro: [
          'Spheres released from exact heights hit the keys together to play {s} on {voice}.',
          'Higher drops take longer to fall so harmonies and bass notes land right on time.',
          'Every chord of {s} emerges naturally from parallel freefall timing.',
        ],
        detail:
          'Release altitudes are back-solved from each note timestamp so strikes align without quantized drift.',
        extra: mel,
        tags: [...tagsM, 'keyboard', 'falling spheres'],
        hash: '#polyphony #gravitymusic #synthesizer',
      })
    );

    if (i % 2 === 0) {
      const [k, m] = RING_SHAPES[(i >> 1) % RING_SHAPES.length];
      out.push(
        def({
          id: `ring-${song.id}`,
          engine: 'ring',
          cat: 'music',
          vars: { s, k, m },
          theme: i + 4,
          params: (v) => ({
            song,
            k,
            m,
            drift: [0, 0.015, 0.028, 0.04][(v + i) % 4],
            voice: VOICES[(i + 3 + v) % VOICES.length],
            transpose: TRANSPOSES[(i + 2 + v) % TRANSPOSES.length],
          }),
          titles: [
            'One Bouncing Ball Draws a {k}-Star Playing {s} ✨',
            'Why {k}/{m} Bounces Sound Like {s} on {voice}',
            'Trapped Inside a Ring: {s} Weaves a {k}-Point Star',
            'Watch {s} Spin Into a {k}/{m} Star Pattern',
            'Ring Bounces Turn {s} Into Pure Symmetry',
          ],
          hooks: [
            'Traces a {k}-point star',
            'Bouncing inside a ring',
            '{k}/{m} star plays music',
            'Watch the star close',
          ],
          intro: [
            'Each bounce off the ring wall plays the next note of {s} on {voice} while weaving a {k}/{m} star.',
            'Simple reflection angles lock the rhythm of {s} into a spinning star pattern.',
          ],
          detail: `Fixed angular deflection of 2π·${k}/${m} forms closed star envelopes synchronized with the melody.`,
          extra: mel,
          tags: [...tagsM, 'geometry', 'polygon'],
          hash: '#geometricart #acoustics #harmonicmotion',
        })
      );
    } else {
      out.push(
        def({
          id: `accel-${song.id}`,
          engine: 'hop',
          cat: 'music',
          vars: { s, n: 3 },
          theme: i + 5,
          params: (v) => ({
            song,
            layout: LAYOUTS[(i + v + 1) % 4],
            rounds: 3,
            speedup: 0.74,
            target: 23,
            voice: VOICES[(i + 4 + v) % VOICES.length],
            transpose: TRANSPOSES[(i + 3 + v) % TRANSPOSES.length],
          }),
          titles: [
            '{s} Gets Faster Every Round (3× Speedup) ⚡',
            'Can You Follow {s} as It Speeds Up 3 Times?',
            'Each Pass Shrinks {s} by 26% Until It Blurs',
            '3 Rounds of {s}: Slow Start to Hyper-Speed ({voice})',
            'Watch the Ball Outrun {s} in {n} Fast Rounds',
          ],
          hooks: [
            'Faster every single round',
            'Round 3 goes hyper-speed',
            '26% faster each loop',
            'Can your ears keep up?',
          ],
          intro: [
            '{s} repeats across {n} accelerating rounds, shrinking every step by 26% on {voice}.',
            'Starts calm and clear, then compresses into a rapid-fire blur by round {n}.',
          ],
          detail:
            'Geometric time scaling preserves relative rhythmic ratios across all three accelerating cycles.',
          extra: mel,
          tags: [...tagsM, 'tempo', 'acceleration'],
          hash: '#tempocompression #rhythm #kineticmusic',
        })
      );
    }

    if (i % 2 === 1 || i % 3 === 0) {
      out.push(
        def({
          id: `multiply-${song.id}`,
          engine: 'multiply',
          cat: 'music',
          vars,
          theme: i + 6,
          params: (v) => ({
            song,
            gravity: (i + v) % 2 ? 0 : 1250,
            cap: [64, 72, 56, 84][(i + v) % 4],
            duration: 22,
            voice: VOICES[(i + 5 + v) % VOICES.length],
            transpose: TRANSPOSES[(i + 4 + v) % TRANSPOSES.length],
          }),
          titles: [
            '1 Ball Splits Every Bounce to Play {s} 🎶',
            'Watch 1 Emitter Multiply Into a Choir of {s}',
            'Every Wall Hit Doubles the Balls Playing {s}',
            'From 1 Quiet Pulse to a Storm of {s} ({voice})',
            'How Many Balls Can Fit Before {s} Ends?',
          ],
          hooks: [
            'Every bounce splits in 2',
            '1 ball becomes a swarm',
            'Watch the swarm build',
            'Doubling on every hit',
          ],
          intro: [
            'Starting from a single ball, every bounce spawns a clone to turn {s} into a shimmering {voice} swarm.',
            'Collision counts climb fast while advancing note by note through {s}.',
          ],
          detail:
            'New voices inherit mirrored velocity vectors so rhythmic accents cluster into shimmering chords.',
          extra: mel,
          tags: [...tagsM, 'particle cascade', 'polyphony'],
          hash: '#particlephysics #polyphony #sounddesign',
        })
      );
    }
  });

  // Polyphonic Canon Explainers (D3)
  const canonConfigs: Array<{ id: string; preset: 'pachelbel' | 'frere'; voices: number; label: string; titles: string[]; hooks: string[] }> = [
    {
      id: 'canon-pachelbel-3v',
      preset: 'pachelbel',
      voices: 3,
      label: 'Canon in D (3-Voice)',
      titles: [
        'How 1 Melody Becomes 3 Voices (Canon in D Explained)',
        'Same 8 Notes, Delayed by 8 Beats: Watch Canon in D Lock',
        'Why Canon in D Works With Only One Repeating Melody',
      ],
      hooks: [
        '1 melody · 3 voices',
        'Same notes, 8 beats apart',
        'Watch voice 3 lock in',
      ],
    },
    {
      id: 'canon-pachelbel-4v',
      preset: 'pachelbel',
      voices: 4,
      label: 'Canon in D (4-Voice)',
      titles: [
        '4 Voices Stack From 1 Single Line in Canon in D',
        'Every 8 Beats Adds Another Layer to Canon in D',
      ],
      hooks: [
        '4-layer canon stack',
        'One line plays 4 parts',
      ],
    },
    {
      id: 'canon-frere-jacques-3v',
      preset: 'frere',
      voices: 3,
      label: '3-Part Round Canon',
      titles: [
        'Why a 3-Voice Musical Round Never Clashes on Beat',
        'Watch 3 Delayed Voices Interlock Over One Ground Bass',
      ],
      hooks: [
        '3 voices from 1 tune',
        'Watch harmony stack live',
      ],
    },
  ];
  canonConfigs.forEach((cc, ci) => {
    out.push(
      def({
        id: cc.id,
        engine: 'canon',
        cat: 'music',
        vars: { s: cc.label, voices: cc.voices },
        theme: [4, 7, 1][ci % 3],
        params: () => ({
          preset: cc.preset,
          voices: cc.voices,
          beatSec: 0.58,
          voice: 'marimba',
        }),
        titles: cc.titles,
        hooks: cc.hooks,
        intro: [
          `One repeating ground bass anchors ${cc.voices} delayed entries of the exact same melody in ${cc.label}.`,
          `Notice how voices pan across left, center, and right as harmonies stack cleanly.`,
        ],
        detail: `Each voice enters 8 beats after the previous one over an 8-beat ostinato bassline.`,
        tags: ['canon', 'music theory', 'counterpoint', 'polyphony', cc.label.toLowerCase()],
        hash: '#musictheory #canonind #counterpoint #acoustics',
      })
    );
  });

  return out;
}

function sortRecipes(): Recipe[] {
  const cfg: [number, number, number][] = [
    [16, 4, 0.42],
    [12, 3, 0.45],
    [20, 5, 0.34],
    [24, 4, 0.3],
    [18, 3, 0.36],
    [15, 5, 0.4],
    [20, 4, 0.34],
    [10, 5, 0.5],
    [30, 5, 0.24],
  ];
  return cfg.map(([n, b, gap], i) =>
    def({
      id: `sort-${n}b${b}`,
      engine: 'plinko',
      cat: 'sort',
      vars: { n, b },
      theme: i + 1,
      params: (v) => ({
        balls: n,
        bins: b,
        gap: gap * (v % 2 ? 0.86 : 1),
        rows: 7,
        pegLayout: PEG_LAYOUTS[(i + v) % 4],
        scale: (i + v) % 8,
        voice: VOICES[(i + 1 + v) % VOICES.length],
      }),
      titles: [
        'How {n} Mixed Marbles Sort Into {b} Color Bins 🎯',
        'Zero Mistakes: {n} Falling Balls Find {b} Matching Bins',
        '7 Peg Rows Separate {n} Mixed Colors Cleanly',
        'Watch Chaos Turn Into {b} Neat Color Stacks',
        'Every Bounce Steers {n} Marbles Home ({b} Lanes)',
        'Can {n} Random-Looking Drops Sort Themselves?',
      ],
      hooks: [
        '{n} balls, 0 wrong bins',
        'Mixed hopper to {b} stacks',
        'Watch every color land',
        '7 rows, {b} clean bins',
      ],
      intro: [
        '{n} mixed spheres fall through 7 peg rows and sort cleanly into {b} color-matched stacks.',
        'Every peg tap plays {scale} on {voice} as chaotic bounces collapse into clean columns.',
      ],
      detail:
        'Elastic collisions with fixed pins steer every sphere from a mixed central hopper to its matching bin.',
      tags: ['ball sort', 'plinko', 'pegboard', 'kinematics', 'probability'],
      hash: '#plinko #kinematics #colorsort',
    })
  );
}

const ALGO_CFG: { algo: string; n: [number, number]; views: [string, string]; tag: string; blurb: string }[] = [
  { algo: 'bubble', n: [48, 60], views: ['bars', 'dots'], tag: 'Adjacent Swap', blurb: 'Bubble sort compares neighbours and swaps them, sweeping large values monotonically to the tail.' },
  { algo: 'insertion', n: [64, 56], views: ['pyramid', 'dots'], tag: 'Prefix Shift', blurb: 'Insertion sort slides each new element leftward across the already-sorted prefix.' },
  { algo: 'selection', n: [56, 64], views: ['bars', 'circle'], tag: 'Min Scan', blurb: 'Selection sort scans the remaining suffix for its minimum and locks it into position.' },
  { algo: 'quick', n: [128, 100], views: ['circle', 'bars'], tag: 'Pivot Split', blurb: 'Quick sort partitions values around a chosen pivot and recurses on both subarrays.' },
  { algo: 'merge', n: [128, 96], views: ['pyramid', 'dots'], tag: 'Divide & Merge', blurb: 'Merge sort recursively splits ranges in half and interleaves sorted runs in linear time.' },
  { algo: 'heap', n: [100, 80], views: ['circle', 'pyramid'], tag: 'Binary Heap', blurb: 'Heap sort constructs a max-heap tree and extracts peak elements back into the sorted tail.' },
  { algo: 'shell', n: [100, 120], views: ['bars', 'circle'], tag: 'Shrinking Gap', blurb: 'Shell sort runs gapped passes with diminishing step sizes before a fast final sweep.' },
  { algo: 'comb', n: [100, 128], views: ['dots', 'bars'], tag: '1.3 Shrink', blurb: 'Comb sort eliminates small trailing inversions using a 1.3 gap-shrink factor.' },
  { algo: 'cocktail', n: [48, 40], views: ['bars', 'pyramid'], tag: 'Bidirectional', blurb: 'Cocktail shaker sort alternates ascending and descending neighbor sweeps each pass.' },
  { algo: 'radix', n: [128, 100], views: ['circle', 'dots'], tag: 'Base-10 Buckets', blurb: 'Radix sort distributes keys digit by digit through stable buckets without element comparisons.' },
  { algo: 'oddeven', n: [40, 48], views: ['pyramid', 'bars'], tag: 'Brick Parallel', blurb: 'Odd-even sort alternates disjoint odd and even neighbor pairs suited for parallel hardware.' },
];

function algoRecipes(): Recipe[] {
  const out: Recipe[] = [];
  ALGO_CFG.forEach((a, ai) => {
    const info = ALGOS[a.algo];
    [0, 1].forEach((k) => {
      out.push(
        def({
          id: `algo-${a.algo}-${a.views[k]}`,
          engine: 'sorting',
          cat: 'algo',
          vars: { a: info.label, big: info.big, n: a.n[k], tag: a.tag },
          theme: ai + k,
          params: (v) => ({
            algo: a.algo,
            n: a.n[k],
            view: v % 2 ? ['bars', 'circle', 'dots', 'pyramid'][(ai + v) % 4] : a.views[k],
            start: 'random',
            scale: (ai + k + v) % 8,
            voice: VOICES[(ai + k + v) % VOICES.length],
          }),
          titles: [
            'What {a} Sounds Like Sorting {n} Colors 🔊',
            'Listen to {a} Untangle {n} Scrambled Bars',
            'How Fast Does {a} Clean Up {n} Mixed Colors?',
            '{n} Shuffled Colors vs {a} on {voice}',
            'Hear the Sweep: {a} Fixing {n} Out-of-Order Keys',
          ],
          hooks: [
            'Hear {a} sort {n} colors',
            'Which sweep sounds best?',
            '{n} keys to clean gradient',
            'Listen for the final sweep',
          ],
          intro: [
            '{n} shuffled colors get untangled live by {a}, turning every swap into a {voice} note.',
            'Listen closely to how {tag} shapes the rhythm as disorder turns into a smooth rainbow.',
          ],
          detail: a.blurb,
          tags: ['sorting algorithm', 'sonification', info.label.toLowerCase(), 'computer science'],
          hash: `#computerscience #algorithms #${a.algo}sort`,
        })
      );
    });
  });

  // Dual-Column Sorting Races (D2)
  const racePairs: Array<{ id: string; left: string; right: string; n: number; titles: string[]; hooks: string[] }> = [
    {
      id: 'sortrace-bubble-quick',
      left: 'bubble',
      right: 'quick',
      n: 36,
      titles: [
        'Bubble Sort vs Quick Sort: Exact Same 36 Numbers',
        'Same Shuffled List — Why Quick Sort Finishes 3.6× Faster',
        '36 Numbers Side by Side: Bubble Sort vs Quick Sort Race',
      ],
      hooks: [
        'Bubble vs Quick: Same 36',
        'Same list, huge speed gap',
        'O(n²) vs O(n log n)',
      ],
    },
    {
      id: 'sortrace-insertion-merge',
      left: 'insertion',
      right: 'merge',
      n: 40,
      titles: [
        'Insertion Sort vs Merge Sort on 40 Shuffled Numbers',
        'Side-by-Side Race: Insertion Shift vs Divide & Merge',
      ],
      hooks: [
        'Insertion vs Merge Race',
        'Same 40 keys side by side',
      ],
    },
    {
      id: 'sortrace-selection-heap',
      left: 'selection',
      right: 'heap',
      n: 40,
      titles: [
        'Selection Sort vs Heap Sort: Why Tree Structure Wins',
        '40 Numbers Race: Naive Scan vs Binary Heap Sort',
      ],
      hooks: [
        'Selection vs Heap Race',
        'Scan vs binary tree heap',
      ],
    },
    {
      id: 'sortrace-comb-cocktail',
      left: 'cocktail',
      right: 'comb',
      n: 36,
      titles: [
        'Cocktail Shaker vs Comb Sort: Same 36 Numbers',
        'Bidirectional Swaps vs 1.3 Gap Shrink — Who Wins?',
      ],
      hooks: [
        'Cocktail vs Comb Sort',
        'Bidirectional vs gap-shrink',
      ],
    },
    {
      id: 'sortrace-shell-radix',
      left: 'shell',
      right: 'radix',
      n: 48,
      titles: [
        'Shell Sort vs Radix Sort (LSD): Same 48 Numbers',
        'Comparing Elements vs Bucket Digits — Live 48-Key Race',
      ],
      hooks: [
        'Shell vs Radix: 48 Keys',
        'Swaps vs digit buckets',
      ],
    },
  ];
  racePairs.forEach((rp, ri) => {
    const lInfo = ALGOS[rp.left];
    const rInfo = ALGOS[rp.right];
    out.push(
      def({
        id: rp.id,
        engine: 'sortrace',
        cat: 'algo',
        vars: { l: lInfo.label, r: rInfo.label, n: rp.n },
        theme: [4, 1, 3, 2, 7][ri % 5],
        params: (v) => ({
          leftAlgo: rp.left,
          rightAlgo: rp.right,
          n: rp.n,
          dur: 28,
          scale: (ri + v) % 8,
          voice: 'blip',
        }),
        titles: rp.titles,
        hooks: rp.hooks,
        intro: [
          `Both panels start on the exact same ${rp.n} shuffled integers and step at identical comparison speed.`,
          `Left/top audio belongs to ${lInfo.label} (${lInfo.big}); right/bottom belongs to ${rInfo.label} (${rInfo.big}).`,
        ],
        detail: `${lInfo.label} performs ${lInfo.big} steps against ${rInfo.label}'s ${rInfo.big} scaling on an identical seed.`,
        tags: ['sorting race', 'algorithm comparison', lInfo.label.toLowerCase(), rInfo.label.toLowerCase()],
        hash: '#sortingalgorithms #computerscience #visualization',
      })
    );
  });

  return out;
}

function physRecipes(): Recipe[] {
  const out: Recipe[] = [];
  const pw: [number, number, number, 'rails' | 'wave'][] = [
    [15, 19, 12, 'rails'],
    [20, 22, 15, 'wave'],
    [24, 24, 15, 'rails'],
    [30, 25, 18, 'wave'],
    [18, 18, 12, 'wave'],
    [12, 16, 10, 'rails'],
    [32, 24, 18, 'rails'],
    [25, 21, 16, 'wave'],
  ];
  pw.forEach(([n, T, K, view], i) =>
    out.push(
      def({
        id: `pendwave-${n}-${T}`,
        engine: 'pendwave',
        cat: 'phys',
        vars: { n, T, K },
        theme: i + 3,
        params: (v) => ({
          n,
          T,
          K,
          view: v % 2 ? (view === 'rails' ? 'wave' : 'rails') : view,
          scale: (i + v) % 8,
          voice: VOICES[(i + v) % VOICES.length],
        }),
        titles: [
          '{n} Pendulums, {T} Seconds: Watch Them Realign 🌊',
          'Chaos to Perfect Line in {T}.0s ({n} Pendulums)',
          'Keep Your Eyes on {T}s: {n} Swings Lock Back Together',
          'Why {n} Swinging Pendulums Snap Into Sync at {T}s',
          'Double Spirals, Twin Waves, Then Full Sync at {T}s',
        ],
        hooks: [
          'Full sync at {T}.0s',
          'Keep watching till {T}s',
          'Chaos snaps back at {T}s',
          '{n} swings lock at {T}s',
        ],
        intro: [
          '{n} uncoupled pendulums drift from a single line into spirals and twin waves before snapping back at {T}s.',
          'Every center crossing chimes on {voice} across the {T}-second cycle.',
        ],
        detail:
          'Pendulum k finishes (K+k) oscillations in {T}s, yielding double-spiral and standing-wave phases at rational fractions of T.',
        tags: ['pendulum wave', 'harmonic motion', 'waves', 'phase resonance'],
        hash: '#pendulumwave #physics #harmonicmotion',
      })
    )
  );

  // D1 Flagship Pendulum Wave Mk2 (28s seamless loop, cold start chord + countdown cue)
  const pwMk2: Array<{ id: string; n: number; T: number; K: number; titles: string[]; hooks: string[] }> = [
    {
      id: 'pendwave-mk2-16-28',
      n: 16,
      T: 28,
      K: 18,
      titles: [
        '16 Pendulums. One Secret Moment at 28.0s 🌊',
        'Watch Closely: 16 Pendulums Realign at Exact 28s',
        'Nothing Connects Them — Yet All 16 Lock Back at 28.0s',
      ],
      hooks: [
        '16 pendulums · sync @ 28s',
        'Watch the line realign',
        'Realigns at exact 28.0s',
      ],
    },
    {
      id: 'pendwave-mk2-20-26',
      n: 20,
      T: 26,
      K: 16,
      titles: [
        '20 Pendulums Split Into Twin Waves Before 26.0s Sync',
        'Follow Just 1 Ball Across 20 Swinging Pendulums (26s)',
      ],
      hooks: [
        '20 pendulums · sync @ 26s',
        'Follow 1 swing to 26.0s',
      ],
    },
    {
      id: 'pendwave-mk2-24-28',
      n: 24,
      T: 28,
      K: 18,
      titles: [
        '24 Pendulums Drifting From Order to Spiral & Back (28s)',
        'Why 24 Unlinked Swings Snap Together Every 28.0 Seconds',
      ],
      hooks: [
        '24 swings lock @ 28.0s',
        'Chaos returns at 28.0s',
      ],
    },
  ];
  pwMk2.forEach((m, mi) => {
    out.push(
      def({
        id: m.id,
        engine: 'pendwave',
        cat: 'phys',
        vars: { n: m.n, T: m.T, K: m.K },
        theme: [4, 1, 7][mi % 3],
        params: (v) => ({
          n: m.n,
          T: m.T,
          K: m.K,
          loopFade: true,
          view: v % 2 ? 'rails' : 'wave',
          scale: mi % 8,
          voice: 'marimba',
        }),
        titles: m.titles,
        hooks: m.hooks,
        intro: [
          `Starting aligned in a single line, ${m.n} uncoupled pendulums weave through twin spirals before snapping straight back at ${m.T}.0s.`,
          `Each center crossing rings a pentatonic chime across the ${m.T}-second loop.`,
        ],
        detail: `Pendulum i executes (${m.K}+i) full swings per ${m.T}s period, guaranteeing a seamless frame-0 reunion.`,
        tags: ['pendulum wave', 'seamless loop', 'harmonic motion', 'physics'],
        hash: '#pendulumwave #physics #harmonicmotion',
      })
    );
  });

  [0, 1, 2, 3].forEach((d) => {
    const N = ['3', '31', '314', '3,141'][d];
    const mass = ['1 kg', '100 kg', '10,000 kg', '1,000,000 kg'][d];
    out.push(
      def({
        id: `pi-${d}`,
        engine: 'pi',
        cat: 'phys',
        vars: { N, mass, d, pi: ['3', '3.1', '3.14', '3.141'][d] },
        theme: d + 1,
        params: (v) => ({
          digits: d,
          scale: (d + v) % 8,
          voice: VOICES[(d + 2 + v) % VOICES.length],
        }),
        titles: [
          '{mass} vs 1 kg: Why It Hits Exactly {N} Times (π = {pi})',
          'Counting {N} Collisions Spells Out Pi ({mass} Block)',
          'Two Sliding Blocks Secretly Count {N} = Digits of Pi',
          'How {mass} vs 1 kg Computes π = {pi} With Zero Code for Pi',
        ],
        hooks: [
          '{mass} vs 1 kg block',
          '{N} hits = digits of π',
          'Watch the hit counter',
          'Physics computes Pi live',
        ],
        intro: [
          'A {mass} block slams a 1 kg block near a wall — total collisions hit {N}, matching the digits of π ({pi}).',
          'No π constant anywhere in the physics step, yet conservation laws count {N} hits.',
        ],
        detail:
          'Gregory Galperin (1995) showed total elastic impacts equal floor(π · 10^d) when energy conservation maps onto circle geometry.',
        tags: ['pi', 'galperin theorem', 'elastic collision', 'phase space'],
        hash: '#galperin #piphysics #mechanics',
      })
    );
  });

  const orb: [number, number, number, boolean][] = [
    [14, 22, 3, true],
    [10, 20, 4, true],
    [20, 24, 2, true],
    [8, 18, 5, true],
    [16, 22, 3, true],
    [12, 24, 2, false],
    [24, 25, 2, true],
    [6, 16, 6, false],
  ];
  orb.forEach(([n, T, K, connect], i) =>
    out.push(
      def({
        id: `orbits-${n}-${T}`,
        engine: 'orbits',
        cat: 'phys',
        vars: { n, T, K },
        theme: i + 5,
        params: (v) => ({
          n,
          T,
          K,
          connect: v % 2 ? !connect : connect,
          scale: (i + 2 + v) % 8,
          voice: VOICES[(i + 3 + v) % VOICES.length],
        }),
        titles: [
          '{n} Orbits Spin Into a Straight Line Every {T} Seconds 🪐',
          'Watch {n} Planets Drift Apart — Then Lock Back at {T}s',
          'Every Crossing Sounds a Chord Across {n} Rings ({T}s)',
          'When {n} Spinning Orbits Align Into a Living Mandala',
        ],
        hooks: [
          'Lineup every {T} seconds',
          '{n} orbits chime in sync',
          'Watch the {T}s alignment',
          'From spiral to straight line',
        ],
        intro: [
          '{n} orbiting bodies drift into spirals and star webs before snapping into one straight line at {T}s.',
          'Each ring crossing triggers {voice} notes in {scale}, building a shifting orbital chord.',
        ],
        detail:
          'Each ring completes an integer number of revolutions in {T}s, producing transient star-polygons at T/2 and T/3.',
        tags: ['orbital resonance', 'polyrhythm', 'astronomy', 'phase'],
        hash: '#orbitalresonance #polyrhythm #physics',
      })
    )
  );

  const dp: [number, number, 'lines' | 'tips', number][] = [
    [40, 23, 'lines', 1e-5],
    [60, 24, 'tips', 1e-5],
    [30, 21, 'lines', 1e-4],
    [80, 25, 'tips', 1e-6],
    [25, 21, 'lines', 3e-5],
    [50, 23, 'tips', 2e-5],
  ];
  dp.forEach(([n, dur, mode, eps], i) =>
    out.push(
      def({
        id: `dpend-${n}-${mode}`,
        engine: 'dpend',
        cat: 'phys',
        vars: { n, dur },
        theme: i + 2,
        params: (v) => ({
          n,
          dur,
          mode: v % 2 ? (mode === 'lines' ? 'tips' : 'lines') : mode,
          eps,
          scale: (i + 3 + v) % 8,
          voice: VOICES[(i + 4 + v) % VOICES.length],
        }),
        titles: [
          '{n} Identical Double Pendulums — Watch When Chaos Wins',
          '1 Tiny Difference Splits {n} Swinging Arms Apart ({dur}s)',
          'Spot the Exact Second {n} Synchronized Pendulums Break',
          'They Start Together. By 10s, Pure Butterfly Effect ({n} Arms)',
        ],
        hooks: [
          '0.00001° apart at start',
          'Spot when sync shatters',
          '1 tiny offset → chaos',
          'Can you track one arm?',
        ],
        intro: [
          '{n} double pendulums start almost overlapping — just 10⁻⁵ radians apart — before tearing into total chaos.',
          'Integrated cleanly over {dur} seconds so you can watch the exact moment order snaps.',
        ],
        detail:
          'Despite zero randomness, small angular perturbations grow exponentially across the system Lyapunov timescale.',
        tags: ['double pendulum', 'chaos theory', 'lyapunov exponent', 'rk4'],
        hash: '#chaostheory #doublependulum #physics',
      })
    )
  );

  const gb: [number, number][] = [
    [12, 250],
    [10, 200],
    [14, 400],
    [8, 150],
    [12, 350],
  ];
  gb.forEach(([rows, B], i) =>
    out.push(
      def({
        id: `galton-${rows}-${B}`,
        engine: 'galton',
        cat: 'phys',
        vars: { B, rows },
        theme: i + 1,
        params: (v) => ({
          rows,
          balls: B,
          scale: (i + 4 + v) % 8,
          voice: VOICES[(i + 1 + v) % VOICES.length],
        }),
        titles: [
          '{B} Random Drops Quietly Build a Perfect Bell Curve 🔔',
          '50/50 Left or Right: Watch {B} Balls Draw Nature’s Curve',
          '{B} Marbles, {rows} Peg Rows — Why They Pile in the Middle',
          'Pure Coin-Flip Physics Across {rows} Rows ({B} Balls)',
        ],
        hooks: [
          '{B} 50/50 coin-flip drops',
          'Random drops → bell curve',
          'Watch the middle tower',
          '{rows} rows of pure chance',
        ],
        intro: [
          '{B} balls flip 50/50 left or right across {rows} peg rows, yet stack neatly under the classic bell curve.',
          'Every bounce chimes on {voice} as individual luck turns into predictable math.',
        ],
        detail:
          'Summing {rows} independent Bernoulli bounces converges smoothly onto the Gaussian bell profile.',
        tags: ['galton board', 'normal distribution', 'statistics', 'probability'],
        hash: '#statistics #galtonboard #probability',
      })
    )
  );

  const rc: { id: string; mode: string; curves?: string[]; drop?: number; n?: number; titles: string[]; detail: string }[] = [
    {
      id: 'brachi-a',
      mode: 'brachi',
      curves: ['line', 'cycloid', 'steep', 'arc'],
      drop: 0.45,
      titles: ['4 Gravity Ramps Race: Why the Shortest Line Loses 🏁', 'Which Ramp Reaches the Finish First? Pick Before Drop'],
      detail: 'The inverted cycloid minimizes travel time under uniform gravity via calculus of variations.',
    },
    {
      id: 'brachi-b',
      mode: 'brachi',
      curves: ['line', 'cycloid', 'parab', 'arc', 'steep'],
      drop: 0.35,
      titles: ['5 Ramps Race Gravity — A Longer Curve Wins Easily', 'Can Any Track Beat the Cycloid Downhill? 🏁'],
      detail: 'Early gravitational acceleration along the cycloid outweighs its slightly longer arc length.',
    },
    {
      id: 'brachi-c',
      mode: 'brachi',
      curves: ['line', 'cycloid', 'parab'],
      drop: 0.55,
      titles: ['3-Track Gravity Race: Straight vs Parabola vs Cycloid', 'Fastest Path Downhill Isn’t a Straight Line 🏁'],
      detail: 'Posed by Bernoulli in 1696 and solved by Newton, Leibniz, and l’Hôpital using variational methods.',
    },
    {
      id: 'brachi-d',
      mode: 'brachi',
      curves: ['line', 'cycloid', 'steep', 'parab', 'arc'],
      drop: 0.4,
      titles: ['Drop First, Win Faster: 5-Curve Gravity Showdown 🏁', 'Why Diving Steep Beat Every Direct Ramp Downhill'],
      detail: 'Matching Snell’s optical refraction law through layered gravitational speed yields the optimal cycloid.',
    },
    {
      id: 'tauto-8',
      mode: 'tauto',
      n: 8,
      titles: ['Drop 8 Balls at Different Heights — All 8 Tie at Bottom 🥣', 'Farther Up, Still Ties: Magic Cycloid Bowl With 8 Balls'],
      detail: 'On a tautochrone cycloid, restoring acceleration scales linearly with arc distance — making period amplitude-independent.',
    },
    {
      id: 'tauto-6',
      mode: 'tauto',
      n: 6,
      titles: ['Only 1 Bowl Shape Makes 6 Unequal Drops Tie Exactly', 'Why a Circle Fails the Equal-Time Bowl Test'],
      detail: 'Christiaan Huygens proved in 1659 that circular pendulums drift with amplitude while cycloids stay exact.',
    },
  ];
  rc.forEach((r, i) =>
    out.push(
      def({
        id: `race-${r.id}`,
        engine: 'race',
        cat: 'phys',
        vars: { n: r.n ?? r.curves?.length ?? 4 },
        theme: i + 2,
        params: (v) => ({
          mode: r.mode,
          curves: r.curves,
          drop: r.drop,
          n: r.n,
          scale: (i + 5 + v) % 8,
          voice: VOICES[(i + 2 + v) % VOICES.length],
        }),
        titles: r.titles,
        hooks: [
          'Pick the winner now',
          'Shortest path still loses',
          'Which ball lands first?',
          'Gravity race begins',
        ],
        intro: [
          'Pure gravity decides the winner as balls race down curved tracks side by side.',
          'Each ball hits a {voice} chime the split second it crosses the finish line.',
        ],
        detail: r.detail,
        tags: ['brachistochrone', 'tautochrone', 'cycloid', 'classical mechanics'],
        hash: '#classicalmechanics #cycloid #physics',
      })
    )
  );

  // D4 Rock-Paper-Scissors Physics Arena (Experimental <=10%)
  const rpsConfigs: Array<{ id: string; perFaction: number; titles: string[]; hooks: string[] }> = [
    {
      id: 'rps-arena-75',
      perFaction: 25,
      titles: [
        '75 Bouncing Rock-Paper-Scissors: Who Survives? ⚔️',
        '25 Rock vs 25 Paper vs 25 Scissors in One Box — Last Standing Wins',
      ],
      hooks: [
        '75 agents · who survives?',
        'Pick your side at 0:01',
      ],
    },
    {
      id: 'rps-arena-60',
      perFaction: 20,
      titles: [
        '60 Rock-Paper-Scissors Particles Collide Until Only 1 Faction Remains',
        'Can Scissors Survive an Early Paper Sweep? (60-Agent Box)',
      ],
      hooks: [
        '60 agents · 1 survivor',
        'Who takes the whole box?',
      ],
    },
    {
      id: 'rps-arena-90',
      perFaction: 30,
      titles: [
        '90 Rock-Paper-Scissors Tokens Battle Inside One Sealed Box',
        'Why One Tiny 3-Token Lead Sweeps All 90 Agents',
      ],
      hooks: [
        '90 agents battle live',
        'Watch the tipping point',
      ],
    },
  ];
  rpsConfigs.forEach((rcItem, ri) => {
    const total = rcItem.perFaction * 3;
    out.push(
      def({
        id: rcItem.id,
        engine: 'rps',
        cat: 'phys',
        vars: { n: total },
        theme: [4, 2, 1][ri % 3],
        params: (v) => ({
          perFaction: rcItem.perFaction,
          dur: 28,
          scale: (ri + v) % 8,
          voice: 'marimba',
        }),
        titles: rcItem.titles,
        hooks: rcItem.hooks,
        intro: [
          `${total} elastic particles (${rcItem.perFaction} Rock, ${rcItem.perFaction} Paper, ${rcItem.perFaction} Scissors) bounce and convert on impact.`,
          `Cyclic dominance creates dramatic swings before one faction flips the entire arena.`,
        ],
        detail: `Predator-prey cyclic encounters (Rock beats Scissors, Scissors beats Paper, Paper beats Rock) simulated in 2D elastic collision space.`,
        tags: ['rock paper scissors', 'emergence', 'particle battle', 'simulation'],
        hash: '#emergence #rockpaperscissors #simulation',
      })
    );
  });

  // Chladni Acoustic Nodal Plates
  const chladniConfigs: Array<{ id: string; modes: Array<[number, number, number, number]>; freqs: number[]; label: string; titles: string[]; hooks: string[] }> = [
    {
      id: 'chladni-harmonic-rise',
      modes: [[2, 3, 1, 1], [3, 5, 1, -1], [4, 7, 1, 1], [5, 8, 1, -1]],
      freqs: [220, 329.63, 440, 587.33],
      label: '220 → 587 Hz',
      titles: [
        '1,100 Sand Grains Snap Into Geometric Art as Pitch Rises (220→587 Hz) ✨',
        'Sound Waves Freeze Random Sand Into 4 Secret Patterns',
      ],
      hooks: [
        'Sound shapes 1,100 grains',
        'Watch the sand snap',
      ],
    },
    {
      id: 'chladni-deep-modes',
      modes: [[1, 3, 1, -1], [2, 5, 1, 1], [3, 7, 1, -1], [6, 9, 1, 1]],
      freqs: [196, 293.66, 392, 523.25],
      label: '196 → 523 Hz',
      titles: [
        'Why Sound Frequencies Hide Geometry Inside Silent Nodal Lines',
        'Watch 1,100 Grains Flee Vibration Into Chladni Mandalas',
      ],
      hooks: [
        'Silent lines trap sand',
        '4 resonance frequencies',
      ],
    },
    {
      id: 'chladni-crystal-grid',
      modes: [[2, 4, 1, 1], [3, 6, 1, -1], [5, 7, 1, 1], [4, 9, 1, -1]],
      freqs: [246.94, 369.99, 493.88, 659.25],
      label: '247 → 659 Hz',
      titles: [
        'Higher Frequencies, Sharper Geometry: Live Chladni Resonance Plate',
        'Every Chord Change Explodes and Reforms This Sand Mandala',
      ],
      hooks: [
        'Chord shifts morph sand',
        'High-frequency geometry',
      ],
    },
    {
      id: 'chladni-octave-sweep',
      modes: [[1, 2, 1, 1], [3, 4, 1, -1], [4, 6, 1, 1], [6, 8, 1, -1]],
      freqs: [261.63, 392, 523.25, 783.99],
      label: '262 → 784 Hz',
      titles: [
        'How Musicians See Fifths and Octaves on a Vibrating Sand Plate',
        'C4 to G5 Acoustic Nodes: 1,100 Grains Dance to Pure Harmonics',
      ],
      hooks: [
        'See musical intervals live',
        'Watch octave nodes lock',
      ],
    },
  ];
  chladniConfigs.forEach((cc, ci) => {
    out.push(
      def({
        id: cc.id,
        engine: 'chladni',
        cat: 'phys',
        vars: { label: cc.label },
        theme: [4, 1, 3, 7][ci % 4],
        params: (v) => ({
          modes: cc.modes,
          freqs: cc.freqs,
          grains: 1100,
          dur: 24,
          scale: (ci + v) % 8,
          voice: VOICES[(ci + 2 + v) % VOICES.length],
        }),
        titles: cc.titles,
        hooks: cc.hooks,
        intro: [
          `1,100 sand grains dance across a vibrating plate as standing waves morph cleanly across four frequencies (${cc.label}).`,
          `Grains bounce off loud peaks and lock onto quiet nodal geometry in real time.`,
        ],
        detail: 'Standing wave eigenmodes satisfy a·sin(nπx)sin(mπy) + b·sin(mπx)sin(nπy) = 0 on a square clamped plate.',
        tags: ['chladni plate', 'standing waves', 'cymatics', 'acoustics'],
        hash: '#chladni #cymatics #standingwaves #physics',
      })
    );
  });

  // N-Body / 3-Body Gravitational Dance
  const gravityConfigs: Array<{ id: string; preset: 'figure8' | 'lagrange' | 'slingshot' | 'pythagorean'; label: string; titles: string[]; hooks: string[] }> = [
    {
      id: 'gravity-figure8',
      preset: 'figure8',
      label: 'Figure-8 3-Body',
      titles: [
        '3 Equal Stars Chase Along One Impossible Figure-8 Gravity Loop 🪐',
        'The Famous Three-Body Figure-8 Solution in Real-Time Gravity',
      ],
      hooks: [
        '3 stars · 1 figure-8 loop',
        'Exact 3-body balance',
      ],
    },
    {
      id: 'gravity-slingshot',
      preset: 'slingshot',
      label: 'Binary Slingshot',
      titles: [
        'Rogue Planet Caught Between Twin Stars: Watch Every Gravity Slingshot',
        'How Two Orbiting Suns Whip a Smaller World Across Space',
      ],
      hooks: [
        'Twin suns vs rogue planet',
        'Watch the gravity slingshot',
      ],
    },
    {
      id: 'gravity-lagrange',
      preset: 'lagrange',
      label: 'Lagrange 4-Body',
      titles: [
        '3 Co-Orbital Stars Trap a 4th Body Inside Their Gravity Triangle',
        'Lagrange Symmetry: 4 Gravity Bodies Weaving Glowing Ribbons',
      ],
      hooks: [
        '4-body gravity triangle',
        'Watch the center trap',
      ],
    },
    {
      id: 'gravity-pythagorean',
      preset: 'pythagorean',
      label: 'Pythagorean Chaos',
      titles: [
        'Three Unequal Stars Start Calm — Then Gravity Slingshots Explode',
        'Why the Classic 3-Body Problem Never Repeats the Same Path',
      ],
      hooks: [
        '3 unequal masses collide near',
        'Chaos inside pure gravity',
      ],
    },
  ];
  gravityConfigs.forEach((gc, gi) => {
    out.push(
      def({
        id: gc.id,
        engine: 'gravity',
        cat: 'phys',
        vars: { label: gc.label },
        theme: [4, 1, 7, 3][gi % 4],
        params: (v) => ({
          preset: gc.preset,
          dur: 24,
          scale: (gi + 1 + v) % 8,
          voice: VOICES[(gi + 3 + v) % VOICES.length],
        }),
        titles: gc.titles,
        hooks: gc.hooks,
        intro: [
          `Pure Newtonian gravity integrated with symplectic Velocity-Verlet steps traces glowing orbital ribbons in ${gc.label}.`,
          `Close gravitational passes trigger stereo-panned chimes scaled by orbital speed.`,
        ],
        detail: 'Every frame evolves under inverse-square mutual attraction F = G·m₁·m₂ / r² without scripted tracks.',
        tags: ['three body problem', 'orbital mechanics', 'gravity slingshot', 'astrophysics'],
        hash: '#threebodyproblem #gravity #astrophysics #physics',
      })
    );
  });

  // Euclidean Polyrhythm Mandala
  const polyConfigs: Array<{ id: string; ratios: number[]; T: number; label: string; titles: string[]; hooks: string[] }> = [
    {
      id: 'polyrhythm-3-to-8',
      ratios: [3, 4, 5, 6, 7, 8],
      T: 22,
      label: '3:4:5:6:7:8',
      titles: [
        'What 3:4:5:6:7:8 Polyrhythm Sounds Like Until Full Unison at 22s 🥁',
        '6 Overlapping Polyrhythm Rings Build Chaos — Then Lock Together',
      ],
      hooks: [
        '3:4:5:6:7:8 unison @ 22s',
        '6 rhythms lock together',
      ],
    },
    {
      id: 'polyrhythm-fibonacci',
      ratios: [2, 3, 5, 8, 13],
      T: 22,
      label: '2:3:5:8:13',
      titles: [
        'Fibonacci Polyrhythm (2:3:5:8:13): Watch Golden Ratios Lock at 22s',
        '5 Fibonacci Orbit Rings Chime Every Beat Until Simultaneous Sync',
      ],
      hooks: [
        'Fibonacci 2:3:5:8:13 beats',
        'Sync lock at 22.0s',
      ],
    },
    {
      id: 'polyrhythm-odd-prime',
      ratios: [3, 5, 7, 9, 11],
      T: 23,
      label: '3:5:7:9:11',
      titles: [
        'Odd Polyrhythms (3:5:7:9:11) Weave a Living Mandala Before Unison',
        'Can Your Ears Track All 5 Odd-Number Rhythms Before 23s?',
      ],
      hooks: [
        'Odd rhythms 3:5:7:9:11',
        'Full mandala sync @ 23s',
      ],
    },
    {
      id: 'polyrhythm-dense-wheel',
      ratios: [4, 5, 6, 7, 9, 11],
      T: 24,
      label: '4:5:6:7:9:11',
      titles: [
        '6 Polygons Spin at 4:5:6:7:9:11 Speeds — Wait for 24.0s Convergence',
        'Why 6 Independent Polygons Sound Like a Shifting Chord Web',
      ],
      hooks: [
        '6-ring polyrhythm wheel',
        'Wait for 24.0s lock',
      ],
    },
  ];
  polyConfigs.forEach((pc, pi) => {
    out.push(
      def({
        id: pc.id,
        engine: 'polyrhythm',
        cat: 'phys',
        vars: { label: pc.label, T: pc.T },
        theme: [7, 4, 1, 2][pi % 4],
        params: (v) => ({
          ratios: pc.ratios,
          T: pc.T,
          scale: (pi + v) % 8,
          voice: VOICES[(pi + v) % VOICES.length],
        }),
        titles: pc.titles,
        hooks: pc.hooks,
        intro: [
          `Nested polygon rings cycle at ${pc.label} beats per ${pc.T}-second bar, pulsing shockwaves at every 12-o'clock hit.`,
          `Listen as shifting chords resolve into one clean unison hit at ${pc.T}.0s.`,
        ],
        detail: `Least-common-period cycle aligns all ${pc.ratios.length} integer polyrhythm ratios at T = ${pc.T}s.`,
        tags: ['polyrhythm', 'euclidean rhythm', 'mandala', 'harmonic motion'],
        hash: '#polyrhythm #rhythm #mandala #musicmath',
      })
    );
  });

  const escapeConfigs: Array<{
    id: string;
    rings: number;
    dur: number;
    ballSkin: 'pingpong' | 'billiard' | 'tennis';
    voice: 'pingpong' | 'billiard' | 'tennis';
    theme: number;
    scale: number;
    speedMul: number;
    titles: string[];
    hooks: string[];
    intro: string[];
  }> = [
    {
      id: 'escape-pingpong-5',
      rings: 5,
      dur: 25,
      ballSkin: 'pingpong',
      voice: 'pingpong',
      theme: 2,
      scale: 0,
      speedMul: 1.0,
      titles: [
        'Can 1 Ping-Pong Ball Break All 5 Spinning Rings in 25s? 🏓',
        '1 Ping-Pong Ball vs 5 Armored Rings — Wait for the Final Shatter',
      ],
      hooks: [
        'Can 1 ball break 5 rings?',
        '5 spinning rings · 25s limit',
      ],
      intro: [
        'One ping-pong ball bounces inside 5 concentric spinning rings, gaining speed every time a wall shatters.',
        'Every bounce plays a live note until all 5 rings break open at the finale.',
      ],
    },
    {
      id: 'escape-billiard-5',
      rings: 5,
      dur: 25,
      ballSkin: 'billiard',
      voice: 'billiard',
      theme: 4,
      scale: 3,
      speedMul: 1.06,
      titles: [
        '1 Billiard Ball vs 5 Spinning Armored Rings — Can It Escape? 🎱',
        'Watch This Billiard Ball Shatter 5 Rotating Steel Rings',
      ],
      hooks: [
        '5 steel rings · 1 escape gap',
        'Watch all 5 rings shatter',
      ],
      intro: [
        'A numbered billiard ball ricochets inside 5 counter-rotating rings with shrinking exit gaps.',
        'Each shattered ring triggers a faster spin and a brighter harmonic burst.',
      ],
    },
    {
      id: 'escape-tennis-6',
      rings: 6,
      dur: 26,
      ballSkin: 'tennis',
      voice: 'tennis',
      theme: 1,
      scale: 2,
      speedMul: 1.1,
      titles: [
        'Tennis Ball Escapes 6 Tightening Rings Before 26s! 🎾',
        '6 Rotating Rings, 1 Tennis Ball — Wait for Ring #6',
      ],
      hooks: [
        '6 tightening rings · 1 ball',
        'Wait for the final escape',
      ],
      intro: [
        'Six alternating armored rings trap a single tennis ball as gravity and angular speed climb after every break.',
        'Listen for the ascending chord burst each time a ring shatters into shards.',
      ],
    },
  ];
  escapeConfigs.forEach((ec) => {
    out.push(
      def({
        id: ec.id,
        engine: 'escape',
        cat: 'phys',
        vars: { rings: ec.rings, dur: ec.dur, skin: ec.ballSkin },
        theme: ec.theme,
        params: (v) => ({
          rings: ec.rings,
          dur: ec.dur,
          ballSkin: ec.ballSkin,
          voice: ec.voice,
          scale: (ec.scale + v) % 8,
          speedMul: ec.speedMul,
        }),
        titles: ec.titles,
        hooks: ec.hooks,
        intro: ec.intro,
        detail: `${ec.rings} counter-rotating armored rings with locked gap gates escalate across a ${ec.dur}s deterministic 120Hz physics run (custom code simulation, ${ec.ballSkin} skin).`,
        tags: ['ring escape', 'bouncing ball', ec.ballSkin, 'satisfying physics', 'shorts'],
        hash: `#ringescape #${ec.ballSkin} #satisfying #physics`,
      })
    );
  });

  return out;
}

function mathRecipes(): Recipe[] {
  const out: Recipe[] = [];
  const hy: [number, number, number][] = [
    [7, 2, 0.9],
    [8, 3, 0.8],
    [9, 4, 0.85],
    [11, 4, 0.8],
    [13, 5, 0.75],
    [5, 3, 0.8],
    [10, 3, 0.9],
    [12, 5, 0.8],
  ];
  hy.forEach(([R, r, d], i) =>
    out.push(
      def({
        id: `spiro-${R}-${r}`,
        engine: 'spiro',
        cat: 'math',
        vars: { n: R / gcd(R, r), R, r },
        theme: i + 4,
        params: (v) => ({
          mode: 'hypo',
          R,
          r,
          d: d + (v % 3) * 0.05,
          dur: 21,
          scale: (i + v) % 8,
          voice: VOICES[(i + v) % VOICES.length],
        }),
        titles: [
          '{R}:{r} Spinning Gears Draw a Perfect {n}-Petal Flower 🌸',
          'Watch {R} vs {r} Gears Lock Shut After {n} Loops',
          'One Rolling Gear Traces {n} Symmetrical Petals',
          'How Gear Ratio {R}:{r} Creates {n}-Fold Geometric Lace',
        ],
        hooks: [
          '{R}:{r} gears → {n} petals',
          'Watch the last loop close',
          'One pen, {n} clean petals',
          'Count every petal live',
        ],
        intro: [
          'One smaller gear (r={r}) rolling inside R={R} draws {n} matching petals before snapping shut.',
          'Paired with {scale} chimes on {voice} as the pen closes the symmetry loop.',
        ],
        detail: 'Hypotrochoid curve: x = (R−r)cos t + d·cos((R−r)t/r), y = (R−r)sin t − d·sin((R−r)t/r).',
        tags: ['hypotrochoid', 'spirograph', 'geometry', 'parametric curve'],
        hash: '#geometry #hypotrochoid #mathart',
      })
    )
  );

  const rose: [number, number][] = [
    [3, 1],
    [5, 2],
    [7, 3],
    [4, 3],
    [9, 4],
    [6, 5],
  ];
  rose.forEach(([n, d], i) =>
    out.push(
      def({
        id: `rose-${n}-${d}`,
        engine: 'spiro',
        cat: 'math',
        vars: { n, d, k: `${n}/${d}`, petals: (n * d) % 2 === 1 ? n : 2 * n },
        theme: i + 1,
        params: (v) => ({
          mode: 'rose',
          n,
          dn: d,
          dur: 21,
          scale: (i + 1 + v) % 8,
          voice: VOICES[(i + 2 + v) % VOICES.length],
        }),
        titles: [
          'One Simple Equation Blooms Into {petals} Petals 🌹',
          'Why {k} in Math Draws {petals} Exact Rose Petals',
          'Watch r = cos({k}θ) Close Into a {petals}-Petal Rose',
        ],
        hooks: [
          '1 equation → {petals} petals',
          'Watch the rose close',
          'r = cos({k}θ) live',
        ],
        intro: [
          'Plotting r = cos({k}θ) step by step weaves {petals} interlocking rose petals cleanly.',
          'Whether petals stay at {n} or double depends strictly on {k} parity.',
        ],
        detail: 'Luigi Guido Grandi studied polar curves r = cos(kθ) whose parity depends on n·d mod 2.',
        tags: ['rose curve', 'polar coordinates', 'mathematics', 'trigonometry'],
        hash: '#polarcoordinates #rosecurve #mathematics',
      })
    )
  );

  const ls: [number, number][] = [
    [3, 2],
    [5, 4],
    [3, 4],
    [1, 2],
    [2, 3],
    [3, 5],
    [4, 5],
    [5, 6],
  ];
  ls.forEach(([a, b], i) =>
    out.push(
      def({
        id: `lissa-${a}-${b}`,
        engine: 'lissa',
        cat: 'math',
        vars: { a, b },
        theme: i + 6,
        params: (v) => ({
          a,
          b,
          layers: 1 + (v % 3),
          dur: 21,
          scale: (i + 2 + v) % 8,
          voice: VOICES[(i + 3 + v) % VOICES.length],
        }),
        titles: [
          'What a {a}:{b} Musical Chord Looks Like Drawn in 3D 🎻',
          'Two Waves at {a}:{b} Speed Twist Into a Living Knot',
          'Watch a {a}:{b} Sound Interval Spin on an Oscilloscope ✨',
          'How {a}:{b} Frequencies Trace Hidden Symmetry Loops',
        ],
        hooks: [
          'See a {a}:{b} musical chord',
          'Two sine waves twist live',
          'Sound drawn as a knot',
          'Watch the {a}:{b} spin',
        ],
        intro: [
          'Two perpendicular waves tuned to a {a}:{b} musical interval weave a spinning 3D knot.',
          'Harmonic tuning {a}/{b} plays softly while the glowing trace rotates.',
        ],
        detail: 'Jules Antoine Lissajous mapped optical vibrations using x = sin(a·t + δ), y = sin(b·t).',
        tags: ['lissajous', 'oscilloscope', 'frequency ratio', 'acoustics'],
        hash: '#lissajous #oscilloscope #acoustics',
      })
    )
  );

  const ep: { id: string; shape: string; name: string; hue: number }[] = [
    { id: 'heart', shape: 'heart', name: 'Cardioid Heart', hue: 340 },
    { id: 'infinity', shape: 'infinity', name: 'Lemniscate Infinity', hue: 190 },
    { id: 'star', shape: 'star', name: 'Five-Point Star', hue: 50 },
    { id: 'trefoil', shape: 'trefoil', name: 'Trefoil Knot', hue: 270 },
    { id: 'butterfly', shape: 'butterfly', name: 'Butterfly Curve', hue: 20 },
    { id: 'clover', shape: 'clover', name: 'Four-Leaf Clover', hue: 130 },
    { id: 'wave', shape: 'wave', name: 'Harmonic Blossom', hue: 300 },
  ];
  ep.forEach((e, i) =>
    out.push(
      def({
        id: `epicycle-${e.id}`,
        engine: 'epicycle',
        cat: 'math',
        vars: { name: e.name },
        theme: i,
        params: (v) => ({
          shape: e.shape,
          hue: e.hue,
          terms: 70,
          dur: 22,
          scale: (i + 3 + v) % 8,
          voice: VOICES[(i + 4 + v) % VOICES.length],
        }),
        titles: [
          '70 Spinning Circles Somehow Draw a {name} 🔄',
          'No Straight Lines — Just 70 Circles Tracing a {name}',
          'Guess the Shape Before Circle #10 Finishes Drawing',
          'How 70 Linked Circles Sketch a {name} Using Fourier Math',
        ],
        hooks: [
          '70 circles draw a {name}',
          'Only circles, zero lines',
          'Guess the shape early',
          'Watch the pen tip lock',
        ],
        intro: [
          '70 spinning circles linked tip-to-tail work together to trace a clean {name}.',
          'Fourier math breaks any outline into simple spinning speeds.',
        ],
        detail:
          'Every periodic complex path decomposes into ∑ c_k e^{ikωt} vectors rotating at integer harmonics.',
        tags: ['fourier transform', 'epicycles', 'phasors', 'complex analysis'],
        hash: '#fourier #epicycles #mathart',
      })
    )
  );

  const tm: [number, number, number][] = [
    [200, 10, 22],
    [300, 20, 24],
    [180, 8, 20],
    [240, 34, 24],
    [360, 12, 22],
    [150, 6, 19],
  ];
  tm.forEach(([n, k1, dur], i) =>
    out.push(
      def({
        id: `times-${n}-${k1}`,
        engine: 'times',
        cat: 'math',
        vars: { n, k1 },
        theme: i + 2,
        params: (v) => ({
          n: n + (v % 2) * 40,
          k1,
          dur,
          scale: (i + 4 + v) % 8,
          voice: VOICES[(i + 1 + v) % VOICES.length],
        }),
        titles: [
          'Times Tables on a Circle Draw Glowing Hearts (k=2→{k1}) ❤️',
          '{n} Straight Lines Quietly Curve Into Shining Petals',
          'Multiply Around a Circle From 2 to {k1} — Watch Shapes Morph',
          'How Simple Multiplication Turns {n} Lines Into Art',
        ],
        hooks: [
          'Multiply 2→{k1} on a circle',
          'Straight lines curve live',
          'Watch the heart appear',
          '{n} chords form petals',
        ],
        intro: [
          'Connecting point i to k×i around {n} points turns straight lines into glowing hearts and clover shapes.',
          'As k smoothly climbs from 2 to {k1}, new glowing cusps bloom one by one.',
        ],
        detail: 'At multiplier k, the envelope of chords is an epicycloid with (k−1) cusps.',
        tags: ['modular arithmetic', 'cardioid', 'caustics', 'times table'],
        hash: '#modularmath #cardioid #geometry',
      })
    )
  );

  const tmLoop: { id: string; n: number; k1: number; dur: number; titles: string[]; hooks: string[] }[] = [
    {
      id: 'times-morph-2-8',
      n: 200,
      k1: 8,
      dur: 28,
      titles: [
        'Times Table 2 → 8 Smooth Loop Around 200 Points',
        'One Circle Morphs From Cardioid Heart to 7-Petal Flower',
      ],
      hooks: ['Times table 2 → 8 loop', 'Watch the heart multiply'],
    },
    {
      id: 'times-morph-2-6',
      n: 240,
      k1: 6,
      dur: 26,
      titles: [
        'Times Table 2 → 6 Breathing Loop on 240 Chords',
        'From Heart to Five-Cusped Lotus and Back in 26s',
      ],
      hooks: ['240 chords morph cleanly', 'Count every new cusp'],
    },
  ];
  tmLoop.forEach((m, i) =>
    out.push(
      def({
        id: m.id,
        engine: 'times',
        cat: 'math',
        vars: { n: m.n, k1: m.k1, dur: m.dur },
        theme: i + 6,
        params: (v) => ({
          n: m.n,
          k1: m.k1,
          dur: m.dur,
          loop: true,
          scale: (i + 1 + v) % 8,
          voice: 'celesta',
        }),
        titles: m.titles,
        hooks: m.hooks,
        intro: [
          `Connecting point i to k·i on ${m.n} circle nodes sweeps smoothly from k=2 up to k=${m.k1} and cleanly back to frame zero in ${m.dur}s.`,
          `Each integer cusp milestone rings a celesta harmonic chime across the seamless ${m.dur}-second cycle.`,
        ],
        detail: `Cosine interpolation k(u) guarantees zero jump discontinuity between frame N and frame 0.`,
        tags: ['modular math', 'cardioid', 'seamless loop', 'times table'],
        hash: '#modularmath #cardioid #seamlessloop',
      })
    )
  );

  const ph: { id: string; mode: 'grow' | 'sweep'; n: number; a0?: number; a1?: number; title: string[] }[] = [
    {
      id: 'grow-1400',
      mode: 'grow',
      n: 1400,
      title: ['Why Sunflowers Pack 1,400 Seeds at Exactly 137.5° 🌻', 'Watch 1,400 Seeds Bloom Into Golden Spirals'],
    },
    {
      id: 'grow-2200',
      mode: 'grow',
      n: 2200,
      title: ['2,200 Seeds Arranged With Zero Gaps (Golden Angle) 🌻', 'How One Irrational Angle Packs 2,200 Seeds Cleanly'],
    },
    {
      id: 'sweep-a',
      mode: 'sweep',
      n: 1400,
      a0: 137.3,
      a1: 137.7,
      title: ['Change 137.5° by Just 0.2° and the Spirals Shatter 🌻', '137.3° vs 137.5°: Watch 1,400 Seeds Snap Into Place'],
    },
    {
      id: 'sweep-b',
      mode: 'sweep',
      n: 1800,
      a0: 136.8,
      a1: 138.2,
      title: ['Why Nature Refuses Any Angle Except 137.508° 🌻', 'Sweeping 136.8° to 138.2° Over 1,800 Seeds'],
    },
    {
      id: 'sweep-c',
      mode: 'sweep',
      n: 1200,
      a0: 137.0,
      a1: 138.0,
      title: ['0.5° Error Breaks Every Spiral in This Sunflower 🌻', 'Watch 1,200 Seeds Snap at Exactly 137.5°'],
    },
  ];
  ph.forEach((e, i) =>
    out.push(
      def({
        id: `phyllo-${e.id}`,
        engine: 'phyllo',
        cat: 'math',
        vars: { n: e.n },
        theme: i + 3,
        params: (v) => ({
          mode: e.mode,
          n: e.n,
          a0: e.a0,
          a1: e.a1,
          dur: 21,
          scale: (i + 5 + v) % 8,
          voice: VOICES[(i + 2 + v) % VOICES.length],
        }),
        titles: e.title,
        hooks: [
          'Why exactly 137.5°?',
          '0.2° breaks the spiral',
          '{n} golden-ratio seeds',
          'Watch the spirals snap',
        ],
        intro: [
          'Turning each new seed by 137.508° packs {n} seeds tightly with zero empty spokes.',
          'Even a tiny shift off the golden angle destroys the famous Fibonacci spirals.',
        ],
        detail:
          'Because φ = (1+√5)/2 has the slowest rational convergents, 360°/φ² prevents overlapping rays.',
        tags: ['phyllotaxis', 'golden angle', 'fibonacci', 'botanical math'],
        hash: '#phyllotaxis #goldenratio #fibonacci',
      })
    )
  );

  const sv: [number, number][] = [
    [100, 10],
    [150, 10],
    [120, 10],
    [60, 10],
  ];
  sv.forEach(([n, cols], i) =>
    out.push(
      def({
        id: `sieve-${n}`,
        engine: 'sieve',
        cat: 'math',
        vars: { n },
        theme: i + 7,
        params: (v) => ({
          n,
          cols,
          scale: (i + 6 + v) % 8,
          voice: VOICES[(i + 3 + v) % VOICES.length],
        }),
        titles: [
          'Watch Every Non-Prime Vanish From 1 to {n} 🔢',
          'How a 2,000-Year-Old Grid Finds Primes Under {n}',
          'Cross Off Multiples — Only Primes Survive ({n})',
        ],
        hooks: [
          'Find all primes to {n}',
          'Watch multiples vanish',
          '2,000-year-old filter',
        ],
        intro: [
          'Crossing out multiples of 2, 3, 5… wipes the grid clean until only prime numbers under {n} glow.',
          'Every strike plays a tuned note as patterns slice across the {n}-number grid.',
        ],
        detail:
          'Only primes up to √{n} need to be sieved before every remaining unmarked cell is certified prime.',
        tags: ['sieve of eratosthenes', 'prime numbers', 'number theory', 'algorithm'],
        hash: '#primenumbers #numbertheory #eratosthenes',
      })
    )
  );

  const lz: [number, number][] = [
    [8, 2e-4],
    [12, 1e-4],
    [6, 5e-4],
    [16, 1e-4],
  ];
  lz.forEach(([n, eps], i) =>
    out.push(
      def({
        id: `lorenz-${n}`,
        engine: 'lorenz',
        cat: 'math',
        vars: { n },
        theme: i + 6,
        params: (v) => ({
          n,
          eps,
          dur: 23,
          scale: (i + 7 + v) % 8,
          voice: VOICES[(i + 4 + v) % VOICES.length],
        }),
        titles: [
          '{n} Paths Inside the Butterfly Effect (Lorenz Attractor) 🦋',
          'Watch {n} Nearly Identical Starts Split Across Two Wings',
          'They Orbit Together — Until Chaos Flips One Wing',
          'How Weather Math Draws a Glowing 3D Butterfly ({n} Paths)',
        ],
        hooks: [
          'The real butterfly effect',
          '{n} trails split in 3D',
          'Watch when they flip wings',
          'Tiny start gap → chaos',
        ],
        intro: [
          '{n} glowing trails launch 0.0001 apart inside Lorenz’s butterfly equation before suddenly flipping wings.',
          'Live 3D rotation turns pure weather math into a shifting dual-wing sculpture.',
        ],
        detail:
          'Integrated from dx/dt = σ(y−x), dy/dt = x(ρ−z)−y, dz/dt = xy−βz with σ=10, ρ=28, β=8/3.',
        tags: ['lorenz attractor', 'chaos theory', 'differential equations', 'dynamical systems'],
        hash: '#lorenzattractor #chaostheory #dynamicalsystems',
      })
    )
  );

  // 3D Torus Knots & Harmonic Manifolds
  const torusConfigs: Array<{ id: string; pq: [number, number]; beads: number; name: string; titles: string[]; hooks: string[] }> = [
    {
      id: 'torus3d-trefoil-2-3',
      pq: [2, 3],
      beads: 6,
      name: '(2,3) Trefoil Knot',
      titles: [
        'Rotating 3D Trefoil Knot: Follow 6 Glowing Beads Around Pure Topology ✨',
        'How Ratio 2:3 Ties a Seamless Ring Into a 3D Trefoil Knot',
      ],
      hooks: [
        '3D (2,3) trefoil knot',
        '6 beads orbit 3D loop',
      ],
    },
    {
      id: 'torus3d-cinquefoil-3-5',
      pq: [3, 5],
      beads: 7,
      name: '(3,5) Cinquefoil Knot',
      titles: [
        '3D (3,5) Torus Knot Spins Through Perspective Space With Stereo Chimes',
        '5 Braided Star Loops Floating on an Invisible 3D Donut',
      ],
      hooks: [
        '3D (3,5) star knot',
        'Depth-sorted 3D orbit',
      ],
    },
    {
      id: 'torus3d-star-4-7',
      pq: [4, 7],
      beads: 8,
      name: '(4,7) Star Braid',
      titles: [
        'Watch a (4,7) 3D Torus Braid Unfold Loop by Loop in Space',
        'Co-Prime Ratio 4:7 Guarantees One Unbroken 3D Harmonic Loop',
      ],
      hooks: [
        '(4,7) unbroken 3D braid',
        '8 orbiting light beads',
      ],
    },
    {
      id: 'torus3d-grand-5-8',
      pq: [5, 8],
      beads: 9,
      name: '(5,8) Fibonacci Knot',
      titles: [
        'Fibonacci Winding (5,8) Builds a Floating 3D Luminous Ribbon',
        '9 Beads Chase Along a 3D (5,8) Torus Manifold in Real Time',
      ],
      hooks: [
        'Fibonacci (5,8) 3D knot',
        '9-bead harmonic torus',
      ],
    },
  ];
  torusConfigs.forEach((tc, ti) => {
    out.push(
      def({
        id: tc.id,
        engine: 'torus3d',
        cat: 'math',
        vars: { name: tc.name },
        theme: [4, 1, 7, 3][ti % 4],
        params: (v) => ({
          pq: tc.pq,
          beads: tc.beads,
          dur: 23,
          scale: (ti + 2 + v) % 8,
          voice: VOICES[(ti + 2 + v) % VOICES.length],
        }),
        titles: tc.titles,
        hooks: tc.hooks,
        intro: [
          `True 3D camera projection and back-to-front depth sorting render a rotating ${tc.name} carried by ${tc.beads} glowing beads.`,
          `Each loop glides past perspective depth fog paired with spatial stereo arpeggios.`,
        ],
        detail: `Torus knot (${tc.pq[0]}, ${tc.pq[1]}) winds ${tc.pq[0]} times around the axis and ${tc.pq[1]} times through the tube.`,
        tags: ['torus knot', '3d geometry', 'topology', 'parametric math'],
        hash: '#torusknot #3dmath #topology #generativeart',
      })
    );
  });

  return out;
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

export function buildCatalog(): Recipe[] {
  // 交错排列，让浏览时类型不重复
  const groups = [musicRecipes(), sortRecipes(), algoRecipes(), physRecipes(), mathRecipes()];
  const out: Recipe[] = [];
  const max = Math.max(...groups.map((g) => g.length));
  const ratio = groups.map((g) => g.length / max);
  const acc = groups.map(() => 0);
  const idx = groups.map(() => 0);
  for (let step = 0; step < max; step++) {
    groups.forEach((g, gi) => {
      acc[gi] += ratio[gi];
      while (acc[gi] >= 1 && idx[gi] < g.length) {
        out.push(g[idx[gi]++]);
        acc[gi] -= 1;
      }
    });
  }
  groups.forEach((g, gi) => {
    while (idx[gi] < g.length) out.push(g[idx[gi]++]);
  });
  return out;
}
