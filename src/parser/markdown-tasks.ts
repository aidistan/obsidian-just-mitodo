import { simpleHash } from '../crypto';
import type {
  RecurrenceRule,
  RemoteSubtaskItem,
  RemoteTodoItem,
  TaskFormat,
} from '../types';

export interface ParsedLocalTask {
  miId: string | null;
  lineStart: number;
  lineEnd: number;
  indent: string;
  completed: boolean;
  title: string;
  dueAt: number | null;
  recurrence: RecurrenceRule;
  createdDate: string | null;
  doneDate: string | null;
  rawLine: string;
  subtasks: RemoteSubtaskItem[];
  notes: string[];
}

export interface ParsedDocument {
  lines: string[];
  sectionStartLine: number;
  sectionEndLine: number;
  hasSectionHeading: boolean;
  tasks: ParsedLocalTask[];
}

export interface FormatTaskOptions {
  taskFormat: TaskFormat;
  writeCreatedDate: boolean;
  defaultTag: string;
  previousDefaultTag?: string;
}

const TASK_LINE_RE = /^(\s*)-\s+\[([ xX])\]\s+(.*)$/;
const SUB_NOTE_RE = /^(\s+)-\s+(?!\[[ xX]\])(.*)$/;

// Anchor formats: native Obsidian Block ID (`^mi-<id>`) + legacy HTML comment (`<!-- mi:<id> -->`)
const BLOCK_MI_ID_RE = /(?:^|\s)\^mi-([A-Za-z0-9-]+)(?=\s|$)/;
const BLOCK_MI_ID_GLOBAL_RE = /(?:^|\s)\^mi-[A-Za-z0-9-]+(?=\s|$)/g;
const LEGACY_MI_ID_RE = /<!--\s*mi:([^\s>]+)\s*-->/;
const LEGACY_MI_ID_GLOBAL_RE = /\s*<!--\s*mi:([^\s>]+)\s*-->\s*/g;

// Emoji format tokens
const EMOJI_DUE_RE = /📅\s*(\d{4}-\d{2}-\d{2})(?:\s+\d{2}:\d{2})?/;
const LEGACY_REMIND_TIME_RE = /⏰\s*\d{2}:\d{2}/;
const EMOJI_CREATED_RE = /➕\s*(\d{4}-\d{2}-\d{2})/;
const EMOJI_DONE_RE = /✅\s*(\d{4}-\d{2}-\d{2})/;
const EMOJI_RECURRENCE_RE =
  /🔁\s*(every\s+(?:day|weekday|week|month|year))\b/i;

// Dataview format tokens (bracket & paren inline fields supported by Obsidian Tasks)
const DV_DUE_RE = /[[(]due::\s*(\d{4}-\d{2}-\d{2})(?:\s+\d{2}:\d{2})?[\])]/i;
const DV_CREATED_RE = /[[(]created::\s*(\d{4}-\d{2}-\d{2})[\])]/i;
const DV_DONE_RE = /[[(]completion::\s*(\d{4}-\d{2}-\d{2})[\])]/i;
const DV_RECURRENCE_RE =
  /[[(]repeat::\s*(every\s+(?:day|weekday|week|month|year))\s*[\])]/i;

// Obsidian Tasks private metadata tokens to strip only when extracting clean title for Xiaomi
const TASKS_PRIVATE_EMOJI_RE =
  /(?:⏫|🔼|🔽|⏬|🔺|🛫\s*\d{4}-\d{2}-\d{2}|⏳\s*\d{4}-\d{2}-\d{2}|❌\s*\d{4}-\d{2}-\d{2}|🆔\s*\S+|⛔\s*\S+|🔁\s*[^📅➕✅🛫⏳❌⏰#<\n^]+)/gu;
const TASKS_PRIVATE_DV_RE =
  /[[(](?:priority|start|scheduled|cancelled|id|dependsOn|repeat)::\s*[^\])\n]+[\])]/gi;

const RECURRENCE_TO_TEXT: Record<Exclude<RecurrenceRule, null>, string> = {
  daily: 'every day',
  weekday: 'every weekday',
  weekly: 'every week',
  monthly: 'every month',
  yearly: 'every year',
};

