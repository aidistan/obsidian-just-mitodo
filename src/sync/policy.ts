import {
  computeSubtasksHash,
  computeTaskContentHash,
  type ParsedLocalTask,
} from '../markdown/parser';
import { parseLocalDateTime } from '../markdown/tokens';
import type {
  CompletedSyncScope,
  PluginSettings,
  RemoteTodoItem,
  SyncRecordSnapshot,
  SyncRemoteMeta,
  SyncState,
} from '../types';

export function normalizeTargetFilePath(raw: string): string {
  const normalized = raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/');
  return normalized || 'MiTodo.md';
}

export function normalizeSectionHeading(raw: string): string {
  return raw.trim();
}

export function normalizeCompletedSinceDate(raw: string): string {
  return raw.trim();
}

export function parseCompletedSinceDateMs(raw: string): number | null {
  return parseLocalDateTime(raw.trim());
}

function resolveCompletedScopeBound(
  scope: CompletedSyncScope,
  sinceDate: string,
): number | null {
  if (scope === 'all') return Number.NEGATIVE_INFINITY;
  if (scope === 'incomplete-only') return null;
  return parseCompletedSinceDateMs(sinceDate);
}

export function isCompletedScopeWidened(
  prevScope: CompletedSyncScope | undefined,
  prevSinceDate: string | undefined,
  nextScope: CompletedSyncScope,
  nextSinceDate: string,
): boolean {
  const nextBound = resolveCompletedScopeBound(nextScope, nextSinceDate);
  if (nextBound === null) return false;
  if (prevScope === undefined) return true;
  const prevBound = resolveCompletedScopeBound(prevScope, prevSinceDate ?? '');
  if (prevBound === null) return true;
  return nextBound < prevBound;
}

export function shouldPullCompleted(
  remote: RemoteTodoItem,
  settings: PluginSettings,
): boolean {
  if (!remote.completed) return true;
  if (settings.completedSyncScope === 'all') return true;
  if (settings.completedSyncScope === 'incomplete-only') return false;
  if (settings.completedSyncScope === 'since-date') {
    const sinceTs = parseCompletedSinceDateMs(settings.completedSinceDate);
    if (sinceTs === null) return false;
    const relevantTs = Math.max(
      remote.completedAt ?? 0,
      remote.updatedAt ?? 0,
      remote.createdAt ?? 0,
    );
    return relevantTs >= sinceTs;
  }
  return false;
}

export function resolvePreservedCreatedAt(
  local: Pick<ParsedLocalTask, 'createdDate'>,
  baseCreatedAt?: number,
  remoteCreatedAt?: number,
): number | undefined {
  if (remoteCreatedAt && remoteCreatedAt > 0) return remoteCreatedAt;
  if (baseCreatedAt && baseCreatedAt > 0) return baseCreatedAt;
  if (local.createdDate) {
    const parsed = parseLocalDateTime(local.createdDate);
    if (parsed && parsed > 0) return parsed;
  }
  return undefined;
}

export function mergeDueAtPreservingTime(
  localDueAt: number | null,
  referenceDueAt: number | null,
): number | null {
  if (!localDueAt) return null;
  if (!referenceDueAt || referenceDueAt <= 0) return localDueAt;
  const ref = new Date(referenceDueAt);
  const hours = ref.getHours();
  const minutes = ref.getMinutes();
  if (hours === 0 && minutes === 0) return localDueAt;
  const local = new Date(localDueAt);
  return new Date(
    local.getFullYear(),
    local.getMonth(),
    local.getDate(),
    hours,
    minutes,
    0,
    0,
  ).getTime();
}

