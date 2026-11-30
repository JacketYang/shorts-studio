import type {
  RemoteVideo,
  SpecRecord,
  VideoRecord,
  WorkbenchPublishedLink,
} from '../domain/types.ts';
import type { Recipe } from './catalog/catalog.ts';
import { SONGS } from './catalog/songs.ts';

export type ReconciliationConfidence =
  | 'linked'
  | 'manual'
  | 'exact_title'
  | 'variant_title'
  | 'signature';

export interface RemoteWorkbenchMatch {
  baseId: string;
  workbenchId?: string | null;
  yt_video_id: string | null;
  remote_title: string;
  views: number;
  stayed_to_watch_pct: number;
  published_at: string;
  confidence: ReconciliationConfidence;
}

export interface ReconciliationResult {
  byBaseId: Map<string, RemoteWorkbenchMatch>;
  byYtVideoId: Map<string, RemoteWorkbenchMatch>;
  matchedRemoteCount: number;
  unmatchedRealRemotes: RemoteVideo[];
}

export function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[üúùû]/g, 'u')
    .replace(/[éèêë]/g, 'e')
    .replace(/[áàâä]/g, 'a')
    .replace(/#[a-z0-9_]+/gi, ' ')
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, ' ')
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9/\s→.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface RecipeMetaEntry {
  baseId: string;
  engine: string;
  params: Record<string, unknown>;
}

export interface CatalogMatchIndex {
  byId: Map<string, RecipeMetaEntry>;
  exactTitleToBaseId: Map<string, string>;
  variantTitleToBaseId: Map<string, string>;
  byEngine: Map<string, RecipeMetaEntry[]>;
}

const INDEX_CACHE = new WeakMap<Recipe[], CatalogMatchIndex>();

export function buildCatalogMatchIndex(recipes: Recipe[]): CatalogMatchIndex {
  const cached = INDEX_CACHE.get(recipes);
  if (cached) return cached;

  const byId = new Map<string, RecipeMetaEntry>();
  const exactTitleToBaseId = new Map<string, string>();
  const variantTitleToBaseId = new Map<string, string>();
  const byEngine = new Map<string, RecipeMetaEntry[]>();

  for (const r of recipes) {
    const s0 = r.spec(0);
    const params =
      s0.params && typeof s0.params === 'object' ? (s0.params as Record<string, unknown>) : {};
    const entry: RecipeMetaEntry = { baseId: r.id, engine: r.engine, params };
    byId.set(r.id, entry);

    const list = byEngine.get(r.engine) ?? [];
    list.push(entry);
    byEngine.set(r.engine, list);

    const k0 = normalizeTitleKey(s0.title);
    if (k0 && !exactTitleToBaseId.has(k0)) {
      exactTitleToBaseId.set(k0, r.id);
    }

    for (let v = 1; v <= 11; v++) {
      const sv = r.spec(v);
      const kv = normalizeTitleKey(sv.title);
      if (kv && !exactTitleToBaseId.has(kv) && !variantTitleToBaseId.has(kv)) {
        variantTitleToBaseId.set(kv, r.id);
      }
    }
  }

  const index: CatalogMatchIndex = {
    byId,
    exactTitleToBaseId,
    variantTitleToBaseId,
    byEngine,
  };
  INDEX_CACHE.set(recipes, index);
  return index;
}

