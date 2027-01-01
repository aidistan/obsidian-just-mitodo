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

const EMOJI_DUE_GLOBAL_RE = new RegExp(EMOJI_DUE_RE.source, 'g');
const DV_DUE_GLOBAL_RE = new RegExp(DV_DUE_RE.source, 'gi');
const LEGACY_REMIND_TIME_GLOBAL_RE = new RegExp(
  LEGACY_REMIND_TIME_RE.source,
  'g',
);
const EMOJI_CREATED_GLOBAL_RE = new RegExp(EMOJI_CREATED_RE.source, 'g');
const DV_CREATED_GLOBAL_RE = new RegExp(DV_CREATED_RE.source, 'gi');
const EMOJI_DONE_GLOBAL_RE = new RegExp(EMOJI_DONE_RE.source, 'g');
const DV_DONE_GLOBAL_RE = new RegExp(DV_DONE_RE.source, 'gi');
const EMOJI_RECURRENCE_GLOBAL_RE = new RegExp(EMOJI_RECURRENCE_RE.source, 'gi');
const DV_RECURRENCE_GLOBAL_RE = new RegExp(DV_RECURRENCE_RE.source, 'gi');

// Obsidian Tasks private metadata tokens to strip only when extracting clean title for Xiaomi.
// Custom 🔁 recurrence matches structured English Tasks phrases (e.g. "every 2 weeks on Monday, Wednesday when done",
// "every 3rd Friday of the month", "every January 15") so leading/inline 🔁 won't swallow following task title text.
const TASKS_RECURRENCE_PHRASE_PATTERN =
  '🔁\\s*every(?:\\s+(?:other|\\d+(?:st|nd|rd|th)?|first|second|third|fourth|fifth|last))?\\s+(?:days?|weekdays?|weeks?|months?|years?|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|mon|tue|wed|thu|fri|sat|sun|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)(?:(?:,\\s*|\\s+)(?:on|of|the|in|and|\\d+(?:st|nd|rd|th)?|first|second|third|fourth|fifth|last|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|mon|tue|wed|thu|fri|sat|sun|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec|days?|weekdays?|weeks?|months?|years?))*(?:\\s+when\\s+done)?\\b';

export const TASKS_PRIVATE_EMOJI_RE = new RegExp(
  `(?:⏫|🔼|🔽|⏬|🔺|🛫\\s*\\d{4}-\\d{2}-\\d{2}|⏳\\s*\\d{4}-\\d{2}-\\d{2}|❌\\s*\\d{4}-\\d{2}-\\d{2}|🆔\\s*\\S+|⛔\\s*\\S+|${TASKS_RECURRENCE_PHRASE_PATTERN})`,
  'giu',
);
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
  const dateMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(dateStr.trim());
  if (!dateMatch) return null;
  const year = Number.parseInt(dateMatch[1]!, 10);
  const month = Number.parseInt(dateMatch[2]!, 10);
  const day = Number.parseInt(dateMatch[3]!, 10);
  let hour = 0;
  let minute = 0;
  if (timeStr !== undefined) {
    const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
    if (!timeMatch) return null;
    hour = Number.parseInt(timeMatch[1]!, 10);
    minute = Number.parseInt(timeMatch[2]!, 10);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  }
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null;
  }
  return date.getTime();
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
  text = text.replace(EMOJI_DUE_GLOBAL_RE, ' ');
  text = text.replace(DV_DUE_GLOBAL_RE, ' ');
  text = text.replace(LEGACY_REMIND_TIME_GLOBAL_RE, ' ');
  text = text.replace(EMOJI_CREATED_GLOBAL_RE, ' ');
  text = text.replace(DV_CREATED_GLOBAL_RE, ' ');
  text = text.replace(EMOJI_DONE_GLOBAL_RE, ' ');
  text = text.replace(DV_DONE_GLOBAL_RE, ' ');
  text = text.replace(EMOJI_RECURRENCE_GLOBAL_RE, ' ');
  text = text.replace(DV_RECURRENCE_GLOBAL_RE, ' ');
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