function parseRecurrenceText(raw: string): RecurrenceRule {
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

function stripMiAnchors(text: string): string {
  return text
    .replace(LEGACY_MI_ID_GLOBAL_RE, ' ')
    .replace(BLOCK_MI_ID_GLOBAL_RE, ' ');
}

function extractMiId(body: string): string | null {
  const blockMatch = body.match(BLOCK_MI_ID_RE);
  if (blockMatch?.[1]) return blockMatch[1];
  const legacyMatch = body.match(LEGACY_MI_ID_RE);
  return legacyMatch?.[1] ?? null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeDefaultTag(defaultTag: string): string {
  const trimmed = defaultTag.trim();
  if (!trimmed) return '';
  return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
}

function hasTagToken(text: string, normalizedTag: string): boolean {
  if (!normalizedTag) return false;
  const re = new RegExp(`(?:^|\\s)${escapeRegExp(normalizedTag)}(?=\\s|$)`);
  return re.test(text);
}

function stripTagToken(text: string, normalizedTag: string): string {
  if (!normalizedTag) return text;
  const re = new RegExp(`(?:^|\\s)${escapeRegExp(normalizedTag)}(?=\\s|$)`, 'g');
  return text.replace(re, ' ');
}

function patchDefaultTagInBody(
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

function getHeadingLevel(line: string): number {
  const m = line.match(/^(#{1,6})\s+/);
  return m && m[1] ? m[1].length : 0;
}

function findSyncSectionBounds(
  lines: string[],
  sectionHeading: string,
): { start: number; end: number; found: boolean } {
  // Skip YAML frontmatter if present
  let contentStart = 0;
  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i]?.trim() === '---') {
        contentStart = i + 1;
        break;
      }
    }
  }

  const target = sectionHeading.trim();
  if (!target) {
    return { start: contentStart, end: lines.length, found: true };
  }

  const targetLevel = getHeadingLevel(target);
  for (let i = contentStart; i < lines.length; i++) {
    if ((lines[i] ?? '').trim() === target) {
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        const lvl = getHeadingLevel(lines[j] ?? '');
        if (lvl > 0 && (targetLevel === 0 || lvl <= targetLevel)) {
          end = j;
          break;
        }
      }
      return { start: i + 1, end, found: true };
    }
  }

  return { start: lines.length, end: lines.length, found: false };
}

export function parseDocumentTasks(
  content: string,
  sectionHeading = '',
  defaultTag = '',
  previousDefaultTag = '',
): ParsedDocument {
  const lines = content === '' ? [] : content.split(/\r?\n/);
  const bounds = findSyncSectionBounds(lines, sectionHeading);
  const tasks: ParsedLocalTask[] = [];

  if (!bounds.found) {
    return {
      lines,
      sectionStartLine: bounds.start,
      sectionEndLine: bounds.end,
      hasSectionHeading: false,
      tasks,
    };
  }

  let i = bounds.start;
  while (i < bounds.end) {
    const line = lines[i] ?? '';
    const match = line.match(TASK_LINE_RE);
    if (!match) {
      i += 1;
      continue;
    }

    const indent = match[1] ?? '';
    const checkChar = match[2] ?? ' ';
    const body = match[3] ?? '';

    // Only treat top-level tasks (relative to zero indent) as main todos
    if (indent.length > 0) {
      i += 1;
      continue;
    }

    const miId = extractMiId(body);

    const dueDateStr =
      body.match(EMOJI_DUE_RE)?.[1] ?? body.match(DV_DUE_RE)?.[1];
    const dueAt = dueDateStr ? parseLocalDateTime(dueDateStr) : null;

    const recStr =
      body.match(EMOJI_RECURRENCE_RE)?.[1] ?? body.match(DV_RECURRENCE_RE)?.[1];
    const recurrence = recStr ? parseRecurrenceText(recStr) : null;

    const createdDate =
      body.match(EMOJI_CREATED_RE)?.[1] ??
      body.match(DV_CREATED_RE)?.[1] ??
      null;
    const doneDate =
      body.match(EMOJI_DONE_RE)?.[1] ?? body.match(DV_DONE_RE)?.[1] ?? null;

    const subtasks: RemoteSubtaskItem[] = [];
    const notes: string[] = [];

    let j = i + 1;
    while (j < bounds.end) {
      const subLine = lines[j] ?? '';
      const subTaskMatch = subLine.match(TASK_LINE_RE);
      if (subTaskMatch && (subTaskMatch[1] ?? '').length > indent.length) {
        subtasks.push({
          title: (subTaskMatch[3] ?? '').trim(),
          completed: (subTaskMatch[2] ?? ' ').toLowerCase() === 'x',
        });
        j += 1;
        continue;
      }
      const subNoteMatch = subLine.match(SUB_NOTE_RE);
      if (subNoteMatch && (subNoteMatch[1] ?? '').length > indent.length) {
        const noteText = (subNoteMatch[2] ?? '').trim();
        if (noteText) notes.push(noteText);
        j += 1;
        continue;
      }
      break;
    }

    tasks.push({
      miId,
      lineStart: i,
      lineEnd: j - 1,
      indent,
      completed: checkChar.toLowerCase() === 'x',
      title: extractCleanTitle(body, defaultTag, previousDefaultTag),
      dueAt,
      recurrence,
      createdDate,
      doneDate,
      rawLine: line,
      subtasks,
      notes,
    });

    i = j;
  }

  return {
    lines,
    sectionStartLine: bounds.start,
    sectionEndLine: bounds.end,
    hasSectionHeading: true,
    tasks,
  };
}

