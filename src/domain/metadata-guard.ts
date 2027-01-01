import { firstThreeWords, jaccard3Gram, normalizeTitleForDupCheck } from './novelty.ts';

export interface MetadataAuditIssue {
  code: string;
  level: 'error' | 'warn';
  field: 'title' | 'hook' | 'description' | 'tags';
  message: string;
}

export interface MetadataAuditReport {
  score: number;
  passed: boolean;
  issues: MetadataAuditIssue[];
  stats: {
    titleLen: number;
    emojiCount: number;
    hashtagCount: number;
    tagChars: number;
    maxTitleSim: number;
    hookWords: number;
  };
}

export interface MetadataInput {
  title: string;
  hookLine: string;
  description: string;
  tags: string[];
  recentTitles?: string[];
  recentDescriptions?: string[];
  forbiddenTopics?: string[];
}

export interface DiversifyMetadataInput {
  id: string;
  engine: string;
  category: string;
  baseTitle: string;
  hookLine: string;
  description: string;
  tags: string[];
  params?: unknown;
  seed?: number;
  variant?: number;
  recentTitles?: string[];
  forbiddenTopics?: string[];
}

export interface DiversifiedMetadataResult {
  title: string;
  hookLine: string;
  description: string;
  tags: string[];
  patternUsed: string;
  audit: MetadataAuditReport;
}

export const DEFAULT_METADATA_REWRITE_PROMPT = `You are a YouTube Shorts metadata strategist for a code-rendered physics, math & synthesized-music simulation channel.

Goal: Rewrite the video's title, on-screen hook, description, and tags so each upload reads naturally, sparks curiosity in the first 2 seconds, stays 100% distinct from recent uploads, and complies strictly with YouTube policies.

Strict Rules:
1. Title (<= 65 chars ideal, hard max 95 chars): NO #hashtags in the title, max 1 emoji, NEVER copy or share the first 3 words with any title in "recent_openers_to_avoid". Include a concrete number, contrast, or musical/physics payoff when accurate.
2. Hook (<= 6 words, <= 45 chars): Short, punchy on-screen text for the top safe zone. Grounded in real mechanics or timing — zero generic bait. Target pacing 22-30s.
3. Description: 2-3 crisp lines (governing mechanism/numbers + stereo acoustic note + one thoughtful viewer question + "Simulated with custom code, no real footage."), and ONLY 3-4 relevant #hashtags at the very bottom (never #shorts/#oddlysatisfying spam).
4. Tags: 8-14 focused lowercase search tags, combined length <= 400 chars.
5. Policy & Safety: Zero AI-slop cliches ("Wait for it", "Watch until the end", "Like & subscribe", "90% pick wrong", unverified "X% fail/wrong" claims, "oddly satisfying", "mind blown"), zero fake promises ("100% impossible", "free money", "sub4sub", "watch before deleted"), zero copyrighted pop-song claims, zero forbidden channel topics.
6. Output strictly valid JSON matching the schema.`;

