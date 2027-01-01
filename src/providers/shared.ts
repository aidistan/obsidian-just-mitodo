import type {
  CreateTodoInput,
  FetchChangesResult,
  RemoteTodoItem,
  UpdateTodoInput,
} from '../types';
import { ProviderApiError } from './provider';
import {
  buildFlatTodoRecordEnvelope,
  parseRemoteTodoRecord,
  resolvePreservedCreateTime,
  type RawTodoEnvelope,
} from './record-codec';

export const DEFAULT_MAX_PAGES = 50;

function extractDataPayload(
  data: Record<string, unknown>,
): Record<string, unknown> {
  return data.data && typeof data.data === 'object'
    ? (data.data as Record<string, unknown>)
    : {};
}

function extractETagFromEnvelope(rec?: RawTodoEnvelope): string {
  if (!rec) return '';
  if (rec.eTag !== undefined && rec.eTag !== null && String(rec.eTag) !== '') {
    return String(rec.eTag);
  }
  if (rec.tag !== undefined && rec.tag !== null && String(rec.tag) !== '') {
    return String(rec.tag);
  }
  return '';
}

export function extractEntityFromEnvelope(
  rec?: RawTodoEnvelope,
): Record<string, unknown> | undefined {
  if (!rec?.contentJson || typeof rec.contentJson !== 'object') {
    return undefined;
  }
  const contentJson = rec.contentJson;
  if (contentJson.entity && typeof contentJson.entity === 'object') {
    return contentJson.entity as Record<string, unknown>;
  }
  return contentJson;
}

export function createSingleFlightRefresh<T>(): (
  runner: () => Promise<T>,
) => Promise<T> {
  let inflight: Promise<T> | null = null;
  return (runner: () => Promise<T>): Promise<T> => {
    if (inflight) {
      return inflight;
    }
    const promise = runner().finally(() => {
      inflight = null;
    });
    inflight = promise;
    return promise;
  };
}

export async function paginateTodoChanges(options: {
  providerLabel: string;
  pageSize: number;
  maxPages?: number;
  syncTag?: string | null;
  fetchPage: (
    token: string | undefined,
    page: number,
  ) => Promise<Record<string, unknown>>;
  debugLog?: (msg: string) => void;
  logSkipped?: boolean;
}): Promise<FetchChangesResult> {
  const {
    providerLabel,
    pageSize,
    maxPages = DEFAULT_MAX_PAGES,
    syncTag,
    fetchPage,
    debugLog = () => {},
    logSkipped = false,
  } = options;

  const items: RemoteTodoItem[] = [];
  const deletedIds: string[] = [];
  let currentToken = syncTag || undefined;
  const isFullSync = !currentToken;
  let nextSyncTag: string | null = syncTag ?? null;
  let hasMoreRemaining = false;

  for (let page = 0; page < maxPages; page++) {
    const data = await fetchPage(currentToken, page);
    const payload = extractDataPayload(data);
    const records = Array.isArray(payload.records)
      ? (payload.records as RawTodoEnvelope[])
      : [];

    let skippedCount = 0;
    for (const raw of records) {
      const parsed = parseRemoteTodoRecord(raw);
      if (!parsed) {
        skippedCount += 1;
        if (logSkipped) {
          debugLog(
            `[${providerLabel}] Skipped record id=${String(raw.id ?? '')} type=${String(raw.type ?? '')} status=${String(raw.status ?? '')}`,
          );
        }
        continue;
      }
      if (parsed.deleted) {
        deletedIds.push(parsed.id);
      } else {
        items.push(parsed);
      }
    }

    if (logSkipped) {
      debugLog(
        `[${providerLabel}] fetchChanges page=${page} isFullSync=${String(isFullSync)} raw=${records.length} active=${items.length} deleted=${deletedIds.length} skipped=${skippedCount} hasMore=${String(payload.hasMore)}`,
      );
    }

    const rawNextToken = payload.syncToken;
    const serializedToken =
      rawNextToken === undefined || rawNextToken === null
        ? null
        : typeof rawNextToken === 'string'
          ? rawNextToken
          : JSON.stringify(rawNextToken);

    if (serializedToken) {
      nextSyncTag = serializedToken;
    }

    const hasMore =
      payload.hasMore === true ||
      (records.length >= pageSize &&
        serializedToken !== null &&
        serializedToken !== currentToken);

    if (!hasMore || !serializedToken) {
      hasMoreRemaining = false;
      break;
    }

    hasMoreRemaining = true;
    currentToken = serializedToken;
  }

  if (hasMoreRemaining) {
    throw new ProviderApiError(
      `${providerLabel} fetchChanges exceeded max pagination limit (${maxPages} pages) with more records remaining`,
      undefined,
      undefined,
      false,
    );
  }

  return {
    items,
    deletedIds,
    nextSyncTag,
    isFullSync,
  };
}