export function computeSubtasksHash(subtasks: RemoteSubtaskItem[]): string {
  const normalized = subtasks
    .map((s) => `${s.completed ? '1' : '0'}:${s.title.trim()}`)
    .join('\n');
  return simpleHash(normalized);
}

export function computeTaskContentHash(input: {
  title: string;
  completed: boolean;
  dueAt: number | null;
  recurrence: RecurrenceRule;
  subtasks: RemoteSubtaskItem[];
  notes: string[];
}): string {
  // Normalize dueAt to local date (YYYY-MM-DD) since Obsidian Tasks stores date-only due dates
  const dueDateKey = input.dueAt ? formatLocalDate(input.dueAt) : '';
  const payload = JSON.stringify({
    t: input.title.trim(),
    c: input.completed ? 1 : 0,
    d: dueDateKey,
    r: input.recurrence ?? '',
    s: computeSubtasksHash(input.subtasks),
    n: input.notes.map((n) => n.trim()),
  });
  return simpleHash(payload);
}

export function formatRemoteTaskLines(
  remote: RemoteTodoItem,
  options: FormatTaskOptions,
): string[] {
  const checkbox = remote.completed ? '[x]' : '[ ]';
  const parts: string[] = [`- ${checkbox} ${remote.title.trim()}`];

  const normalizedTag = normalizeDefaultTag(options.defaultTag);
  if (normalizedTag && !hasTagToken(remote.title, normalizedTag)) {
    parts.push(normalizedTag);
  }

  const recToken = formatRecurrenceToken(remote.recurrence, options.taskFormat);
  if (recToken) parts.push(recToken);

  if (options.writeCreatedDate && remote.createdAt > 0) {
    parts.push(formatCreatedToken(remote.createdAt, options.taskFormat));
  }

  const dueToken = formatDueToken(remote.dueAt, options.taskFormat);
  if (dueToken) parts.push(dueToken);

  if (remote.completed) {
    const doneTs = remote.completedAt || remote.updatedAt || Date.now();
    parts.push(formatDoneToken(formatLocalDate(doneTs), options.taskFormat));
  }

  parts.push(formatMiAnchor(remote.id));

  const out: string[] = [parts.join(' ')];

  for (const sub of remote.subtasks) {
    out.push(`    - [${sub.completed ? 'x' : ' '}] ${sub.title.trim()}`);
  }
  for (const note of remote.notes) {
    out.push(`    - ${note.trim()}`);
  }

  return out;
}

