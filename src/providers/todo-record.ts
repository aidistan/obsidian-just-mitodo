import type {
  CreateTodoInput,
  RecurrenceRule,
  RemoteSubtaskItem,
  RemoteTodoItem,
} from '../types';

export interface RawTodoEnvelope {
  id?: string | number;
  tag?: string | number;
  eTag?: string | number;
  status?: string;
  type?: string;
  contentJson?: Record<string, unknown>;
}

const REPEAT_FROM_XIAOMI: Record<number, RecurrenceRule> = {
  0: null,
  1: 'daily',
  2: 'weekly',
  3: 'weekday',
  7: 'monthly',
  8: 'yearly',
};

const REPEAT_TO_XIAOMI: Record<Exclude<RecurrenceRule, null>, number> = {
  daily: 1,
  weekly: 2,
  weekday: 3,
  monthly: 7,
  yearly: 8,
};

export function asNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

export function asString(val: unknown, fallback = ''): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number') return String(val);
  return fallback;
}

function parseSubtasksArray(rawSubs: unknown): RemoteSubtaskItem[] {
  if (!Array.isArray(rawSubs)) return [];
  const items: RemoteSubtaskItem[] = [];
  for (const entry of rawSubs) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const title = asString(obj.content ?? obj.plainText ?? obj.title).trim();
    if (!title) continue;
    items.push({
      id: obj.id !== undefined ? asString(obj.id) : undefined,
      title,
      completed:
        asNumber(obj.isFinish ?? obj.completed, 0) === 1 ||
        obj.isFinish === true ||
        obj.completed === true,
    });
  }
  return items;
}

interface ParsedContentPayload {
  text: string;
  subtasks: RemoteSubtaskItem[];
}

function parseEntityContent(entity: Record<string, unknown>): ParsedContentPayload {
  const rawContent = asString(entity.content).trim();
  if (rawContent.startsWith('{') && rawContent.endsWith('}')) {
    try {
      const parsed = JSON.parse(rawContent) as Record<string, unknown>;
      if (
        typeof parsed.title === 'string' ||
        Array.isArray(parsed.subTodoEntities)
      ) {
        const text = asString(parsed.title || entity.plainText).trim();
        const subtasks = parseSubtasksArray(parsed.subTodoEntities);
        return { text, subtasks };
      }
    } catch {
      // Not structured JSON content; fall back to plain text
    }
  }

  const fallbackText = asString(entity.plainText || entity.content).trim();
  const fallbackSubtasks = parseSubtasksArray(
    entity.subTodos ??
      entity.subtodos ??
      entity.children ??
      entity.subItems ??
      entity.subTodoEntities,
  );
  return { text: fallbackText, subtasks: fallbackSubtasks };
}

export function parseRemoteTodoRecord(
  raw: RawTodoEnvelope,
): RemoteTodoItem | null {
  const id = raw.id !== undefined ? String(raw.id) : '';
  if (!id || id === '0') return null;

  // Skip folder/sort metadata records (only sync entity todos)
  if (raw.type && raw.type !== 'entity') return null;

  const tag = raw.eTag
    ? String(raw.eTag)
    : raw.tag
      ? String(raw.tag)
      : id;

  const contentJson =
    raw.contentJson && typeof raw.contentJson === 'object'
      ? raw.contentJson
      : {};
  const entity =
    contentJson.entity && typeof contentJson.entity === 'object'
      ? (contentJson.entity as Record<string, unknown>)
      : contentJson;

  const statusLower = asString(raw.status).toLowerCase();
  const deleted = statusLower === 'deleted';

  const { text: rawTitle, subtasks } = parseEntityContent(entity);
  const titleLines = rawTitle.split(/\r?\n/);
  const title = (titleLines[0] ?? '').trim();
  const notes = titleLines
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const isFinish = asNumber(entity.isFinish, 0) === 1;
  const markFinishTime = asNumber(entity.markFinishTime, 0);
  const remindType = asNumber(entity.remindType, 0);
  const remindTime = asNumber(entity.remindTime, 0);
  const firstRemindTime = asNumber(entity.firstRemindTime, 0);
  const repeatCode = asNumber(entity.remindRepeatType, 0);
  const createdAt = asNumber(entity.createTime, Date.now());
  const updatedAt = asNumber(entity.lastModifiedTime, createdAt);

  return {
    id,
    tag,
    title,
    completed: isFinish,
    completedAt: isFinish && markFinishTime > 0 ? markFinishTime : null,
    dueAt: remindType === 2 && remindTime > 0 ? remindTime : null,
    firstRemindAt: firstRemindTime > 0 ? firstRemindTime : null,
    recurrence: REPEAT_FROM_XIAOMI[repeatCode] ?? null,
    createdAt,
    updatedAt,
    subtasks,
    notes,
    deleted,
    rawEntity: entity,
  };
}

