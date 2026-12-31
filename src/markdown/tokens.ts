import type { RecurrenceRule, TaskFormat } from '../types';

export const TASK_LINE_RE = /^(\s*)-\s+\[([ xX])\]\s+(.*)$/;
export const SUB_NOTE_RE = /^(\s+)-\s+(?!\[[ xX]\])(.*)$/;

// Anchor formats: native Obsidian Block ID (`^mi-<id>`) + legacy HTML comment (`<!-- mi:<id> -->`)
export const BLOCK_MI_ID_RE = /(?:^|\s)\^mi-([A-Za-z0-9-]+)(?=\s|$)/;
export const BLOCK_MI_ID_GLOBAL_RE = /(?:^|\s)\^mi-[A-Za-z0-9-]+(?=\s|$)/g;
export const LEGACY_MI_ID_RE = /<!--\s*mi:([^\s>]+)\s*-->/;
export const LEGACY_MI_ID_GLOBAL_RE = /\s*<!--\s*mi:([^\s>]+)\s*-->\s*/g;

// Emoji format tokens
export const EMOJI_DUE_RE = /📅\s*(\d{4}-\d{2}-\d{2})(?:\s+\d{2}:\d{2})?/;
export const LEGACY_REMIND_TIME_RE = /⏰\s*\d{2}:\d{2}/;
export const EMOJI_CREATED_RE = /➕\s*(\d{4}-\d{2}-\d{2})/;
export const EMOJI_DONE_RE = /✅\s*(\d{4}-\d{2}-\d{2})/;
export const EMOJI_RECURRENCE_RE =
  /🔁\s*(every\s+(?:day|weekday|week|month|year))\b/i;

// Dataview format tokens (bracket & paren inline fields supported by Obsidian Tasks)
export const DV_DUE_RE =
  /[[(]due::\s*(\d{4}-\d{2}-\d{2})(?:\s+\d{2}:\d{2})?[\])]/i;
export const DV_CREATED_RE = /[[(]created::\s*(\d{4}-\d{2}-\d{2})[\])]/i;
export const DV_DONE_RE = /[[(]completion::\s*(\d{4}-\d{2}-\d{2})[\])]/i;
export const DV_RECURRENCE_RE =
  /[[(]repeat::\s*(every\s+(?:day|weekday|week|month|year))\s*[\])]/i;

// Obsidian Tasks private metadata tokens to strip only when extracting clean title for Xiaomi
export const TASKS_PRIVATE_EMOJI_RE =
  /(?:⏫|🔼|🔽|⏬|🔺|🛫\s*\d{4}-\d{2}-\d{2}|⏳\s*\d{4}-\d{2}-\d{2}|❌\s*\d{4}-\d{2}-\d{2}|🆔\s*\S+|⛔\s*\S+|🔁\s*[^📅➕✅🛫⏳❌⏰#<\n^]+)/gu;
export const TASKS_PRIVATE_DV_RE =
  /[[(](?:priority|start|scheduled|cancelled|id|dependsOn|repeat)::\s*[^\])\n]+[\])]/gi;

export const RECURRENCE_TO_TEXT: Record<Exclude<RecurrenceRule, null>, string> =
  {
    daily: 'every day',
    weekday: 'every weekday',
    weekly: 'every week',
    monthly: 'every month',
    yearly: 'every year',
  };

export function parseRecurrenceText(raw: string): RecurrenceRule {
  const lower = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (lower === 'every day') return 'daily';
  if (lower === 'every weekday') return 'weekday';
  if (lower === 'every week') return 'weekly';
  if (lower === 'every month') return 'monthly';
  if (lower === 'every year') return 'yearly';
  return null;
}