export function mergeCreateTodoResult(
  input: CreateTodoInput,
  data: Record<string, unknown>,
  providerLabel: string,
): RemoteTodoItem {
  const payload = extractDataPayload(data);
  const rec = payload.record as RawTodoEnvelope | undefined;
  if (!rec) {
    throw new ProviderApiError(
      `${providerLabel} create todo returned empty record`,
      undefined,
      undefined,
      false,
    );
  }

  const parsed = parseRemoteTodoRecord(rec);
  if (!parsed) {
    throw new ProviderApiError(
      `${providerLabel} create todo returned record without id`,
      undefined,
      undefined,
      false,
    );
  }

  // Server create response may omit contentJson; merge back input fields
  return {
    ...parsed,
    title: parsed.title || input.title,
    completed: input.completed,
    dueAt: input.dueAt,
    recurrence: input.recurrence,
    createdAt: resolvePreservedCreateTime(
      rec,
      undefined,
      input.createdAt,
      parsed.createdAt,
    ),
    subtasks: input.subtasks,
    notes: input.notes,
  };
}

export async function executeUpdateWithETagRetry(options: {
  providerLabel: string;
  input: UpdateTodoInput;
  sendUpdate: (
    eTag: string,
    serializedRecord: string,
  ) => Promise<Record<string, unknown>>;
  debugLog?: (msg: string) => void;
}): Promise<RemoteTodoItem> {
  const { providerLabel, input, sendUpdate, debugLog = () => {} } = options;

  let effectiveEntity = input.rawEntity;
  let envelope = buildFlatTodoRecordEnvelope(input, effectiveEntity);
  let data = await sendUpdate(input.tag, JSON.stringify(envelope));
  let payload = extractDataPayload(data);

  if (payload.conflictType === 'eTag') {
    const conflictRec = payload.conflictRecord as RawTodoEnvelope | undefined;
    const latestETag = extractETagFromEnvelope(conflictRec);
    if (!latestETag || latestETag === input.tag) {
      throw new ProviderApiError(
        `${providerLabel} eTag conflict on update id=${input.id} without newer eTag`,
        undefined,
        undefined,
        false,
      );
    }

    const conflictEntity = extractEntityFromEnvelope(conflictRec);
    if (conflictEntity) {
      effectiveEntity = {
        ...(effectiveEntity ?? {}),
        ...conflictEntity,
      };
      envelope = buildFlatTodoRecordEnvelope(input, effectiveEntity);
    }

    debugLog(
      `[${providerLabel}] eTag conflict on update id=${input.id}; retrying with latest eTag`,
    );
    data = await sendUpdate(latestETag, JSON.stringify(envelope));
    payload = extractDataPayload(data);

    if (payload.conflictType === 'eTag') {
      throw new ProviderApiError(
        `${providerLabel} eTag conflict persisted after retry on update id=${input.id}`,
        undefined,
        undefined,
        false,
      );
    }
  }

  const rec = payload.record as RawTodoEnvelope | undefined;
  const nextTag = extractETagFromEnvelope(rec) || input.tag;
  const responseEntity = extractEntityFromEnvelope(rec);

  return {
    id: input.id,
    tag: nextTag,
    title: input.title,
    completed: input.completed,
    completedAt: input.completed ? Date.now() : null,
    dueAt: input.dueAt,
    firstRemindAt: input.dueAt,
    recurrence: input.recurrence,
    createdAt: resolvePreservedCreateTime(
      rec,
      effectiveEntity,
      input.createdAt,
    ),
    updatedAt: Date.now(),
    subtasks: input.subtasks,
    notes: input.notes,
    rawEntity: responseEntity ?? effectiveEntity,
  };
}

export async function executeDeleteWithETagRetry(options: {
  providerLabel: string;
  id: string;
  tag: string;
  sendDelete: (eTag: string) => Promise<Record<string, unknown>>;
  debugLog?: (msg: string) => void;
}): Promise<void> {
  const { providerLabel, id, tag, sendDelete, debugLog = () => {} } = options;

  let data = await sendDelete(tag);
  let payload = extractDataPayload(data);

  if (payload.conflictType === 'eTag') {
    const conflictRec = payload.conflictRecord as RawTodoEnvelope | undefined;
    const latestETag = extractETagFromEnvelope(conflictRec);
    if (!latestETag || latestETag === tag) {
      throw new ProviderApiError(
        `${providerLabel} eTag conflict on delete id=${id} without newer eTag`,
        undefined,
        undefined,
        false,
      );
    }

    debugLog(
      `[${providerLabel}] eTag conflict on delete id=${id}; retrying with latest eTag`,
    );
    data = await sendDelete(latestETag);
    payload = extractDataPayload(data);

    if (payload.conflictType === 'eTag') {
      throw new ProviderApiError(
        `${providerLabel} eTag conflict persisted after retry on delete id=${id}`,
        undefined,
        undefined,
        false,
      );
    }
  }
}