function replaceDualFormatToken(
  body: string,
  emojiRe: RegExp,
  dvRe: RegExp,
  nextToken: string,
  appendIfMissing: boolean,
): string {
  const hasEmoji = emojiRe.test(body);
  const hasDv = dvRe.test(body);
  if (hasEmoji || hasDv) {
    let next = body;
    if (hasEmoji) {
      next = next.replace(emojiRe, nextToken);
      if (hasDv) next = next.replace(dvRe, '');
    } else {
      next = next.replace(dvRe, nextToken);
    }
    return next;
  }
  if (appendIfMissing && nextToken) {
    return `${body} ${nextToken}`;
  }
  return body;
}

function patchDueTokenInBody(
  body: string,
  dueAt: number | null,
  taskFormat: TaskFormat,
  appendIfMissing: boolean,
): string {
  const nextDueToken = formatDueToken(dueAt, taskFormat);
  const hadDue = EMOJI_DUE_RE.test(body) || DV_DUE_RE.test(body);
  let next = replaceDualFormatToken(
    body,
    EMOJI_DUE_RE,
    DV_DUE_RE,
    nextDueToken,
    appendIfMissing,
  );
  if (hadDue) {
    next = next.replace(LEGACY_REMIND_TIME_RE, '');
  }
  return next;
}

function patchRecurrenceTokenInBody(
  body: string,
  recurrence: RecurrenceRule,
  taskFormat: TaskFormat,
  mode: 'patch' | 'reformat',
): string {
  const nextRecToken = formatRecurrenceToken(recurrence, taskFormat);
  if (mode === 'reformat') {
    if (!nextRecToken) return body;
    return replaceDualFormatToken(
      body,
      EMOJI_RECURRENCE_RE,
      DV_RECURRENCE_RE,
      nextRecToken,
      false,
    );
  }
  return replaceDualFormatToken(
    body,
    EMOJI_RECURRENCE_RE,
    DV_RECURRENCE_RE,
    nextRecToken,
    Boolean(nextRecToken),
  );
}

function patchDoneTokenInBody(
  body: string,
  completed: boolean,
  fallbackDoneTs: number | undefined,
  taskFormat: TaskFormat,
  mode: 'patch' | 'reformat',
): string {
  const existingEmojiDone = body.match(EMOJI_DONE_RE);
  const existingDvDone = body.match(DV_DONE_RE);
  const existingDoneDate = existingEmojiDone?.[1] ?? existingDvDone?.[1];

  if (mode === 'reformat') {
    if (!existingDoneDate) return body;
    const nextDoneToken = formatDoneToken(existingDoneDate, taskFormat);
    return replaceDualFormatToken(
      body,
      EMOJI_DONE_RE,
      DV_DONE_RE,
      nextDoneToken,
      false,
    );
  }

  if (!completed) {
    return replaceDualFormatToken(body, EMOJI_DONE_RE, DV_DONE_RE, '', false);
  }

  const doneDateStr =
    existingDoneDate ?? formatLocalDate(fallbackDoneTs || Date.now());
  const nextDoneToken = formatDoneToken(doneDateStr, taskFormat);
  return replaceDualFormatToken(
    body,
    EMOJI_DONE_RE,
    DV_DONE_RE,
    nextDoneToken,
    true,
  );
}

function patchCreatedTokenInBody(
  body: string,
  writeCreatedDate: boolean,
  taskFormat: TaskFormat,
  fallbackCreatedAt?: number,
): string {
  const existingEmoji = body.match(EMOJI_CREATED_RE);
  const existingDv = body.match(DV_CREATED_RE);

  if (!writeCreatedDate) {
    return replaceDualFormatToken(
      body,
      EMOJI_CREATED_RE,
      DV_CREATED_RE,
      '',
      false,
    );
  }

  const existingDateStr = existingEmoji?.[1] ?? existingDv?.[1];
  const dateStr =
    existingDateStr ??
    (fallbackCreatedAt && fallbackCreatedAt > 0
      ? formatLocalDate(fallbackCreatedAt)
      : null);
  if (!dateStr) return body;

  const nextToken =
    taskFormat === 'dataview' ? `[created:: ${dateStr}]` : `➕ ${dateStr}`;
  return replaceDualFormatToken(
    body,
    EMOJI_CREATED_RE,
    DV_CREATED_RE,
    nextToken,
    true,
  );
}