const SONG_ALIASES: Array<{ songId: string; patterns: RegExp[] }> = [
  { songId: 'elise', patterns: [/\bfur elise\b/i, /\bfür elise\b/i] },
  { songId: 'ode', patterns: [/\bode to joy\b/i] },
  { songId: 'canon', patterns: [/\bcanon in d\b/i] },
  { songId: 'mountain', patterns: [/\bhall of the mountain king\b/i, /\bmountain king\b/i] },
  { songId: 'birthday', patterns: [/\bhappy birthday\b/i] },
  { songId: 'twinkle', patterns: [/\btwinkle\b/i] },
  { songId: 'jingle', patterns: [/\bjingle bells\b/i] },
  { songId: 'greensleeves', patterns: [/\bgreensleeves\b/i] },
  { songId: 'brahms', patterns: [/\bbrahms\b/i, /\blullaby\b/i] },
  { songId: 'jacques', patterns: [/\bfrere jacques\b/i, /\bfrère jacques\b/i] },
  { songId: 'rowboat', patterns: [/\brow your boat\b/i] },
  { songId: 'turkish', patterns: [/\bturkish march\b/i] },
  { songId: 'nachtmusik', patterns: [/\bnachtmusik\b/i] },
  { songId: 'minuet', patterns: [/\bminuet in g\b/i] },
  { songId: 'grace', patterns: [/\bamazing grace\b/i] },
  { songId: 'silent', patterns: [/\bsilent night\b/i] },
  { songId: 'joy', patterns: [/\bjoy to the world\b/i] },
  { songId: 'auld', patterns: [/\bauld lang syne\b/i] },
  { songId: 'saints', patterns: [/\bsaints go marching\b/i] },
  { songId: 'london', patterns: [/\blondon bridge\b/i] },
  { songId: 'mary', patterns: [/\bmary had a little lamb\b/i] },
  { songId: 'hotcross', patterns: [/\bhot cross buns\b/i] },
  { songId: 'oldmac', patterns: [/\bold macdonald\b/i] },
  { songId: 'beethoven5', patterns: [/\bbeethoven'?s 5th\b/i] },
  { songId: 'prelude', patterns: [/\bprelude in c\b/i] },
  { songId: 'carol', patterns: [/\bcarol of the bells\b/i] },
  { songId: 'moonlight', patterns: [/\bmoonlight sonata\b/i] },
];

function detectSongId(title: string): string | null {
  for (const item of SONG_ALIASES) {
    if (item.patterns.some((p) => p.test(title))) {
      return item.songId;
    }
  }
  const norm = normalizeTitleKey(title);
  for (const song of SONGS) {
    const sn = normalizeTitleKey(song.name);
    if (sn.length >= 6 && norm.includes(sn)) {
      return song.id;
    }
  }
  return null;
}

const SORT_ALGOS: Array<{ algo: string; re: RegExp }> = [
  { algo: 'bubble', re: /\bbubble\s*sort\b|\bbubble\s+vs\b|\bvs\s+bubble\b/i },
  { algo: 'insertion', re: /\binsertion\s*sort\b|\binsertion\s+vs\b|\bvs\s+insertion\b/i },
  { algo: 'selection', re: /\bselection\s*sort\b|\bselection\s+vs\b|\bvs\s+selection\b/i },
  { algo: 'quick', re: /\bquick\s*sort\b|\bquicksort\b|\bquick\s*\(\d+\)|\bquick\s+vs\b|\bvs\s+quick\b/i },
  { algo: 'merge', re: /\bmerge\s*sort\b|\bmerge\s+vs\b|\bvs\s+merge\b/i },
  { algo: 'heap', re: /\bheap\s*sort\b|\bheap\s+vs\b|\bvs\s+heap\b/i },
  { algo: 'shell', re: /\bshell\s*sort\b|\bshell\s+vs\b|\bvs\s+shell\b/i },
  { algo: 'comb', re: /\bcomb\s*sort\b|\bcomb\s+vs\b|\bvs\s+comb\b/i },
  { algo: 'cocktail', re: /\bcocktail\b/i },
  { algo: 'radix', re: /\bradix\s*sort\b|\bradix\b/i },
  { algo: 'oddeven', re: /\bodd[-\s]?even\b/i },
];

function extractStandaloneNumbers(title: string): number[] {
  const cleaned = title
    .replace(/o\(n[²2]?\)/gi, ' ')
    .replace(/(\d),(\d{3})/g, '$1$2')
    .replace(/t=\d+s/gi, (m) => m.slice(2));
  const matches = cleaned.match(/\b\d+\b/g) ?? [];
  return matches.map((m) => Number(m)).filter((n) => Number.isFinite(n));
}

function matchBySignature(
  title: string,
  index: CatalogMatchIndex,
  alreadyClaimed: Set<string>
): string | null {
  const lower = title.toLowerCase();
  const nums = extractStandaloneNumbers(title);

  // 1. Polyphonic Canon Explainer (canon-pachelbel-3v / 4v / frere)
  if (/\bcanon\b/i.test(title) && (/\bvoice/i.test(title) || /\bexplained\b/i.test(title) || /\bcounterpoint\b/i.test(title))) {
    const candidates = index.byEngine.get('canon') ?? [];
    for (const c of candidates) {
      const voices = Number(c.params.voices ?? 3);
      if (nums.includes(voices) && index.byId.has(c.baseId)) {
        return c.baseId;
      }
    }
    if (index.byId.has('canon-pachelbel-3v')) return 'canon-pachelbel-3v';
  }

  // 2. Music Engine Recipes (hop / rain / ring / accel / multiply)
  const songId = detectSongId(title);
  if (songId) {
    if (
      /\bcloning\b|\bclone\b|\bseed emitter\b|\bexpands into\b|\bdoubles\b|\bsplits every\b|\bswarm\b|\bmultiply\b/i.test(
        title
      ) &&
      index.byId.has(`multiply-${songId}`)
    ) {
      return `multiply-${songId}`;
    }

    if (
      /\bcircular\b|\bcavity\b|\bring\b|\bstar\b|\bsymmetry\b|\b\d+\/\d+\b|\bevery wall hit\b/i.test(title) &&
      index.byId.has(`ring-${songId}`)
    ) {
      return `ring-${songId}`;
    }

    if (
      /\bfalling balls?\b|\bfalling spheres?\b|\bdropped from\b|\bevery chord\b|\bgravity times\b|\bfreefall\b|\bdrop height\b/i.test(
        title
      ) &&
      index.byId.has(`rain-${songId}`)
    ) {
      return `rain-${songId}`;
    }

    if (
      /\bspeeds?\s*up\b|\beach faster\b|\bfaster every\b|\btimes in a row\b|\baccelerat/i.test(title) &&
      index.byId.has(`accel-${songId}`)
    ) {
      return `accel-${songId}`;
    }

    if (
      /\bbouncing ball\b|\bxylophone\b|\bparabolic jumps?\b|\bkalimba\b|\bplays\b/i.test(title) &&
      index.byId.has(`hop-${songId}`)
    ) {
      return `hop-${songId}`;
    }
  }

  // 3. Sorting & Dual Sort Race
  const matchedAlgos = SORT_ALGOS.filter((a) => a.re.test(title)).map((a) => a.algo);
  if (matchedAlgos.length >= 2 && (/\bvs\b|\brace\b|\bside\s+by\s+side\b/i.test(title))) {
    const races = index.byEngine.get('sortrace') ?? [];
    for (const r of races) {
      const l = String(r.params.leftAlgo ?? '');
      const ri = String(r.params.rightAlgo ?? '');
      if (matchedAlgos.includes(l) && matchedAlgos.includes(ri)) {
        return r.baseId;
      }
    }
  }

  if (matchedAlgos.length === 1 || /\b(bubble|insertion|selection|quick|merge|heap|shell|comb|cocktail|radix)\b/i.test(lower)) {
    const algo = matchedAlgos[0];
    if (algo) {
      const candidates = (index.byEngine.get('sorting') ?? []).filter((c) => c.params.algo === algo);
      if (candidates.length > 0) {
        // Exact N match first (unclaimed preferred)
        const exactNUnclaimed = candidates.find(
          (c) => nums.includes(Number(c.params.n)) && !alreadyClaimed.has(c.baseId)
        );
        if (exactNUnclaimed) return exactNUnclaimed.baseId;

        const exactNAny = candidates.find((c) => nums.includes(Number(c.params.n)));
        if (exactNAny) return exactNAny.baseId;

        const firstUnclaimed = candidates.find((c) => !alreadyClaimed.has(c.baseId));
        return (firstUnclaimed ?? candidates[0]).baseId;
      }
    }
  }

  // 4. Double Pendulum Chaos (check BEFORE Pendulum Wave!)
  if (
    /\bdouble pendulum/i.test(title) ||
    (/\bpendulum/i.test(title) &&
      /\b(almost the same start|butterfly effect|chaos|tiny difference|shatters?|apart|what happens next)\b/i.test(
        title
      ))
  ) {
    const dpCandidates = index.byEngine.get('dpend') ?? [];
    const exactDp = dpCandidates.find((c) => nums.includes(Number(c.params.n)));
    if (exactDp) return exactDp.baseId;
    if (dpCandidates.length > 0) return dpCandidates[0].baseId;
  }

  // 4b. Pendulum Wave (keep Flagship Mk2 recipes protected unless explicitly 26s/28s + matching count)
  if (/\bpendulum/i.test(title) || /\buncoupled strings\b/i.test(title)) {
    const candidates = index.byEngine.get('pendwave') ?? [];
    const nonMk2 = candidates.filter((c) => !c.baseId.startsWith('pendwave-mk2-'));
    const mk2 = candidates.filter((c) => c.baseId.startsWith('pendwave-mk2-'));

    const mk2Exact = mk2.find((c) => {
      const cn = Number(c.params.n);
      const cT = Number(c.params.T);
      return nums.includes(cn) && (nums.includes(cT) || title.includes(`${cT}.0s`) || title.includes(`${cT}s`));
    });
    if (mk2Exact) return mk2Exact.baseId;

    const exactNonMk2 = nonMk2.find((c) => {
      const cn = Number(c.params.n);
      const cT = Number(c.params.T);
      return nums.includes(cn) && nums.includes(cT);
    });
    if (exactNonMk2) return exactNonMk2.baseId;

    const nOnly = nonMk2.find((c) => nums.includes(Number(c.params.n)));
    if (nOnly) return nOnly.baseId;

    // Approximate closest N (e.g. 40 pendulums maps cleanly if <= 10 diff from 32)
    if (nums.length > 0) {
      let best: { baseId: string; diff: number } | null = null;
      for (const c of nonMk2) {
        const cn = Number(c.params.n);
        const diff = Math.abs(cn - nums[0]);
        if (diff <= 8 && (!best || diff < best.diff)) {
          best = { baseId: c.baseId, diff };
        }
      }
      if (best) return best.baseId;
    }
  }

  // 5. Orbits
  if (/\borbits?\b/i.test(title)) {
    const candidates = index.byEngine.get('orbits') ?? [];
    const exact = candidates.find((c) => nums.includes(Number(c.params.n)));
    if (exact) return exact.baseId;
  }

  // 6. Plinko / Ball Sort (16 Balls, 4 Bins etc.)
  if (/\bbins?\b/i.test(title) && /\bballs?\b/i.test(title)) {
    const candidates = index.byEngine.get('plinko') ?? [];
    const exact = candidates.find(
      (c) => nums.includes(Number(c.params.balls)) && nums.includes(Number(c.params.bins))
    );
    if (exact) return exact.baseId;
  }

  // 7. Pi Elastic Collisions (314 / 3141)
  if (/\bpi\b/i.test(title) && /\b(collid|collision|blocks?|digits?)\b/i.test(title)) {
    if (nums.includes(3141) && index.byId.has('pi-3')) return 'pi-3';
    if (nums.includes(314) && index.byId.has('pi-2')) return 'pi-2';
    if (nums.includes(31) && index.byId.has('pi-1')) return 'pi-1';
  }

  // 8. Galton Board
  if (/\bgalton\b|\bbell curve\b/i.test(title)) {
    const candidates = index.byEngine.get('galton') ?? [];
    const exact = candidates.find((c) => nums.includes(Number(c.params.balls)));
    if (exact) return exact.baseId;
    if (nums.length > 0) {
      let best: { baseId: string; diff: number } | null = null;
      for (const c of candidates) {
        if (alreadyClaimed.has(c.baseId)) continue;
        const diff = Math.abs(Number(c.params.balls) - nums[0]);
        if (diff <= 60 && (!best || diff < best.diff)) {
          best = { baseId: c.baseId, diff };
        }
      }
      if (best) return best.baseId;
    }
  }

  // 9. Sieve of Eratosthenes
  if (/\bsieve\b|\beratosthenes\b|\bprimes\b/i.test(title)) {
    const candidates = index.byEngine.get('sieve') ?? [];
    const exact = candidates.find((c) => nums.includes(Number(c.params.n)));
    if (exact) return exact.baseId;
    const unclaimed = candidates.find((c) => !alreadyClaimed.has(c.baseId));
    return (unclaimed ?? candidates[0])?.baseId ?? null;
  }

  // 10. RPS Arena
  if (/\brock\b/i.test(title) && /\bpaper\b/i.test(title) && /\bscissors\b/i.test(title)) {
    const candidates = index.byEngine.get('rps') ?? [];
    const exact = candidates.find((c) => nums.includes(Number(c.params.perFaction) * 3));
    if (exact) return exact.baseId;
    return candidates[0]?.baseId ?? null;
  }

  // 11. Times Table Loop
  if (/\btimes table\b/i.test(title)) {
    const candidates = index.byEngine.get('times') ?? [];
    const exact = candidates.find(
      (c) => nums.includes(Number(c.params.n)) && nums.includes(Number(c.params.k1))
    );
    if (exact) return exact.baseId;
  }

  return null;
}

const CONFIDENCE_RANK: Record<ReconciliationConfidence, number> = {
  linked: 5,
  manual: 4,
  exact_title: 3,
  variant_title: 2,
  signature: 1,
};

function preferMatch(prev: RemoteWorkbenchMatch | undefined, next: RemoteWorkbenchMatch): RemoteWorkbenchMatch {
  if (!prev) return next;
  const rankDiff = CONFIDENCE_RANK[next.confidence] - CONFIDENCE_RANK[prev.confidence];
  if (rankDiff > 0) return next;
  if (rankDiff < 0) return prev;
  return next.views > prev.views ? next : prev;
}

export function reconcileRemoteVideosToWorkbench(params: {
  recipes: Recipe[];
  remoteVideos: RemoteVideo[];
  specs?: SpecRecord[];
  videos?: VideoRecord[];
  manualLinks?: Record<string, WorkbenchPublishedLink>;
}): ReconciliationResult {
  const index = buildCatalogMatchIndex(params.recipes);
  const byBaseId = new Map<string, RemoteWorkbenchMatch>();
  const byYtVideoId = new Map<string, RemoteWorkbenchMatch>();
  const alreadyClaimed = new Set<string>();

  const realRemotes = params.remoteVideos.filter(
    (rv) => !rv.is_legacy && !rv.yt_video_id.startsWith('YT_')
  );
  const remoteByYtId = new Map(realRemotes.map((rv) => [rv.yt_video_id, rv]));
  const remoteByTitleKey = new Map<string, RemoteVideo>();
  for (const rv of realRemotes) {
    const k = normalizeTitleKey(rv.title);
    if (k && !remoteByTitleKey.has(k)) remoteByTitleKey.set(k, rv);
  }

  const recordMatch = (baseId: string, match: RemoteWorkbenchMatch) => {
    alreadyClaimed.add(baseId);
    byBaseId.set(baseId, preferMatch(byBaseId.get(baseId), match));
    if (match.yt_video_id) {
      byYtVideoId.set(match.yt_video_id, preferMatch(byYtVideoId.get(match.yt_video_id), match));
    }
  };

  // Pass 1: Direct linked specs + published VideoRecords
  const videos = params.videos ?? [];
  const specs = params.specs ?? [];
  for (const sp of specs) {
    const baseId = sp.workbench_id?.split('~')[0];
    if (!baseId || !index.byId.has(baseId)) continue;
    const vid = videos.find((v) => v.spec_id === sp.id && v.state !== 'withdrawn') ?? null;
    const isPublished = vid?.state === 'published' || sp.status === 'published';
    if (!isPublished) continue;

    const rv =
      (vid?.yt_video_id ? remoteByYtId.get(vid.yt_video_id) : undefined) ??
      remoteByTitleKey.get(normalizeTitleKey(sp.spec.publish.title));

    recordMatch(baseId, {
      baseId,
      workbenchId: sp.workbench_id,
      yt_video_id: rv?.yt_video_id ?? vid?.yt_video_id ?? null,
      remote_title: rv?.title ?? vid?.title ?? sp.spec.publish.title,
      views: rv?.views ?? 0,
      stayed_to_watch_pct: rv?.stayed_to_watch_pct ?? 0,
      published_at: rv?.published_at ?? vid?.published_at ?? sp.updated_at,
      confidence: 'linked',
    });
  }

  // Pass 2: Server-persisted manual links
  if (params.manualLinks) {
    for (const [key, link] of Object.entries(params.manualLinks)) {
      const baseId = (link.base_id || key).split('~')[0];
      if (!index.byId.has(baseId)) continue;
      const rv = link.yt_video_id ? remoteByYtId.get(link.yt_video_id) : undefined;
      recordMatch(baseId, {
        baseId,
        yt_video_id: rv?.yt_video_id ?? link.yt_video_id ?? null,
        remote_title: rv?.title ?? link.remote_title ?? '已手动标记为发布',
        views: rv?.views ?? 0,
        stayed_to_watch_pct: rv?.stayed_to_watch_pct ?? 0,
        published_at: rv?.published_at ?? link.marked_at,
        confidence: 'manual',
      });
    }
  }

  // Pass 3: Exact & variant catalog title matches
  for (const rv of realRemotes) {
    if (byYtVideoId.has(rv.yt_video_id)) continue;
    const key = normalizeTitleKey(rv.title);
    if (!key) continue;

    const exactBase = index.exactTitleToBaseId.get(key);
    if (exactBase) {
      recordMatch(exactBase, {
        baseId: exactBase,
        yt_video_id: rv.yt_video_id,
        remote_title: rv.title,
        views: rv.views,
        stayed_to_watch_pct: rv.stayed_to_watch_pct,
        published_at: rv.published_at,
        confidence: 'exact_title',
      });
      continue;
    }

    const variantBase = index.variantTitleToBaseId.get(key);
    if (variantBase) {
      recordMatch(variantBase, {
        baseId: variantBase,
        yt_video_id: rv.yt_video_id,
        remote_title: rv.title,
        views: rv.views,
        stayed_to_watch_pct: rv.stayed_to_watch_pct,
        published_at: rv.published_at,
        confidence: 'variant_title',
      });
    }
  }

  // Pass 4: Structural signature match (for diversified / edited YouTube titles)
  for (const rv of realRemotes) {
    if (byYtVideoId.has(rv.yt_video_id)) continue;
    const matchedBase = matchBySignature(rv.title, index, alreadyClaimed);
    if (!matchedBase) continue;

    recordMatch(matchedBase, {
      baseId: matchedBase,
      yt_video_id: rv.yt_video_id,
      remote_title: rv.title,
      views: rv.views,
      stayed_to_watch_pct: rv.stayed_to_watch_pct,
      published_at: rv.published_at,
      confidence: 'signature',
    });
  }

  const unmatchedRealRemotes = realRemotes.filter((rv) => !byYtVideoId.has(rv.yt_video_id));

  return {
    byBaseId,
    byYtVideoId,
    matchedRemoteCount: byYtVideoId.size,
    unmatchedRealRemotes,
  };
}