function extractRemoteMeta(
  rawEntity?: Record<string, unknown>,
): SyncRemoteMeta | undefined {
  if (!rawEntity) return undefined;
  const meta: SyncRemoteMeta = {};
  if (
    typeof rawEntity.folderId === 'number' ||
    typeof rawEntity.folderId === 'string'
  ) {
    meta.folderId = rawEntity.folderId;
  }
  if (
    typeof rawEntity.colorLabel === 'number' &&
    Number.isFinite(rawEntity.colorLabel)
  ) {
    meta.colorLabel = rawEntity.colorLabel;
  }
  if (
    typeof rawEntity.customSortId === 'number' &&
    Number.isFinite(rawEntity.customSortId)
  ) {
    meta.customSortId = rawEntity.customSortId;
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

export function buildSnapshot(
  remote: RemoteTodoItem,
  localUpdatedAt: number,
): SyncRecordSnapshot {
  const subtasksHash = computeSubtasksHash(remote.subtasks);
  const contentHash = computeTaskContentHash({
    title: remote.title,
    completed: remote.completed,
    dueAt: remote.dueAt,
    recurrence: remote.recurrence,
    subtasks: remote.subtasks,
    notes: remote.notes,
  });
  const remoteMeta = extractRemoteMeta(remote.rawEntity);

  return {
    id: remote.id,
    tag: remote.tag,
    title: remote.title,
    completed: remote.completed,
    dueAt: remote.dueAt,
    recurrence: remote.recurrence,
    createdAt: remote.createdAt,
    subtasksHash,
    contentHash,
    remoteUpdatedAt: remote.updatedAt,
    localUpdatedAt,
    ...(remoteMeta ? { remoteMeta } : {}),
  };
}

export interface BaselineEvaluationInput {
  prevState: SyncState;
  settings: PluginSettings;
  fileExists: boolean;
  hasSectionHeading: boolean;
  localById: Map<string, ParsedLocalTask>;
}

export interface BaselineEvaluationResult {
  currentTargetFilePath: string;
  currentSectionHeading: string;
  currentCompletedSinceDate: string;
  shouldResetBaseline: boolean;
  resetReasons: string[];
  effectivePrevRecords: Record<string, SyncRecordSnapshot>;
  baseSyncTag: string | null;
  needsCreatedAtBackfill: boolean;
  needsCompletedBackfill: boolean;
  effectiveSyncTag: string | null;
}

export function evaluateSyncBaseline(
  input: BaselineEvaluationInput,
): BaselineEvaluationResult {
  const { prevState, settings, fileExists, hasSectionHeading, localById } =
    input;
  const currentTargetFilePath = normalizeTargetFilePath(
    settings.targetFilePath,
  );
  const currentSectionHeading = normalizeSectionHeading(
    settings.sectionHeading,
  );
  const currentCompletedSinceDate = normalizeCompletedSinceDate(
    settings.completedSinceDate,
  );

  const hasExistingRecords = Object.keys(prevState.records).length > 0;
  const hasExistingBaseline = prevState.syncTag !== null || hasExistingRecords;
  const targetChanged =
    hasExistingBaseline &&
    (prevState.syncedTargetFilePath === undefined ||
      normalizeTargetFilePath(prevState.syncedTargetFilePath) !==
        currentTargetFilePath ||
      prevState.syncedSectionHeading === undefined ||
      normalizeSectionHeading(prevState.syncedSectionHeading) !==
        currentSectionHeading);
  const fileMissing = !fileExists;
  const sectionMissing =
    currentSectionHeading.length > 0 && !hasSectionHeading;
  const targetMissing = hasExistingRecords && (fileMissing || sectionMissing);
  const shouldResetBaseline = targetChanged || targetMissing;

  const resetReasons: string[] = [];
  if (targetChanged) resetReasons.push('targetChanged');
  if (fileMissing && hasExistingRecords) resetReasons.push('fileMissing');
  if (sectionMissing && hasExistingRecords) resetReasons.push('sectionMissing');

  const effectivePrevRecords: Record<string, SyncRecordSnapshot> =
    shouldResetBaseline ? {} : prevState.records;

  const needsCreatedAtBackfill =
    settings.writeCreatedDate &&
    Array.from(localById.entries()).some(
      ([id, local]) =>
        !local.createdDate && !effectivePrevRecords[id]?.createdAt,
    );

  const baseSyncTag = shouldResetBaseline ? null : prevState.syncTag;
  const needsCompletedBackfill =
    !shouldResetBaseline &&
    baseSyncTag !== null &&
    isCompletedScopeWidened(
      prevState.syncedCompletedScope,
      prevState.syncedCompletedSinceDate,
      settings.completedSyncScope,
      currentCompletedSinceDate,
    );

  const effectiveSyncTag =
    needsCreatedAtBackfill || needsCompletedBackfill ? null : baseSyncTag;

  return {
    currentTargetFilePath,
    currentSectionHeading,
    currentCompletedSinceDate,
    shouldResetBaseline,
    resetReasons,
    effectivePrevRecords,
    baseSyncTag,
    needsCreatedAtBackfill,
    needsCompletedBackfill,
    effectiveSyncTag,
  };
}