function extractPreservedMetadataTokens(
  body: string,
  remoteTitle: string,
  defaultTag = '',
  previousDefaultTag = '',
): string[] {
  const patterns: RegExp[] = [
    new RegExp(EMOJI_DUE_RE.source, 'g'),
    new RegExp(DV_DUE_RE.source, 'gi'),
    new RegExp(LEGACY_REMIND_TIME_RE.source, 'g'),
    new RegExp(EMOJI_CREATED_RE.source, 'g'),
    new RegExp(DV_CREATED_RE.source, 'gi'),
    new RegExp(EMOJI_DONE_RE.source, 'g'),
    new RegExp(DV_DONE_RE.source, 'gi'),
    new RegExp(EMOJI_RECURRENCE_RE.source, 'gi'),
    new RegExp(DV_RECURRENCE_RE.source, 'gi'),
    new RegExp(TASKS_PRIVATE_EMOJI_RE.source, 'gu'),
    new RegExp(TASKS_PRIVATE_DV_RE.source, 'gi'),
    /\[\[[^\]]+\]\]/g,
    /(?:^|\s)#[^\s#]+(?=\s|$)/g,
  ];

  const normalizedTag = normalizeDefaultTag(defaultTag);
  if (normalizedTag) {
    patterns.push(
      new RegExp(`(?:^|\\s)${escapeRegExp(normalizedTag)}(?=\\s|$)`, 'g'),
    );
  }
  const normalizedPrev = normalizeDefaultTag(previousDefaultTag);
  if (normalizedPrev && normalizedPrev !== normalizedTag) {
    patterns.push(
      new RegExp(`(?:^|\\s)${escapeRegExp(normalizedPrev)}(?=\\s|$)`, 'g'),
    );
  }

  const spans: Array<{ start: number; end: number; text: string }> = [];
  for (const re of patterns) {
    for (const match of body.matchAll(re)) {
      const rawStart = match.index;
      if (rawStart === undefined) continue;
      const text = match[0];
      const leadingWs = text.length - text.trimStart().length;
      const trimmed = text.trim();
      if (!trimmed) continue;
      const start = rawStart + leadingWs;
      const end = start + trimmed.length;
      // Avoid duplicating tags/wikilinks already present in the new remote title
      if (
        (trimmed.startsWith('#') || trimmed.startsWith('[[')) &&
        remoteTitle.includes(trimmed)
      ) {
        continue;
      }
      const overlaps = spans.some((s) => start < s.end && end > s.start);
      if (!overlaps) {
        spans.push({ start, end, text: trimmed });
      }
    }
  }

  spans.sort((a, b) => a.start - b.start);
  return spans.map((s) => s.text);
}

function replaceTitleInBody(
  body: string,
  localTitle: string,
  remoteTitle: string,
  defaultTag = '',
  previousDefaultTag = '',
): string {
  const trimmedRemote = remoteTitle.trim();
  if (!localTitle || localTitle === trimmedRemote) {
    return body;
  }

  const idx = body.indexOf(localTitle);
  if (idx >= 0) {
    return (
      body.slice(0, idx) + trimmedRemote + body.slice(idx + localTitle.length)
    );
  }

  // Fallback when title text was split by inline metadata or extra whitespace:
  // rebuild from the new remote title plus all preserved metadata tokens so old title fragments do not remain.
  const preservedTokens = extractPreservedMetadataTokens(
    body,
    trimmedRemote,
    defaultTag,
    previousDefaultTag,
  );
  return preservedTokens.length > 0
    ? `${trimmedRemote} ${preservedTokens.join(' ')}`
    : trimmedRemote;
}

/**
 * Losslessly patch an existing Obsidian task line with updated fields from Xiaomi,
 * preserving all Obsidian-private metadata (priorities, tags, wikilinks, start/scheduled dates)
 * while updating changed sync fields using the active Obsidian Tasks format and migrating
 * legacy `<!-- mi:ID -->` anchors to native `^mi-<id>` block IDs.
 */
