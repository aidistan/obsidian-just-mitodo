import type { RecurrenceRule, RemoteTodoItem, TaskFormat } from '../types';
import type { ParsedLocalTask } from './parser';
import {
  DV_CREATED_RE,
  DV_DONE_RE,
  DV_DUE_RE,
  DV_RECURRENCE_RE,
  EMOJI_CREATED_RE,
  EMOJI_DONE_RE,
  EMOJI_DUE_RE,
  EMOJI_RECURRENCE_RE,
  escapeRegExp,
  formatCreatedToken,
  formatDoneToken,
  formatDueToken,
  formatLocalDate,
  formatMiAnchor,
  formatRecurrenceToken,
  hasTagToken,
  LEGACY_REMIND_TIME_RE,
  normalizeDefaultTag,
  patchDefaultTagInBody,
  stripMiAnchors,
  TASK_LINE_RE,
  TASKS_PRIVATE_DV_RE,
  TASKS_PRIVATE_EMOJI_RE,
} from './tokens';

export interface FormatTaskOptions {
  taskFormat: TaskFormat;
  writeCreatedDate: boolean;
  defaultTag: string;
  previousDefaultTag?: string;
}

export interface LineEdit {
  start: number;
  end: number;
  replacement: string[];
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

/**
 * Apply in-place line edits and section appends to document lines,
 * returning the normalized Markdown text.
 */
export function applyLineEdits(
  originalLines: string[],
  edits: LineEdit[],
  appends: string[][],
  sectionHeading: string,
  hasSectionHeading: boolean,
  sectionEndLine: number,
): string {
  const lines = [...originalLines];

  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let endShift = 0;
  for (const edit of sorted) {
    const deleteCount = edit.end - edit.start + 1;
    lines.splice(edit.start, deleteCount, ...edit.replacement);
    if (edit.start <= sectionEndLine) {
      endShift += edit.replacement.length - deleteCount;
    }
  }

  if (appends.length > 0) {
    const flatAppends = appends.flat();
    const targetHeading = sectionHeading.trim();
    if (targetHeading && !hasSectionHeading) {
      if (lines.length > 0 && (lines[lines.length - 1] ?? '').trim() !== '') {
        lines.push('');
      }
      lines.push(targetHeading, '', ...flatAppends);
    } else {
      const insertAt = Math.min(
        Math.max(0, sectionEndLine + endShift),
        lines.length,
      );
      lines.splice(insertAt, 0, ...flatAppends);
    }
  }

  const result = lines.join('\n').replace(/\n*$/, '\n');
  return result === '\n' ? '' : result;
}