export function extractRawCreateTime(raw?: RawTodoEnvelope): number {
  if (!raw?.contentJson || typeof raw.contentJson !== 'object') return 0;
  const contentJson = raw.contentJson;
  const entity =
    contentJson.entity && typeof contentJson.entity === 'object'
      ? (contentJson.entity as Record<string, unknown>)
      : contentJson;
  const ts = asNumber(entity.createTime, 0);
  return ts > 0 ? ts : 0;
}

export function resolvePreservedCreateTime(
  raw?: RawTodoEnvelope,
  rawEntity?: Record<string, unknown>,
  inputCreatedAt?: number,
  fallback = Date.now(),
): number {
  const fromRaw = extractRawCreateTime(raw);
  if (fromRaw > 0) return fromRaw;
  const fromEntity = asNumber(rawEntity?.createTime, 0);
  if (fromEntity > 0) return fromEntity;
  const fromInput = asNumber(inputCreatedAt, 0);
  if (fromInput > 0) return fromInput;
  return fallback;
}

export function buildFlatTodoRecordEnvelope(
  input: CreateTodoInput,
  existingEntity?: Record<string, unknown>,
): Record<string, unknown> {
  const now = Date.now();
  const fullText =
    input.notes.length > 0
      ? [input.title, ...input.notes].join('\n')
      : input.title;
  const dueAt = input.dueAt ?? 0;
  const hasRemind = dueAt > 0;
  const repeatCode = input.recurrence ? REPEAT_TO_XIAOMI[input.recurrence] : 0;
  const resolvedCreateTime = resolvePreservedCreateTime(
    undefined,
    existingEntity,
    input.createdAt,
    now,
  );

  const base: Record<string, unknown> = {
    listType: 0,
    customSortId: 1048576,
    createTime: resolvedCreateTime,
    inputType: 0,
    expireTime: 0,
    hideType: 0,
    folderId: 0,
    colorLabel: 0,
    source: 0,
    localStatus: 0,
    serverStatus: 0,
    id: 0,
    ...(existingEntity ?? {}),
  };
  base.createTime = resolvedCreateTime;

  if (input.subtasks.length > 0) {
    base.listType = 1;
    base.content = JSON.stringify({
      title: fullText,
      isExpand: false,
      subTodoEntities: input.subtasks.map((s) => ({
        content: s.title,
        isFinish: s.completed,
      })),
    });
    base.plainText = [fullText, ...input.subtasks.map((s) => s.title)].join(
      '\n',
    );
  } else {
    base.listType = 0;
    base.content = fullText;
    base.plainText = fullText;
  }

  base.isFinish = input.completed ? 1 : 0;
  base.markFinishTime = input.completed
    ? asNumber(existingEntity?.markFinishTime, now) || now
    : 0;
  base.remindType = hasRemind ? 2 : 0;
  base.remindTime = hasRemind ? dueAt : 0;
  base.firstRemindTime = hasRemind
    ? asNumber(existingEntity?.firstRemindTime, dueAt) || dueAt
    : 0;
  base.remindRepeatType = repeatCode;
  base.lastModifiedTime = now;

  return {
    type: 'entity',
    contentJson: base,
  };
}
