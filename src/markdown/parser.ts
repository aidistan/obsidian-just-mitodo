import { simpleHash } from '../providers/crypto';
import type { RecurrenceRule, RemoteSubtaskItem } from '../types';
import {
  DV_CREATED_RE,
  DV_DONE_RE,
  DV_DUE_RE,
  DV_RECURRENCE_RE,
  EMOJI_CREATED_RE,
  EMOJI_DONE_RE,
  EMOJI_DUE_RE,
  EMOJI_RECURRENCE_RE,
  extractCleanTitle,
  extractMiId,
  formatLocalDate,
  parseLocalDateTime,
  parseRecurrenceText,
  SUB_NOTE_RE,
  TASK_LINE_RE,
} from './tokens';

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

function getHeadingLevel(line: string): number {
  const m = line.match(/^(#{1,6})\s+/);
  return m && m[1] ? m[1].length : 0;
}

interface FenceState {
  char: '`' | '~';
  length: number;
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})\s*$/;

/**
 * Updates CommonMark fenced code block state for a line.
 * Returns true if the line is an opening fence, inside a fence, or a closing fence
 * (and therefore should be skipped by heading/task scanning).
 */
function advanceFenceState(
  line: string,
  current: FenceState | null,
): { next: FenceState | null; isFencedLine: boolean } {
  if (!current) {
    const openMatch = line.match(FENCE_OPEN_RE);
    if (openMatch && openMatch[1]) {
      const marker = openMatch[1];
      const info = openMatch[2] ?? '';
      const char = marker[0] as '`' | '~';
      // CommonMark: backtick fence info string cannot contain backticks
      if (char === '`' && info.includes('`')) {
        return { next: null, isFencedLine: false };
      }
      return {
        next: { char, length: marker.length },
        isFencedLine: true,
      };
    }
    return { next: null, isFencedLine: false };
  }

  const closeMatch = line.match(FENCE_CLOSE_RE);
  if (
    closeMatch &&
    closeMatch[1] &&
    closeMatch[1][0] === current.char &&
    closeMatch[1].length >= current.length
  ) {
    return { next: null, isFencedLine: true };
  }
  return { next: current, isFencedLine: true };
}

export function findSyncSectionBounds(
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
  let fence: FenceState | null = null;
  for (let i = contentStart; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const fenceRes = advanceFenceState(line, fence);
    fence = fenceRes.next;
    if (fenceRes.isFencedLine) continue;

    if (line.trim() === target) {
      let end = lines.length;
      let innerFence: FenceState | null = null;
      for (let j = i + 1; j < lines.length; j++) {
        const innerLine = lines[j] ?? '';
        const innerFenceRes = advanceFenceState(innerLine, innerFence);
        innerFence = innerFenceRes.next;
        if (innerFenceRes.isFencedLine) continue;

        const lvl = getHeadingLevel(innerLine);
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
  let fence: FenceState | null = null;
  while (i < bounds.end) {
    const line = lines[i] ?? '';
    const fenceRes = advanceFenceState(line, fence);
    fence = fenceRes.next;
    if (fenceRes.isFencedLine) {
      i += 1;
      continue;
    }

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