export function formatLocalDate(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseLocalDateTime(
  dateStr: string,
  timeStr?: string,
): number | null {
  const parts = dateStr.split('-').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null;
  const year = parts[0]!;
  const month = parts[1]!;
  const day = parts[2]!;
  let hour = 0;
  let minute = 0;
  if (timeStr) {
    const tParts = timeStr.split(':').map((n) => Number.parseInt(n, 10));
    if (tParts.length === 2 && !tParts.some((n) => Number.isNaN(n))) {
      hour = tParts[0]!;
      minute = tParts[1]!;
    }
  }
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

export function formatDueToken(
  dueAt: number | null,
  taskFormat: TaskFormat,
): string {
  if (!dueAt || dueAt <= 0) return '';
  const dateStr = formatLocalDate(dueAt);
  return taskFormat === 'dataview' ? `[due:: ${dateStr}]` : `📅 ${dateStr}`;
}

export function formatRecurrenceToken(
  recurrence: RecurrenceRule,
  taskFormat: TaskFormat,
): string {
  if (!recurrence) return '';
  const text = RECURRENCE_TO_TEXT[recurrence];
  return taskFormat === 'dataview' ? `[repeat:: ${text}]` : `🔁 ${text}`;
}

export function formatCreatedToken(
  createdAt: number,
  taskFormat: TaskFormat,
): string {
  const dateStr = formatLocalDate(createdAt);
  return taskFormat === 'dataview' ? `[created:: ${dateStr}]` : `➕ ${dateStr}`;
}

export function formatDoneToken(
  dateStr: string,
  taskFormat: TaskFormat,
): string {
  return taskFormat === 'dataview'
    ? `[completion:: ${dateStr}]`
    : `✅ ${dateStr}`;
}

export function formatMiAnchor(miId: string): string {
  return `^mi-${miId}`;
}

export function stripMiAnchors(text: string): string {
  return text
    .replace(LEGACY_MI_ID_GLOBAL_RE, ' ')
    .replace(BLOCK_MI_ID_GLOBAL_RE, ' ');
}

export function extractMiId(body: string): string | null {
  const blockMatch = body.match(BLOCK_MI_ID_RE);
  if (blockMatch?.[1]) return blockMatch[1];
  const legacyMatch = body.match(LEGACY_MI_ID_RE);
  return legacyMatch?.[1] ?? null;
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeDefaultTag(defaultTag: string): string {
  const trimmed = defaultTag.trim();
  if (!trimmed) return '';
  return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
}

export function hasTagToken(text: string, normalizedTag: string): boolean {
  if (!normalizedTag) return false;
  const re = new RegExp(`(?:^|\\s)${escapeRegExp(normalizedTag)}(?=\\s|$)`);
  return re.test(text);
}

export function stripTagToken(text: string, normalizedTag: string): string {
  if (!normalizedTag) return text;
  const re = new RegExp(
    `(?:^|\\s)${escapeRegExp(normalizedTag)}(?=\\s|$)`,
    'g',
  );
  return text.replace(re, ' ');
}

export function patchDefaultTagInBody(
  body: string,
  defaultTag: string,
  previousDefaultTag = '',
): string {
  const normalizedTag = normalizeDefaultTag(defaultTag);
  const normalizedPrev = normalizeDefaultTag(previousDefaultTag);

  let next = body;
  if (normalizedPrev && normalizedPrev !== normalizedTag) {
    next = stripTagToken(next, normalizedPrev).replace(/\s+/g, ' ').trim();
  }

  if (!normalizedTag || hasTagToken(next, normalizedTag)) {
    return next;
  }
  const metaIndex = next.search(
    /(?:^|\s)(?:🔁|➕|📅|✅|[[(](?:repeat|created|due|completion)::)/i,
  );
  if (metaIndex >= 0) {
    const before = next.slice(0, metaIndex).trimEnd();
    const after = next.slice(metaIndex).trimStart();
    return before
      ? `${before} ${normalizedTag} ${after}`
      : `${normalizedTag} ${after}`;
  }
  return `${next} ${normalizedTag}`;
}

export function extractCleanTitle(
  body: string,
  defaultTag = '',
  previousDefaultTag = '',
): string {
  let text = stripMiAnchors(body);
  text = text.replace(EMOJI_DUE_RE, ' ');
  text = text.replace(DV_DUE_RE, ' ');
  text = text.replace(LEGACY_REMIND_TIME_RE, ' ');
  text = text.replace(EMOJI_CREATED_RE, ' ');
  text = text.replace(DV_CREATED_RE, ' ');
  text = text.replace(EMOJI_DONE_RE, ' ');
  text = text.replace(DV_DONE_RE, ' ');
  text = text.replace(EMOJI_RECURRENCE_RE, ' ');
  text = text.replace(DV_RECURRENCE_RE, ' ');
  text = text.replace(TASKS_PRIVATE_EMOJI_RE, ' ');
  text = text.replace(TASKS_PRIVATE_DV_RE, ' ');
  const normalizedTag = normalizeDefaultTag(defaultTag);
  if (normalizedTag) {
    text = stripTagToken(text, normalizedTag);
  }
  const normalizedPrev = normalizeDefaultTag(previousDefaultTag);
  if (normalizedPrev && normalizedPrev !== normalizedTag) {
    text = stripTagToken(text, normalizedPrev);
  }
  return text.replace(/\s+/g, ' ').trim();
}