const SPAM_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bsub\s*4\s*sub\b/i, label: 'sub4sub 互粉诱导' },
  { re: /\bsubscribe\s+or\b/i, label: '威胁式求订阅' },
  { re: /\bfree\s+(money|cash|robux|vbucks|gift\s*card)\b/i, label: '虚假福利/刷奖词' },
  { re: /\bwatch\s+before\s+(it'?s\s+)?deleted\b/i, label: '制造恐慌标题党' },
  { re: /\bclick\s+(the\s+)?link\s+in\s+(bio|description)\b/i, label: '引流垃圾话术' },
  { re: /\b100%\s*(impossible|guaranteed|proven)\b/i, label: '绝对化虚假承诺' },
  { re: /\bcopyrighted\b/i, label: '疑似版权敏感词' },
  { re: /\breupload\b/i, label: '搬运敏感词' },
  { re: /\bonly\s+0\.?0*1%\s+can\b/i, label: '低质诱骗式文案' },
];

const SLOP_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bwatch\s+until\s+(?:the\s+)?end\b/gi, label: 'Watch until the end' },
  { re: /\bwait\s+for\s+(?:it|the\s+end|the\s+last\s+note)\b/gi, label: 'Wait for it' },
  { re: /\blike\s*(?:&|and)?\s*subscribe\s+for\s+more\b/gi, label: 'Like & subscribe 模板结尾' },
  { re: /\b90%\s+(?:pick|get|fail|miss)\b/gi, label: '90% pick wrong 模板' },
  { re: /\b\d{1,3}%\s+(?:of\s+(?:people|viewers)\s+)?(?:pick|get|fail|miss|can'?t|cannot|wrong)\b/gi, label: '无依据百分比诱导声称' },
  { re: /\bevery\s+frame\s+is\s+generated\s+by\s+code\b/gi, label: '千篇一律免责句式' },
  { re: /\boddly\s+satisfying\b/gi, label: 'oddly satisfying 模板词' },
  { re: /\bmind\s*blown\b/gi, label: 'mind blown 模板词' },
  { re: /\byou\s+won'?t\s+believe\b/gi, label: 'you wont believe 诱饵句' },
  { re: /\bround\s+\d+\s+is\s+insane\b/gi, label: 'Round X is insane 模板' },
];

const EMOJI_RE = /[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu;

function countEmojis(text: string): number {
  return (text.match(EMOJI_RE) ?? []).length;
}

function stripExcessEmojis(text: string, maxKeep: number): string {
  let seen = 0;
  return text
    .replace(EMOJI_RE, (m) => {
      seen++;
      return seen <= maxKeep ? m : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

const YT_FORBIDDEN_ANGLE_RE = /[<>]/;
const YT_CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function stripLoneSurrogates(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i++;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // Drop unmatched low surrogate
    } else {
      out += text[i];
    }
  }
  return out;
}

function safeSliceUtf16(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

/**
 * Sanitizes text for YouTube Data API v3 `snippet.title` / `snippet.description` / `tags`:
 * - Removes lone UTF-16 surrogates and ASCII control characters
 * - Eliminates `<` and `>` (forbidden by YouTube Data API v3, triggering HTTP 400 invalidDescription/invalidTitle)
 * - Enforces surrogate-safe character bounds
 */
export function sanitizeYoutubeText(
  raw: string,
  options?: { multiline?: boolean; maxChars?: number }
): string {
  const multiline = options?.multiline ?? true;
  let text = stripLoneSurrogates(String(raw ?? ''))
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/<=>|<->|<-->/g, '↔')
    .replace(/<=/g, '≤')
    .replace(/>=/g, '≥')
    .replace(/-->|->/g, '→')
    .replace(/<--|<-/g, '←')
    .replace(/</g, '‹')
    .replace(/>/g, '›');

  if (!multiline) {
    text = text.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
  } else {
    text = text
      .split('\n')
      .map((line) => line.replace(/[ ]{2,}/g, ' ').trimEnd())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  if (typeof options?.maxChars === 'number' && options.maxChars > 0) {
    text = safeSliceUtf16(text, options.maxChars).trimEnd();
  }
  return text;
}

export function sanitizeYoutubeTags(
  rawTags: readonly string[],
  maxTotalChars = 460,
  maxCount = 15
): string[] {
  const cleanTags: string[] = [];
  const seen = new Set<string>();
  let usedBudget = 0;

  for (const raw of rawTags ?? []) {
    const cleaned = sanitizeYoutubeText(String(raw ?? '').replace(/^#+/, ''), {
      multiline: false,
      maxChars: 60,
    })
      .replace(/,/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;

    // YouTube counts quotes around tags containing spaces + separating comma against the 500-char cap
    const tagCost = cleaned.includes(' ') ? cleaned.length + 2 : cleaned.length;
    const sepCost = cleanTags.length > 0 ? 1 : 0;
    if (cleanTags.length >= maxCount || usedBudget + sepCost + tagCost > maxTotalChars) {
      break;
    }

    seen.add(key);
    cleanTags.push(cleaned);
    usedBudget += sepCost + tagCost;
  }

  return cleanTags;
}

export function sanitizeYoutubeSnippet(input: {
  title: string;
  description: string;
  tags?: readonly string[];
}): { title: string; description: string; tags: string[] } {
  const title =
    sanitizeYoutubeText(input.title, { multiline: false, maxChars: 100 }) ||
    'Physics & Music Simulation';
  const description = sanitizeYoutubeText(input.description, {
    multiline: true,
    maxChars: 5000,
  });
  const tags = sanitizeYoutubeTags(input.tags ?? []);
  return { title, description, tags };
}

export function extractHashtags(text: string): string[] {
  return Array.from(new Set((text.match(/#[A-Za-z0-9_\u4e00-\u9fa5]+/g) ?? []).map((t) => t.toLowerCase())));
}

export function auditPublishMetadata(input: MetadataInput): MetadataAuditReport {
  const title = (input.title ?? '').trim();
  const hook = (input.hookLine ?? '').trim();
  const desc = (input.description ?? '').trim();
  const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean);
  const recentTitles = (input.recentTitles ?? []).map((t) => t.trim()).filter(Boolean);
  const forbidden = (input.forbiddenTopics ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);

  const issues: MetadataAuditIssue[] = [];
  const emojiCount = countEmojis(title);
  const hashtags = extractHashtags(desc);
  const tagChars = tags.join(',').length;
  const hookWords = hook ? hook.split(/\s+/).filter(Boolean).length : 0;

  if (!title) {
    issues.push({ code: 'TITLE_EMPTY', level: 'error', field: 'title', message: '标题不能为空' });
  } else {
    if (title.length > 100) {
      issues.push({ code: 'TITLE_TOO_LONG', level: 'error', field: 'title', message: `标题 ${title.length} 字符，超过 YouTube 100 字符上限` });
    } else if (title.length > 68) {
      issues.push({ code: 'TITLE_TRUNCATE_RISK', level: 'warn', field: 'title', message: `标题 ${title.length} 字符，Shorts 竖屏移动端约在 60-68 字符处截断` });
    }
    if (YT_FORBIDDEN_ANGLE_RE.test(title) || YT_CONTROL_CHAR_RE.test(title)) {
      issues.push({ code: 'YT_INVALID_TITLE_CHAR', level: 'error', field: 'title', message: '标题包含 YouTube API 禁用的尖括号 (< / >) 或控制字符，上传会返回 400 错误' });
    }
    if (/#\w+/.test(title)) {
      issues.push({ code: 'TITLE_HASHTAG_SPAM', level: 'warn', field: 'title', message: '标题中含 #标签（易显廉价且触发重复指纹，建议移至描述底部）' });
    }
    if (emojiCount > 2) {
      issues.push({ code: 'TITLE_EXCESS_EMOJI', level: 'warn', field: 'title', message: `标题含 ${emojiCount} 个 Emoji，建议不超过 1-2 个` });
    }
    const asciiLetters = title.replace(/[^A-Za-z]/g, '');
    const upperLetters = title.replace(/[^A-Z]/g, '');
    if (asciiLetters.length >= 12 && upperLetters.length / asciiLetters.length > 0.6) {
      issues.push({ code: 'TITLE_ALL_CAPS', level: 'warn', field: 'title', message: '标题全大写字母比例过高，易被判定为低质标题党' });
    }
  }

  if (!hook) {
    issues.push({ code: 'HOOK_EMPTY', level: 'warn', field: 'hook', message: '建议填写首秒画面钩子文案' });
  } else if (hookWords > 7 || hook.length > 48) {
    issues.push({ code: 'HOOK_TOO_LONG', level: 'warn', field: 'hook', message: `画面钩子偏长 (${hookWords} 词 / ${hook.length} 字符)，建议 ≤6 词以防安全区折行遮挡` });
  }

  if (desc.length < 20) {
    issues.push({ code: 'DESC_TOO_SHORT', level: 'warn', field: 'description', message: '描述过短，建议补充画面机制说明与互动提问' });
  } else if (desc.length > 5000) {
    issues.push({ code: 'DESC_TOO_LONG', level: 'error', field: 'description', message: '描述超过 5000 字符上限' });
  }
  if (YT_FORBIDDEN_ANGLE_RE.test(desc) || YT_CONTROL_CHAR_RE.test(desc)) {
    issues.push({
      code: 'YT_INVALID_DESCRIPTION_CHAR',
      level: 'error',
      field: 'description',
      message: '描述包含 YouTube API 禁用的尖括号 (< / >) 或控制字符，上传会返回 400 invalidDescription',
    });
  }

  if (hashtags.length > 10) {
    issues.push({ code: 'DESC_HASHTAG_SPAM', level: 'error', field: 'description', message: `描述含 ${hashtags.length} 个 #标签，易触发 YouTube 垃圾标签惩罚（建议 3-4 个）` });
  } else if (hashtags.length > 5) {
    issues.push({ code: 'DESC_HASHTAG_EXCESS', level: 'warn', field: 'description', message: `描述含 ${hashtags.length} 个 #标签，官方最佳实践建议精简至 3-5 个` });
  }

  if (tagChars > 500) {
    issues.push({ code: 'TAGS_TOO_LONG', level: 'error', field: 'tags', message: `Tags 总长度 ${tagChars} 字符，超过 500 上限` });
  } else if (tags.length > 20) {
    issues.push({ code: 'TAGS_EXCESS', level: 'warn', field: 'tags', message: `Tags 数量 ${tags.length} 过多，建议精选 8-15 个高相关词` });
  }
  if (tags.some((t) => YT_FORBIDDEN_ANGLE_RE.test(t) || YT_CONTROL_CHAR_RE.test(t))) {
    issues.push({
      code: 'YT_INVALID_TAG_CHAR',
      level: 'error',
      field: 'tags',
      message: 'Tags 包含 YouTube API 禁用的尖括号 (< / >) 或控制字符',
    });
  }

  const combinedText = `${title}\n${hook}\n${desc}\n${tags.join(' ')}`;
  for (const rule of SPAM_PATTERNS) {
    if (rule.re.test(combinedText)) {
      issues.push({ code: 'POLICY_SPAM_PHRASE', level: 'error', field: 'title', message: `命中审查高风险话术：${rule.label}` });
    }
  }
  const copyTextForSlop = `${title}\n${hook}\n${desc}`;
  const slopHits: string[] = [];
  for (const rule of SLOP_PATTERNS) {
    rule.re.lastIndex = 0;
    if (rule.re.test(copyTextForSlop)) {
      slopHits.push(rule.label);
    }
  }
  if (slopHits.length >= 2) {
    issues.push({
      code: 'POLICY_AI_SLOP_CLICHE',
      level: 'error',
      field: 'description',
      message: `命中多处同质化 AI 套话（${slopHits.join(' / ')}），请替换为具体音画细节`,
    });
  } else if (slopHits.length === 1) {
    issues.push({
      code: 'AI_SLOP_FILLER',
      level: 'warn',
      field: 'title',
      message: `含模板套话「${slopHits[0]}」，建议改写为具体机制或音色描述`,
    });
  }
  const UNVERIFIED_PCT_RE = /\b\d{1,3}%\s+(?:of\s+(?:people|viewers)\s+)?(?:pick|get|fail|miss|can'?t|cannot|think|guess|wrong)\b/i;
  if (UNVERIFIED_PCT_RE.test(copyTextForSlop)) {
    issues.push({
      code: 'UNVERIFIED_PERCENT_CLAIM',
      level: 'error',
      field: 'title',
      message: '含无数据依据的百分比诱导宣称（如 85% pick wrong），违反虚假信息与模板诱饵规范',
    });
  }
  const lowerCombined = combinedText.toLowerCase();
  for (const topic of forbidden) {
    if (topic.length >= 2 && lowerCombined.includes(topic)) {
      issues.push({ code: 'FORBIDDEN_TOPIC', level: 'error', field: 'title', message: `命中频道禁用词/禁区主题：「${topic}」` });
    }
  }

  const normCand = normalizeTitleForDupCheck(title);
  const candFirst3 = firstThreeWords(title);
  let maxTitleSim = 0;
  let exactDup = false;
  let first3Dup = false;

  for (const prev of recentTitles) {
    if (!prev) continue;
    const normPrev = normalizeTitleForDupCheck(prev);
    if (normCand && normCand === normPrev) {
      exactDup = true;
      maxTitleSim = 1;
      break;
    }
    if (candFirst3 && candFirst3.split(' ').length >= 2 && candFirst3 === firstThreeWords(prev)) {
      first3Dup = true;
    }
    const sim = jaccard3Gram(title, prev);
    if (sim > maxTitleSim) maxTitleSim = sim;
  }

  if (exactDup) {
    issues.push({ code: 'DUP_EXACT_TITLE', level: 'error', field: 'title', message: '与频道近期作品标题完全重复，必须改写' });
  } else if (maxTitleSim >= 0.72) {
    issues.push({ code: 'DUP_HIGH_SIMILARITY', level: 'error', field: 'title', message: `与近期标题 3-gram 相似度达 ${Math.round(maxTitleSim * 100)}%，重复风险过高` });
  } else if (first3Dup) {
    issues.push({ code: 'DUP_FIRST_THREE_WORDS', level: 'warn', field: 'title', message: `开头前 3 词 "${candFirst3}" 与近期视频撞车，建议更换开头句式` });
  } else if (maxTitleSim >= 0.52) {
    issues.push({ code: 'DUP_MODERATE_SIMILARITY', level: 'warn', field: 'title', message: `与近期标题相似度 ${Math.round(maxTitleSim * 100)}%，建议换用不同视角` });
  }

  const recentDescs = (input.recentDescriptions ?? []).map((d) => d.trim()).filter(Boolean);
  if (desc && recentDescs.length > 0) {
    let maxDescSim = 0;
    for (const prevDesc of recentDescs) {
      const sim = jaccard3Gram(desc, prevDesc);
      if (sim > maxDescSim) maxDescSim = sim;
    }
    if (maxDescSim >= 0.72) {
      issues.push({
        code: 'DESC_TEMPLATE_OVERLAP',
        level: 'warn',
        field: 'description',
        message: `描述与近期视频 3-gram 相似度达 ${Math.round(maxDescSim * 100)}%，建议改写正文以防模板化判重`,
      });
    }
  }

  let score = 100;
  for (const issue of issues) {
    score -= issue.level === 'error' ? 25 : 9;
  }
  score = Math.max(0, Math.min(100, score));
  const passed = !issues.some((i) => i.level === 'error');

  return {
    score,
    passed,
    issues,
    stats: {
      titleLen: title.length,
      emojiCount,
      hashtagCount: hashtags.length,
      tagChars,
      maxTitleSim: Number(maxTitleSim.toFixed(2)),
      hookWords,
    },
  };
}

export function sanitizeMetadataCandidate(input: {
  title: string;
  hookLine: string;
  description: string;
  tags: string[];
  forbiddenTopics?: string[];
}): { title: string; hookLine: string; description: string; tags: string[] } {
  let title = (input.title ?? '')
    .replace(/#[A-Za-z0-9_\u4e00-\u9fa5]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  title = stripExcessEmojis(title, 1);

  for (const rule of SPAM_PATTERNS) {
    title = title.replace(rule.re, '').replace(/\s+/g, ' ').trim();
  }
  for (const rule of SLOP_PATTERNS) {
    rule.re.lastIndex = 0;
    title = title.replace(rule.re, '').replace(/\s+/g, ' ').trim();
  }
  for (const topic of input.forbiddenTopics ?? []) {
    const cleanTopic = topic.trim();
    if (cleanTopic.length >= 2) {
      const re = new RegExp(cleanTopic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      title = title.replace(re, '').replace(/\s+/g, ' ').trim();
    }
  }
  if (title.length > 96) {
    title = title.slice(0, 96).replace(/\s+\S*$/, '').trim() || title.slice(0, 96);
  }
  if (!title) {
    title = 'Deterministic Physics & Harmonic Simulation';
  }

  let hookLine = (input.hookLine ?? '').replace(/#\w+/g, '').replace(/\s+/g, ' ').trim();
  for (const rule of SLOP_PATTERNS) {
    rule.re.lastIndex = 0;
    hookLine = hookLine.replace(rule.re, '').replace(/\s+/g, ' ').trim();
  }
  hookLine = stripExcessEmojis(hookLine, 1);
  if (hookLine.length > 48) {
    hookLine = hookLine.slice(0, 48).replace(/\s+\S*$/, '').trim() || hookLine.slice(0, 48);
  }

  // Clean description: keep body lines + max 4 unique hashtags at bottom
  const rawDescLines = (input.description ?? '').split('\n');
  const collectedHashtags: string[] = [];
  const bodyLines: string[] = [];

  for (const line of rawDescLines) {
    const trimmed = line.trim();
    const tagsInLine = trimmed.match(/#[A-Za-z0-9_\u4e00-\u9fa5]+/g) ?? [];
    if (tagsInLine.length > 0 && trimmed.replace(/#[A-Za-z0-9_\u4e00-\u9fa5]+/g, '').trim() === '') {
      for (const h of tagsInLine) {
        const lower = h.toLowerCase();
        if (!collectedHashtags.includes(lower)) collectedHashtags.push(lower);
      }
      continue;
    }
    let cleanLine = line;
    for (const rule of SPAM_PATTERNS) {
      cleanLine = cleanLine.replace(rule.re, '').replace(/\s{2,}/g, ' ');
    }
    for (const rule of SLOP_PATTERNS) {
      rule.re.lastIndex = 0;
      cleanLine = cleanLine.replace(rule.re, '').replace(/\s{2,}/g, ' ');
    }
    if (cleanLine.trim()) bodyLines.push(cleanLine.trimEnd());
  }

  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1] === '') bodyLines.pop();
  const cappedHashtags = (collectedHashtags.length > 0 ? collectedHashtags : ['#physics', '#simulation', '#kineticart', '#acoustics']).slice(0, 4);
  const rawJoinedDesc = [...bodyLines, '', cappedHashtags.join(' ')].join('\n').trim();
  const ytClean = sanitizeYoutubeSnippet({
    title,
    description: rawJoinedDesc,
    tags: input.tags ?? [],
  });
  hookLine = sanitizeYoutubeText(hookLine, { multiline: false, maxChars: 48 });

  return {
    title: ytClean.title,
    hookLine,
    description: sanitizeYoutubeText(ytClean.description, { multiline: true, maxChars: 4900 }),
    tags: ytClean.tags,
  };
}

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

interface ExtractedSubject {
  song?: string;
  n?: number;
  bins?: number;
  dur?: number;
  algo?: string;
  digits?: string;
  mass?: string;
  petals?: string;
  gearR?: number;
  gearR2?: number;
  ratio?: string;
  shape?: string;
  terms?: number;
  kMax?: number;
  angleRange?: string;
  raceMode?: string;
  curvesCount?: number;
  rows?: number;
}

function gcdNum(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function extractSubject(input: DiversifyMetadataInput): ExtractedSubject {
  const p = (input.params && typeof input.params === 'object' ? input.params : {}) as Record<string, unknown>;
  const songObj = p.song && typeof p.song === 'object' ? (p.song as Record<string, unknown>) : null;
  const out: ExtractedSubject = {};

  if (songObj && typeof songObj.name === 'string') {
    out.song = songObj.name;
  }
  if (typeof p.balls === 'number') out.n = p.balls;
  else if (typeof p.n === 'number') out.n = p.n;
  if (typeof p.bins === 'number') out.bins = p.bins;
  if (typeof p.rows === 'number') out.rows = p.rows;
  if (typeof p.T === 'number') out.dur = p.T;
  else if (typeof p.dur === 'number') out.dur = p.dur;
  else if (typeof p.duration === 'number') out.dur = p.duration;
  if (typeof p.algo === 'string') out.algo = p.algo;
  if (typeof p.shape === 'string') out.shape = p.shape;
  if (typeof p.terms === 'number') out.terms = p.terms;
  if (typeof p.k1 === 'number') out.kMax = p.k1;
  if (typeof p.mode === 'string') out.raceMode = p.mode;
  if (Array.isArray(p.curves)) out.curvesCount = p.curves.length;
  if (typeof p.a0 === 'number' && typeof p.a1 === 'number') {
    out.angleRange = `${p.a0}° to ${p.a1}°`;
  }
  if (typeof p.a === 'number' && typeof p.b === 'number') out.ratio = `${p.a}:${p.b}`;
  if (typeof p.digits === 'number') {
    out.digits = ['3', '31', '314', '3,141'][p.digits] ?? String(p.digits);
    out.mass = ['1 kg', '100 kg', '10,000 kg', '1,000,000 kg'][p.digits] ?? '100 kg';
  }
  if (typeof p.R === 'number' && typeof p.r === 'number') {
    out.gearR = p.R;
    out.gearR2 = p.r;
    out.petals = String(Math.round(p.R / gcdNum(p.R, p.r)));
  } else if (typeof p.n === 'number' && typeof p.dn === 'number') {
    out.petals = String((p.n * p.dn) % 2 === 1 ? p.n : 2 * p.n);
    out.ratio = `${p.n}/${p.dn}`;
  }
  if (!out.song) {
    const colonMatch = /:\s*([^#(\n]{3,36})/.exec(input.baseTitle);
    if (colonMatch && ['hop', 'rain', 'ring', 'multiply'].includes(input.engine)) {
      out.song = colonMatch[1].trim();
    }
  }
  return out;
}

const QUESTION_PROMPTS = [
  'How many seconds did it take before you recognized the pattern?',
  'Which second hit the hardest — the midpoint twist or the final lock?',
  'Try watching just one point from 0:01 to the end without blinking.',
  'Put on headphones for this one — every impact pans stereo left to right.',
  'Should the next episode double the speed or double the count?',
  'Pick your favorite trail at 0:02 and see where it lands at the finish.',
];

const DISCLOSURES = [
  'Simulated with custom code, no real footage — stereo chimes synthesized in real time.',
  'Deterministic simulation (no real footage); frequency-locked synthesis.',
  'Simulated with custom code (no real footage) from exact governing equations.',
];

const HASHTAG_POOLS: Record<string, string[][]> = {
  music: [
    ['#kineticmusic', '#acoustics', '#sounddesign'],
    ['#polyphony', '#synthesizer', '#harmonics'],
    ['#physicsmusic', '#instrument', '#timbre'],
  ],
  sort: [
    ['#plinko', '#kinematics', '#colorsort'],
    ['#probability', '#pegboard', '#physics'],
    ['#marbles', '#trajectory', '#simulation'],
  ],
  algo: [
    ['#algorithms', '#computerscience', '#sonification'],
    ['#sorting', '#datastructures', '#sounddesign'],
    ['#coding', '#visualization', '#acoustics'],
  ],
  phys: [
    ['#physics', '#harmonicmotion', '#simulation'],
    ['#chaostheory', '#pendulum', '#mechanics'],
    ['#science', '#dynamics', '#phasespace'],
  ],
  math: [
    ['#mathart', '#geometry', '#parametric'],
    ['#mathematics', '#spirograph', '#fourier'],
    ['#dynamicalsystems', '#calculus', '#simulation'],
  ],
};

function buildTitleAndHookPool(input: DiversifyMetadataInput, subj: ExtractedSubject): Array<{ title: string; hook: string; pattern: string; body: string }> {
  const song = subj.song ?? 'this Classic Melody';
  const eng = input.engine;
  const n = subj.n ?? 24;
  const dur = subj.dur ?? 26;
  const pObj = (input.params && typeof input.params === 'object' ? input.params : {}) as Record<string, unknown>;
  const voiceName = typeof pObj.voice === 'string' ? pObj.voice : 'marimba';

  if (eng === 'hop' || eng === 'rain' || eng === 'ring' || eng === 'multiply') {
    const noun =
      eng === 'rain'
        ? 'Falling Spheres'
        : eng === 'ring'
          ? 'Ring Bounces'
          : eng === 'multiply'
            ? 'Splitting Balls'
            : 'Bouncing Ball';
    return [
      {
        title: `Can ${noun} Play ${song} on ${voiceName}? 🎶`,
        hook: `Can physics play this?`,
        pattern: 'question',
        body: `Every hit plays a live ${voiceName} note tuned directly to ${song}.`,
      },
      {
        title: `Gravity Alone Times Every Note of ${song} (${dur}s)`,
        hook: `Gravity sets the beat`,
        pattern: 'statement',
        body: `Zero hand-edited keyframes: bounce timing alone drives every beat of ${song}.`,
      },
      {
        title: `1 Rule, 0 Cuts: ${song} Performed by ${noun} ✨`,
        hook: `1 rule, zero cuts`,
        pattern: 'number-contrast',
        body: `Motion and ${voiceName} notes stay locked across the whole ${dur}-second run.`,
      },
      {
        title: `Name ${song} Before Bounce #8 on ${voiceName} 🎹`,
        hook: `Name this tune fast`,
        pattern: 'challenge',
        body: `Listen closely as phrasing tightens whenever multiple hits lock onto the beat.`,
      },
      {
        title: `Watch Chaos Turn Into ${song} on ${voiceName}`,
        hook: `Every bounce is real`,
        pattern: 'statement',
        body: `Speed and wall angles turn pure physics into clean ${voiceName} phrasing.`,
      },
      {
        title: `Why Does ${song} Sound So Clean on ${noun}? ⚡`,
        hook: `${noun} play live`,
        pattern: 'question',
        body: `Tweaking drop height or angle shifts the density while keeping every interval intact.`,
      },
    ];
  }

  if (eng === 'plinko' || input.category === 'sort') {
    const bins = subj.bins ?? 4;
    const pegLayout = typeof pObj.pegLayout === 'string' ? pObj.pegLayout : 'stagger';
    return [
      {
        title: `${n} Mixed Balls Sort Cleanly Into ${bins} Color Bins`,
        hook: `${n} balls, 0 errors`,
        pattern: 'number-contrast',
        body: `${n} mixed spheres weave through ${pegLayout} pegs and land into ${bins} matched bins.`,
      },
      {
        title: `Can ${n} Falling Marbles Find ${bins} Matching Colors?`,
        hook: `Mixed hopper → ${bins} bins`,
        pattern: 'question',
        body: `Pre-solved peg hits steer chaotic drops into crisp color-matched columns.`,
      },
      {
        title: `Zero Wrong Bins: ${n} Drops Find ${bins} Targets`,
        hook: `Zero wrong bins`,
        pattern: 'statement',
        body: `Each peg tap chimes on ${voiceName} as columns fill steadily.`,
      },
      {
        title: `Chaos to Clean Stacks: ${n} Marbles, ${bins} Lanes`,
        hook: `Watch every color land`,
        pattern: 'mystery',
        body: `Every single marble lands inside its matching color bin by the end.`,
      },
      {
        title: `Every Bounce Steers ${n} Balls Home (${bins} Bins)`,
        hook: `${bins} clean color stacks`,
        pattern: 'challenge',
        body: `Watch wild peg ricochets collapse into clean ordered columns scored by ${voiceName}.`,
      },
      {
        title: `7 Peg Rows Separate ${n} Colors Into ${bins} Bins`,
        hook: `7 rows, ${bins} bins`,
        pattern: 'statement',
        body: `Every release path is solved backward so ${bins} colors land neatly apart.`,
      },
    ];
  }

  if (eng === 'sorting' || input.category === 'algo') {
    const algo = (subj.algo ?? 'Sorting').toUpperCase();
    return [
      {
        title: `What ${algo} Sort Sounds Like on ${n} Colors`,
        hook: `Hear ${algo} sort ${n}`,
        pattern: 'question',
        body: `Every comparison and swap plays a ${voiceName} note as ${n} colors align.`,
      },
      {
        title: `Listen to ${algo} Untangle ${n} Shuffled Bars 🔊`,
        hook: `Listen to the sweep`,
        pattern: 'statement',
        body: `Swap patterns create an unmistakable rhythm from chaos to rainbow gradient.`,
      },
      {
        title: `${n} Scrambled Colors vs ${algo} Sort (${voiceName})`,
        hook: `Wait for the final sweep`,
        pattern: 'challenge',
        body: `Track how ${algo} cleans up ${n} shuffled colors step by step.`,
      },
      {
        title: `How Fast Does ${algo} Fix ${n} Out-of-Order Bars?`,
        hook: `${n} keys → clean rainbow`,
        pattern: 'number-contrast',
        body: `Every step pairs computer science sorting logic with tuned ${voiceName} notes.`,
      },
      {
        title: `Hear Chaos Turn Into Rainbow Order: ${algo} (${n})`,
        hook: `Chaos to clean rainbow`,
        pattern: 'statement',
        body: `Notice the cadence tighten as ${algo} eliminates remaining out-of-order pairs across ${n} bars.`,
      },
    ];
  }

  if (eng === 'pendwave') {
    const view = typeof pObj.view === 'string' ? pObj.view : 'rows';
    const cycles = typeof pObj.K === 'number' ? pObj.K : 15;
    const noteId = input.id.split('~')[0];
    return [
      {
        title: `${n} Pendulums, ${dur} Seconds: Watch Them Realign`,
        hook: `Full sync at ${dur}.0s`,
        pattern: 'countdown',
        body: `${n} uncoupled weights drift from one straight line into spirals before snapping shut at ${dur}s.`,
      },
      {
        title: `Why ${n} Swings Lock Back at ${dur}s (${voiceName})`,
        hook: `Keep watching till ${dur}s`,
        pattern: 'question',
        body: `Tiny length steps create double spirals and twin waves over a ${dur}-second cycle.`,
      },
      {
        title: `Chaos to Crisp Line in ${dur}s (${n} Strings)`,
        hook: `Chaos snaps back at ${dur}s`,
        pattern: 'statement',
        body: `Every center crossing chimes on ${voiceName} while ${n} swings shift continuously.`,
      },
      {
        title: `Track Just 1 Ball Among ${n} Oscillators (${dur}s)`,
        hook: `Track just 1 pendulum`,
        pattern: 'challenge',
        body: `At halfway (${Math.round(dur / 2)}s) odd and even swings split cleanly into twin waves.`,
      },
      {
        title: `Zero Springs Between Them — Reunion at ${dur}s`,
        hook: `No springs, pure timing`,
        pattern: 'question',
        body: `Nothing connects the ${n} cables yet rational cycle steps (${cycles}+k) weave collective waves (${noteId}).`,
      },
      {
        title: `Double Spirals & Twin Braids: ${n} Weights (${view})`,
        hook: `Watch the ${dur}s snap`,
        pattern: 'mystery',
        body: `Watch smooth lines fracture into spirals and braids before snapping shut at ${dur}s.`,
      },
      {
        title: `From Straight Rank to Triple Vortex & Back (${n} Rows)`,
        hook: `Snap back at ${dur}.0s`,
        pattern: 'statement',
        body: `${n} independent cables trace standing waves before reuniting on beat ${cycles}.`,
      },
      {
        title: `Count ${cycles} Cycles on ${n} Cables — Pure Sync`,
        hook: `${cycles} beats to sync`,
        pattern: 'number-contrast',
        body: `Tiny progressive cable lengths produce shifting harmonic braids scored by ${voiceName}.`,
      },
      {
        title: `Odd vs Even Split at Halfway (${n} Dots, ${view})`,
        hook: `Halfway twin-wave split`,
        pattern: 'mystery',
        body: `Watch ${n} glowing beads split cleanly into two counter-moving waves at ${Math.round(dur / 2)}s.`,
      },
      {
        title: `Each Bead Keeps Its Own Tempo Yet All Align at ${dur}s`,
        hook: `Independent beats unite`,
        pattern: 'challenge',
        body: `${n} uncoupled oscillators drift apart smoothly and snap into alignment at ${dur}.0s.`,
      },
    ];
  }

  if (eng === 'orbits' || eng === 'dpend' || eng === 'lorenz') {
    const label = eng === 'orbits' ? 'Orbits' : eng === 'dpend' ? 'Double Pendulums' : 'Trajectories';
    const singular =
      eng === 'orbits'
        ? `Lineup at ${dur}s`
        : eng === 'dpend'
          ? 'Spot When Chaos Wins'
          : 'The Butterfly Effect';
    return [
      {
        title: `${n} ${label} — ${singular} (${dur}s) ✨`,
        hook: `${singular}`,
        pattern: 'statement',
        body: `Tiny initial gaps grow into wild motion while triggering live ${voiceName} notes.`,
      },
      {
        title: `1 Tiny Difference Splits ${n} ${label} Apart`,
        hook: `0.00001° start offset`,
        pattern: 'question',
        body: `Physics integrates live across ${dur} seconds to show where order breaks.`,
      },
      {
        title: `Together at 0:01 — Pure Chaos by 0:10 (${n} ${label})`,
        hook: `Spot when sync shatters`,
        pattern: 'challenge',
        body: `Spot the exact second neighboring paths split despite nearly identical starts.`,
      },
      {
        title: `Can You Follow Just One of These ${n} ${label}?`,
        hook: `Track 1 trail to ${dur}s`,
        pattern: 'number-contrast',
        body: `Speed and turns drive tuned ${voiceName} chimes all the way through the run.`,
      },
    ];
  }

  if (eng === 'spiro') {
    const pet = subj.petals ?? '7';
    const ratioDesc = subj.gearR && subj.gearR2 ? `${subj.gearR}:${subj.gearR2} gears` : `k=${subj.ratio ?? '5/2'}`;
    return [
      {
        title: `${ratioDesc} Draw a Clean ${pet}-Petal Flower 🌸`,
        hook: `${ratioDesc} → ${pet} petals`,
        pattern: 'question',
        body: `One gear rolling inside another closes cleanly after tracing ${pet} matching petals.`,
      },
      {
        title: `Watch ${ratioDesc} Snap Shut After ${pet} Petals`,
        hook: `Watch the last loop close`,
        pattern: 'statement',
        body: `Simple gear ratios (${ratioDesc}) lock back at zero after drawing ${pet} petals.`,
      },
      {
        title: `Count All ${pet} Symmetrical Petals (${ratioDesc}) ✨`,
        hook: `One pen, ${pet} petals`,
        pattern: 'challenge',
        body: `Pure circular rotation shows how simple integer ratios draw crisp petals.`,
      },
      {
        title: `1 Continuous Line Draws ${pet} Clean Petals (${ratioDesc})`,
        hook: `1 line → ${pet} petals`,
        pattern: 'number-contrast',
        body: `A single pen traces all ${pet} petals and snaps smoothly back to its start.`,
      },
    ];
  }

  if (eng === 'lissa') {
    const r = subj.ratio ?? '3:2';
    return [
      {
        title: `What a ${r} Musical Chord Looks Like in 3D 🎻`,
        hook: `See a ${r} musical chord`,
        pattern: 'statement',
        body: `Two waves humming at a ${r} ratio twist together into a spinning 3D knot.`,
      },
      {
        title: `Two Waves at ${r} Speed Twist Into a Living Knot`,
        hook: `Sound drawn as a knot`,
        pattern: 'question',
        body: `As phase shifts, the ${r} knot turns in 3D while tuned ${voiceName} chimes play.`,
      },
      {
        title: `Watch a ${r} Sound Ratio Spin Live ✨`,
        hook: `Watch the ${r} spin`,
        pattern: 'mystery',
        body: `Simple chord ratios weave glowing loops whose petals match the two numbers.`,
      },
    ];
  }

  if (eng === 'epicycle') {
    const shape = (subj.shape ?? 'a Shape').replace(/^a\s+/i, '');
    const terms = subj.terms ?? 70;
    return [
      {
        title: `${terms} Spinning Circles Somehow Draw a ${shape} 🔄`,
        hook: `${terms} circles → ${shape}`,
        pattern: 'number-contrast',
        body: `${terms} spinning circles linked tip-to-tail combine to sketch a clean ${shape}.`,
      },
      {
        title: `Zero Straight Lines — Just ${terms} Circles Drawing ${shape}`,
        hook: `Only circles, 0 lines`,
        pattern: 'question',
        body: `Fourier math turns any closed silhouette into stacked spinning circles.`,
      },
      {
        title: `Guess the Shape Before Circle #10 Finishes (${shape})`,
        hook: `Guess the shape early`,
        pattern: 'challenge',
        body: `Follow the outer pen tip as all ${terms} circles complete a full ${dur}-second loop.`,
      },
    ];
  }

  if (eng === 'times') {
    const pts = subj.n ?? 200;
    const kMax = subj.kMax ?? 10;
    return [
      {
        title: `Times Tables on a Circle Draw Glowing Hearts (2→${kMax}) ❤️`,
        hook: `Multiply 2→${kMax} live`,
        pattern: 'statement',
        body: `Connecting i to k×i across ${pts} points turns straight lines into glowing hearts.`,
      },
      {
        title: `${pts} Straight Lines Quietly Curve Into Shining Petals`,
        hook: `Straight lines form curves`,
        pattern: 'question',
        body: `Simple circle multiplication turns straight chords into smooth glowing petals.`,
      },
      {
        title: `Multiply Around ${pts} Points — Watch Shapes Morph ✨`,
        hook: `Watch the heart appear`,
        pattern: 'mystery',
        body: `Whole numbers k=2, 3, 4 flash sharp glowing cusps as lines sweep around the ring.`,
      },
    ];
  }

  if (eng === 'phyllo') {
    const seeds = subj.n ?? 1400;
    const rangeTxt = subj.angleRange ? `${subj.angleRange}` : `137.5°`;
    return [
      {
        title: `Why ${seeds} Seeds Need Exactly 137.5° (${rangeTxt}) 🌻`,
        hook: `Why exactly 137.5°?`,
        pattern: 'question',
        body: `Packing ${seeds} seeds around the center reveals golden spirals only near 137.508°.`,
      },
      {
        title: `0.2° Drift Shatters All ${seeds} Sunflower Spirals`,
        hook: `0.2° breaks the spiral`,
        pattern: 'number-contrast',
        body: `Change the turn angle slightly and ${seeds} tight Fibonacci spirals collapse into spokes.`,
      },
      {
        title: `Watch ${seeds} Golden-Angle Seeds Bloom Live 🌻`,
        hook: `Watch the spirals snap`,
        pattern: 'statement',
        body: `Turning every seed by 137.508° leaves zero wasted space across ${seeds} points.`,
      },
    ];
  }

  if (eng === 'sieve') {
    const limit = subj.n ?? 100;
    return [
      {
        title: `Watch Every Non-Prime Vanish From 1 to ${limit} 🔢`,
        hook: `Primes under ${limit}`,
        pattern: 'statement',
        body: `Crossing out multiples from 2 upward leaves only prime numbers under ${limit}.`,
      },
      {
        title: `How a 2,000-Year-Old Grid Finds Primes Under ${limit}`,
        hook: `2,000-year-old filter`,
        pattern: 'question',
        body: `Each strike plays ${voiceName} as composite patterns clear out up to ${limit}.`,
      },
    ];
  }

  if (eng === 'pi') {
    const cols = subj.digits ?? '314';
    const mass = subj.mass ?? '10,000 kg';
    return [
      {
        title: `${mass} vs 1 kg: Why It Hits Exactly ${cols} Times (π)`,
        hook: `${cols} hits = digits of π`,
        pattern: 'number-contrast',
        body: `A ${mass} block triggers ${cols} wall & block hits — spelling out the digits of π.`,
      },
      {
        title: `Two Sliding Blocks Secretly Count ${cols} = Digits of Pi`,
        hook: `Physics computes Pi live`,
        pattern: 'question',
        body: `Zero π constants typed in — conservation laws alone count ${cols} hits.`,
      },
      {
        title: `Galperin’s Elastic Proof: ${cols} Bounces From One ${mass} Push`,
        hook: `${mass} block proof`,
        pattern: 'statement',
        body: `Watch pure energy and momentum conservation land on exactly ${cols} collisions.`,
      },
      {
        title: `Count Every Clack Until It Stops (${cols} Hits Hide π)`,
        hook: `Wait for hit #${cols}`,
        pattern: 'challenge',
        body: `Each impact locks the system onto a phase-space circle producing ${cols} total bounces.`,
      },
    ];
  }

  if (eng === 'galton') {
    const balls = subj.n ?? 250;
    const rows = subj.rows ?? 12;
    return [
      {
        title: `${balls} Coin-Flip Drops Build a Perfect Bell Curve 🔔`,
        hook: `${balls} 50/50 coin drops`,
        pattern: 'statement',
        body: `${balls} marbles bounce 50/50 left or right across ${rows} rows and form a clean bell curve.`,
      },
      {
        title: `Why ${balls} Random Drops Pile Up in the Middle`,
        hook: `Random drops → bell curve`,
        pattern: 'question',
        body: `Coin-flip physics across ${rows} peg rows turns pure chance into clean symmetry.`,
      },
    ];
  }

  if (eng === 'race') {
    const isTauto = subj.raceMode === 'tauto';
    return isTauto
      ? [
          {
            title: `Drop ${n} Balls at Different Heights — All ${n} Tie! 🥣`,
            hook: `Different heights, 1 tie`,
            pattern: 'mystery',
            body: `Inside a cycloid bowl, higher drops speed up early so every ball ties at the bottom.`,
          },
          {
            title: `Why Higher Drops Never Lose Inside This Curved Bowl`,
            hook: `Why do they all tie?`,
            pattern: 'question',
            body: `This magic cycloid curve equalizes travel time no matter where you drop from.`,
          },
        ]
      : [
          {
            title: `${subj.curvesCount ?? 4} Ramps Race Gravity: Straight Line Loses! 🏁`,
            hook: `Shortest line loses`,
            pattern: 'challenge',
            body: `Among ${subj.curvesCount ?? 4} ramps, the steeper cycloid builds speed early and wins cleanly.`,
          },
          {
            title: `Which Gravity Ramp Reaches Bottom First? Pick Before Drop`,
            hook: `Pick the winner now`,
            pattern: 'question',
            body: `The shortest straight path is NOT the fastest path under gravity.`,
          },
        ];
  }

  if (eng === 'chladni') {
    const grains = typeof pObj.grains === 'number' ? pObj.grains : 1100;
    return [
      {
        title: `${grains} Grains Snap Into Crisp Sound Geometry as Pitch Climbs`,
        hook: `Sound turns into geometry`,
        pattern: 'statement',
        body: `${grains} sand grains jump across a vibrating plate into sharp nodal crests synced to ${voiceName}.`,
      },
      {
        title: `Watch Pure Frequencies Sculpt ${grains} Scattered Grains`,
        hook: `4 rising acoustic modes`,
        pattern: 'question',
        body: `Every frequency step scatters ${grains} sand particles before locking them along silent nodal lines.`,
      },
      {
        title: `From Random Sand to 4 Symmetrical Acoustic Stars (${grains} Dots)`,
        hook: `Watch the nodal lock`,
        pattern: 'challenge',
        body: `Standing wave physics pushes grains away from antinodes and settles them into geometric stillness.`,
      },
    ];
  }

  if (eng === 'gravity') {
    const preset = typeof pObj.preset === 'string' ? pObj.preset : 'figure8';
    return [
      {
        title: `3 Equal Stars Lock Into an Endless ${preset} Orbit`,
        hook: `Zero collisions, pure gravity`,
        pattern: 'statement',
        body: `Symplectic N-body integration traces luminous ${preset} arcs with periapsis ${voiceName} chimes.`,
      },
      {
        title: `How Three Bodies Dance Without Colliding (${preset})`,
        hook: `Gravity slingshot dance`,
        pattern: 'question',
        body: `Tiny initial velocities decide whether 3 massive stars loop forever or fire a close-approach slingshot.`,
      },
      {
        title: `Real Velocity-Verlet Gravity Physics: Watch the Close Pass`,
        hook: `Watch the closest flyby`,
        pattern: 'challenge',
        body: `Wait for the rapid slingshot swing where mutual attraction peaks and sparks a chord burst.`,
      },
    ];
  }

  if (eng === 'polyrhythm') {
    const ratios = Array.isArray(pObj.ratios) ? pObj.ratios.join(':') : '3:4:5:6:7:8';
    return [
      {
        title: `${ratios} Polyrhythm Mandala Locks Into Full Unison at ${dur}s`,
        hook: `${ratios} full sync @ ${dur}s`,
        pattern: 'countdown',
        body: `Concentric rings pulse at integer beat ratios before striking one massive unison chord at ${dur}s.`,
      },
      {
        title: `Watch ${ratios} Concentric Orbits Weave a Spinning Chord Web`,
        hook: `Poly-beat phase mandala`,
        pattern: 'question',
        body: `Every 12-o'clock crossing triggers tuned ${voiceName} harmony across nested polygon orbits.`,
      },
      {
        title: `Zero Cuts: ${ratios} Independent Beats Meet at Exact ${dur}.0s`,
        hook: `Wait for full unison`,
        pattern: 'challenge',
        body: `Track how chaotic polyrhythmic cross-beats snap cleanly into a unified phase wheel.`,
      },
    ];
  }

  if (eng === 'torus3d') {
    const pq = Array.isArray(pObj.pq) && pObj.pq.length === 2 ? `(${pObj.pq[0]},${pObj.pq[1]})` : '(3,5)';
    const beads = typeof pObj.beads === 'number' ? pObj.beads : 7;
    return [
      {
        title: `${beads} Luminous Beads Glide Around a 3D ${pq} Torus Knot`,
        hook: `3D ${pq} torus braid`,
        pattern: 'statement',
        body: `True 3D depth-sorted perspective traces ${beads} beads winding ${pq} around a floating manifold.`,
      },
      {
        title: `What Co-Prime Winding ${pq} Looks Like in Spinning 3D Space`,
        hook: `Spinning ${pq} 3D knot`,
        pattern: 'question',
        body: `Each ${pq} knot loop weaves smoothly over and under itself scored by spatial ${voiceName} arpeggios.`,
      },
      {
        title: `Follow 1 Bead Across All Loops of a 3D ${pq} Manifold`,
        hook: `Track 1 3D orbit bead`,
        pattern: 'challenge',
        body: `Depth-scaled illumination and perspective projection keep all ${beads} strands razor-sharp in motion.`,
      },
    ];
  }

  const cleanSubject = input.baseTitle
    .replace(/#\w+/g, '')
    .replace(EMOJI_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48);

  return [
    {
      title: `Can Simple Physics Pull Off ${cleanSubject}?`,
      hook: `Watch the pattern lock`,
      pattern: 'question',
      body: `One simple rule unfolds frame-by-frame with live ${voiceName} audio cues.`,
    },
    {
      title: `Why Does ${cleanSubject} Snap Together Like That? 📐`,
      hook: `Why does it snap shut?`,
      pattern: 'question',
      body: `Tiny step differences turn simple motion into intricate visual symmetry.`,
    },
    {
      title: `Watch Chaos Lock Into ${cleanSubject} (${dur}s)`,
      hook: `Chaos locks at ${dur}s`,
      pattern: 'challenge',
      body: `Follow the pattern evolve across ${dur} seconds before everything snaps cleanly.`,
    },
    {
      title: `1 Simple Rule, Zero Keyframes: ${cleanSubject}`,
      hook: `One rule, zero cuts`,
      pattern: 'number-contrast',
      body: `Pure live simulation paired with tuned ${voiceName} audio.`,
    },
    {
      title: `Keep Watching Till the Final Lock: ${cleanSubject} ✨`,
      hook: `Watch till the lock`,
      pattern: 'mystery',
      body: `Overlapping paths snap into clean symmetry right near the ${dur}-second mark.`,
    },
  ];
}

export function diversifyMetadataLocal(input: DiversifyMetadataInput): DiversifiedMetadataResult {
  const subj = extractSubject(input);
  const candidates = buildTitleAndHookPool(input, subj);
  const baseHash = hashSeed(`${input.id}|${input.engine}|${input.seed ?? 0}`);
  const variant = Math.max(0, input.variant ?? 0);
  const recent = input.recentTitles ?? [];
  const forbidden = input.forbiddenTopics ?? [];

  const firstParagraph =
    (input.description ?? '')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 20 && !l.startsWith('#') && !/^every frame is generated/i.test(l)) ?? '';

  const hashtagOptions = HASHTAG_POOLS[input.category] ?? HASHTAG_POOLS.phys;

  let best: DiversifiedMetadataResult | null = null;
  let bestScore = -999;

  for (let offset = 0; offset < Math.max(candidates.length * 2, 10); offset++) {
    const idx = (baseHash + variant + offset) % candidates.length;
    const slot = candidates[idx];
    const qIdx = (baseHash + variant + offset * 3) % QUESTION_PROMPTS.length;
    const dIdx = (baseHash + offset) % DISCLOSURES.length;
    const hIdx = (baseHash + variant + offset) % hashtagOptions.length;

    const rawDescParts = [
      slot.body,
      firstParagraph && jaccard3Gram(firstParagraph, slot.body) < 0.45 ? firstParagraph : '',
      QUESTION_PROMPTS[qIdx],
      '',
      DISCLOSURES[dIdx],
      '',
      hashtagOptions[hIdx].join(' '),
    ].filter((x, i, arr) => !(x === '' && arr[i - 1] === ''));

    const sanitized = sanitizeMetadataCandidate({
      title: slot.title,
      hookLine: slot.hook,
      description: rawDescParts.join('\n'),
      tags: [...input.tags, input.engine, input.category, 'procedural animation', 'physics simulation'],
      forbiddenTopics: forbidden,
    });

    const audit = auditPublishMetadata({
      title: sanitized.title,
      hookLine: sanitized.hookLine,
      description: sanitized.description,
      tags: sanitized.tags,
      recentTitles: recent,
      forbiddenTopics: forbidden,
    });

    // Rank heavily against any title duplication with recent history
    const rankScore =
      audit.score -
      audit.stats.maxTitleSim * 45 -
      (audit.issues.some((i) => i.code === 'DUP_FIRST_THREE_WORDS') ? 25 : 0);

    if (rankScore > bestScore) {
      bestScore = rankScore;
      best = {
        ...sanitized,
        patternUsed: slot.pattern,
        audit,
      };
    }

    if (audit.passed && audit.stats.maxTitleSim < 0.48 && !audit.issues.some((i) => i.code.startsWith('DUP_'))) {
      break;
    }
  }

  return best!;
}