export function patchLocalTaskLines(
  local: ParsedLocalTask,
  remote: RemoteTodoItem,
  options: FormatTaskOptions,
): string[] {
  const match = local.rawLine.match(TASK_LINE_RE);
  if (!match) {
    return formatRemoteTaskLines(remote, options);
  }

  const indent = match[1] ?? '';
  let body = match[3] ?? '';

  // 1. Strip existing anchor (block ID or legacy HTML comment)
  body = stripMiAnchors(body).trim();

  // 2. Replace title portion while keeping private metadata tokens intact
  body = replaceTitleInBody(
    body,
    local.title,
    remote.title,
    options.defaultTag,
    options.previousDefaultTag,
  );

  // 2.5 Ensure defaultTag is present locally without duplicating (and replace old defaultTag)
  body = patchDefaultTagInBody(
    body,
    options.defaultTag,
    options.previousDefaultTag,
  );

  // 3. Patch due date token (remove any legacy HH:mm / reminder emoji)
  body = patchDueTokenInBody(body, remote.dueAt, options.taskFormat, true);

  // 4. Patch known Xiaomi recurrence token (preserve custom Obsidian-only recurrence untouched)
  body = patchRecurrenceTokenInBody(
    body,
    remote.recurrence,
    options.taskFormat,
    'patch',
  );

  // 5. Patch created date token according to writeCreatedDate & active format
  body = patchCreatedTokenInBody(
    body,
    options.writeCreatedDate,
    options.taskFormat,
    remote.createdAt,
  );

  // 6. Patch completion date token
  body = patchDoneTokenInBody(
    body,
    remote.completed,
    remote.completedAt || remote.updatedAt,
    options.taskFormat,
    'patch',
  );

  const cleanedBody = body.replace(/\s+/g, ' ').trim();
  const checkbox = remote.completed ? '[x]' : '[ ]';
  const mainLine = `${indent}- ${checkbox} ${cleanedBody} ${formatMiAnchor(remote.id)}`;

  const out: string[] = [mainLine];
  const subIndent = `${indent}    `;
  for (const sub of remote.subtasks) {
    out.push(`${subIndent}- [${sub.completed ? 'x' : ' '}] ${sub.title.trim()}`);
  }
  for (const note of remote.notes) {
    out.push(`${subIndent}- ${note.trim()}`);
  }
  return out;
}

/**
 * Normalize an existing local task line's presentation to match current format settings
 * (Emoji/Dataview format, writeCreatedDate toggle, date-only due token, and `^mi-<id>` anchor)
 * without altering task content or Obsidian-private metadata.
 */
export function reformatLocalTaskLine(
  local: ParsedLocalTask,
  options: FormatTaskOptions,
  createdAt?: number,
): string {
  if (!local.miId) return local.rawLine;
  const match = local.rawLine.match(TASK_LINE_RE);
  if (!match) return local.rawLine;

  const indent = match[1] ?? '';
  let body = stripMiAnchors(match[3] ?? '').trim();

  // Ensure defaultTag is present locally without duplicating (and replace old defaultTag)
  body = patchDefaultTagInBody(
    body,
    options.defaultTag,
    options.previousDefaultTag,
  );

  // Normalize due date token (strip legacy HH:mm / reminder emoji)
  body = patchDueTokenInBody(body, local.dueAt, options.taskFormat, false);

  // Normalize known Xiaomi recurrence token
  body = patchRecurrenceTokenInBody(
    body,
    local.recurrence,
    options.taskFormat,
    'reformat',
  );

  // Normalize or remove created date token
  body = patchCreatedTokenInBody(
    body,
    options.writeCreatedDate,
    options.taskFormat,
    createdAt,
  );

  // Normalize completion date token if present
  body = patchDoneTokenInBody(
    body,
    local.completed,
    undefined,
    options.taskFormat,
    'reformat',
  );

  const cleanedBody = body.replace(/\s+/g, ' ').trim();
  const checkbox = local.completed ? '[x]' : '[ ]';
  return `${indent}- ${checkbox} ${cleanedBody} ${formatMiAnchor(local.miId)}`;
}

/**
 * Append `^mi-<id>` to a newly pushed local task line without altering anything else.
 */
export function attachMiIdToLine(rawLine: string, miId: string): string {
  const withoutOld = stripMiAnchors(rawLine).trimEnd();
  return `${withoutOld} ${formatMiAnchor(miId)}`;
}
