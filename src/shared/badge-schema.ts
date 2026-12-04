export const BADGE_ICON_KEYS = [
  'steam',
  'bangumi',
  'douban',
  'bilibili',
  'vndb',
  'tmdb',
  'qidian',
  'weread',
  'dlsite',
  'fanza',
  'spotify',
  'netease',
  'game',
  'film',
  'book',
  'music',
  'globe',
] as const;

export type BadgeIconKey = (typeof BADGE_ICON_KEYS)[number];

const BADGE_ICON_KEY_SET: ReadonlySet<string> = new Set(BADGE_ICON_KEYS);
const ALLOWED_BADGE_KEYS: ReadonlySet<string> = new Set(['label', 'bg', 'fg', 'icon']);

export const BADGE_LABEL_REGEX = /^[A-Za-z0-9.+]{1,3}(?![\s\S])/;
export const BADGE_LABEL_RE = BADGE_LABEL_REGEX;
export const BADGE_HEX_REGEX = /^#[0-9A-Fa-f]{6}(?![\s\S])/;
export const BADGE_HEX_COLOR_RE = BADGE_HEX_REGEX;

export interface DeclarativeRuleBadge {
  label: string;
  bg: string;
  fg: string;
  icon?: BadgeIconKey;
}

export const DEFAULT_UNVERIFIED_BADGE: DeclarativeRuleBadge = Object.freeze({
  label: 'WEB',
  bg: '#334155',
  fg: '#FFFFFF',
  icon: 'globe',
});

export type RuleBadgeValidationResult =
  | { ok: true; badge: DeclarativeRuleBadge }
  | { ok: false; error: string };

export function validateRuleBadge(input: unknown): RuleBadgeValidationResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Badge must be a plain object' };
  }
  const record = input as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_BADGE_KEYS.has(key)) {
      return { ok: false, error: `Unsupported badge key "${key}"` };
    }
  }
  const { label, bg, fg, icon } = record;
  if (typeof label !== 'string' || !BADGE_LABEL_REGEX.test(label)) {
    return { ok: false, error: 'Badge label must be 1-3 ASCII characters (A-Z, a-z, 0-9, ., +)' };
  }
  if (typeof bg !== 'string' || !BADGE_HEX_REGEX.test(bg)) {
    return { ok: false, error: 'Badge bg must be a 6-digit hex color' };
  }
  if (typeof fg !== 'string' || !BADGE_HEX_REGEX.test(fg)) {
    return { ok: false, error: 'Badge fg must be a 6-digit hex color' };
  }
  if (icon !== undefined) {
    if (typeof icon !== 'string' || !BADGE_ICON_KEY_SET.has(icon)) {
      return { ok: false, error: 'Badge icon must be an allowlisted built-in icon key' };
    }
    return { ok: true, badge: { label, bg, fg, icon: icon as BadgeIconKey } };
  }
  return { ok: true, badge: { label, bg, fg } };
}

export function isValidRuleBadge(badge: unknown): badge is DeclarativeRuleBadge {
  return validateRuleBadge(badge).ok;
}
