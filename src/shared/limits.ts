export const REVIEW_NOTE_MAX_WEIGHT = 2_000;
export const REVIEW_NOTE_MAX = Math.floor(REVIEW_NOTE_MAX_WEIGHT / 2);
export const REVIEW_QUOTE_MAX_WEIGHT = 198;
export const REVIEW_QUOTE_MAX_CJK = Math.floor(REVIEW_QUOTE_MAX_WEIGHT / 2);

export const STATUS_TEXT_MAX = 120;
export const STATUS_TEXT_MAX_LEN = STATUS_TEXT_MAX;

export const TAGS_MAX_COUNT = 50;
export const TAG_MAX_LEN = 40;

export const COMMENT_BODY_MAX = 2_000;
export const POST_TITLE_MAX = 200;
export const POST_SUMMARY_MAX = 300;
export const POST_MARKDOWN_MAX = 50_000;
export const POST_CONTENT_HTML_MAX = 100_000;

export const TOPIC_MAX_COUNT = 50;
export const TOPICS_MAX_COUNT = TOPIC_MAX_COUNT;
export const TOPIC_TITLE_MAX = 60;
export const TOPIC_TITLE_MAX_LEN = TOPIC_TITLE_MAX;
export const TOPIC_DESC_MAX = 300;
export const TOPIC_DESC_MAX_LEN = TOPIC_DESC_MAX;
export const TOPIC_CONTEXT_NOTE_MAX = 200;
export const TOPIC_NOTE_MAX_LEN = TOPIC_CONTEXT_NOTE_MAX;

export const HANDLE_MIN_LEN = 2;
export const HANDLE_MAX_LEN = 16;
export const HANDLE_RE = /^[a-z0-9_][a-z0-9_-]{1,15}$/;

export const DISPLAY_NAME_MAX_WEIGHT = 16;
export const DISPLAY_NAME_MAX = DISPLAY_NAME_MAX_WEIGHT;
export const DISPLAY_NAME_MAX_LEN = DISPLAY_NAME_MAX;
export const BIO_MAX = 240;
export const BIO_MAX_LEN = BIO_MAX;

export const TIER_LABEL_MAX = 12;
export const TIER_LABEL_MAX_WEIGHT = 24;

export const URL_MAX = 2048;
export const URL_MAX_LEN = URL_MAX;

export const API_KEYS_MAX_ACTIVE = 10;
export const API_KEY_NAME_MAX = 60;
export const WORK_TITLE_MAX = 300;
export const SORT_TITLE_MAX = 200;

export const VALID_TIER_LABEL_KEYS = ['5', '4', '3', '2', '1'] as const;
export type ValidTierLabelKey = (typeof VALID_TIER_LABEL_KEYS)[number];
export type ValidatedTierLabels = Partial<Record<ValidTierLabelKey, string>>;

export function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function isWithinCodePoints(value: string, max: number): boolean {
  return Array.from(value.trim()).length <= max;
}

export function truncateCodePoints(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join('');
}

/**
 * Visual-width weighted length (Twitter/Weibo-style):
 * - Half-width ASCII (U+0000..U+007F) & half-width Katakana (U+FF61..U+FF9F) = 1
 * - Full-width / CJK / Kana / Hangul / full-width punctuation / Emoji = 2
 */
export function weightedTextLength(str: string): number {
  let weight = 0;
  for (const ch of String(str ?? '').replace(/\r\n?/g, '\n').trim()) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (cp <= 0x7f || (cp >= 0xff61 && cp <= 0xff9f)) {
      weight += 1;
    } else {
      weight += 2;
    }
  }
  return weight;
}

export function isWithinWeightedLength(value: string, maxWeight: number): boolean {
  return weightedTextLength(value) <= maxWeight;
}

export function getFirstReviewLine(value: string): string {
  const normalized = String(value ?? '').replace(/\r\n?/g, '\n');
  for (const line of normalized.split('\n')) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

export function truncateToVisualWeight(
  str: string,
  maxWeight: number,
): { text: string; truncated: boolean } {
  const trimmed = String(str ?? '').replace(/\r\n?/g, '\n').trim();
  let weight = 0;
  let out = '';
  for (const ch of trimmed) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    const w = cp <= 0x7f || (cp >= 0xff61 && cp <= 0xff9f) ? 1 : 2;
    if (weight + w > maxWeight) {
      return { text: out.trimEnd(), truncated: true };
    }
    weight += w;
    out += ch;
  }
  return { text: out, truncated: false };
}

export function truncateByWeight(str: string, maxWeight: number): string {
  return truncateToVisualWeight(str, maxWeight).text;
}

export function isWithinUrlLimit(value: string): boolean {
  return value.trim().length <= URL_MAX;
}

export function validateTierLabelsRecord(
  raw: unknown,
): { ok: true; value: ValidatedTierLabels | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'tierLabels must be an object with keys 1–5' };
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > VALID_TIER_LABEL_KEYS.length) {
    return { ok: false, error: 'At most 5 tier labels (keys 1–5) are allowed' };
  }
  const next: ValidatedTierLabels = {};
  for (const [key, val] of entries) {
    if (!(VALID_TIER_LABEL_KEYS as readonly string[]).includes(key)) {
      return { ok: false, error: `Invalid tier label key "${key}" (expected 1–5)` };
    }
    if (typeof val !== 'string') {
      return { ok: false, error: `Tier label for "${key}" must be a string` };
    }
    const trimmed = val.trim();
    if (weightedTextLength(trimmed) > TIER_LABEL_MAX_WEIGHT) {
      return {
        ok: false,
        error: `Tier label for "${key}" must be at most ${TIER_LABEL_MAX} CJK / ${TIER_LABEL_MAX_WEIGHT} ASCII characters`,
      };
    }
    if (trimmed) next[key as ValidTierLabelKey] = trimmed;
  }
  return { ok: true, value: Object.keys(next).length ? next : null };
}

export function parseValidatedTierLabelsInput(
  existing: ValidatedTierLabels | null | undefined,
  body: Record<string, unknown>,
):
  | { ok: true; hasInput: boolean; next: ValidatedTierLabels | null }
  | { ok: false; error: string } {
  const hasRawObj = body.tierLabels !== undefined;
  const hasFieldInputs = VALID_TIER_LABEL_KEYS.some(k => body[`tierLabel_${k}`] !== undefined);
  if (!hasRawObj && !hasFieldInputs) {
    return { ok: true, hasInput: false, next: existing ?? null };
  }

  if (hasRawObj && body.tierLabels === null && !hasFieldInputs) {
    return { ok: true, hasInput: true, next: null };
  }

  let base: ValidatedTierLabels = { ...(existing ?? {}) };
  if (hasRawObj) {
    const validated = validateTierLabelsRecord(body.tierLabels);
    if (!validated.ok) return validated;
    base = { ...(validated.value ?? {}) };
  }

  for (const key of VALID_TIER_LABEL_KEYS) {
    const rawField = body[`tierLabel_${key}`];
    if (rawField === undefined) continue;
    const trimmed = String(rawField).trim();
    if (weightedTextLength(trimmed) > TIER_LABEL_MAX_WEIGHT) {
      return {
        ok: false,
        error: `Tier label for "${key}" must be at most ${TIER_LABEL_MAX} CJK / ${TIER_LABEL_MAX_WEIGHT} ASCII characters`,
      };
    }
    if (trimmed) base[key] = trimmed;
    else delete base[key];
  }

  return { ok: true, hasInput: true, next: Object.keys(base).length ? base : null };
}
