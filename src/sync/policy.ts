import {
  computeSubtasksHash,
  computeTaskContentHash,
  type ParsedLocalTask,
} from '../markdown/parser';
import { parseLocalDateTime } from '../markdown/tokens';
import type {
  PluginSettings,
  RemoteTodoItem,
  SyncRecordSnapshot,
  SyncRemoteMeta,
  SyncState,
} from '../types';

export function normalizeTargetFilePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/');
}

export function normalizeSectionHeading(raw: string): string {
  return raw.trim();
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
  shouldResetBaseline: boolean;
  resetReasons: string[];
  effectivePrevRecords: Record<string, SyncRecordSnapshot>;
  baseSyncTag: string | null;
  needsCreatedAtBackfill: boolean;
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
  const effectiveSyncTag = needsCreatedAtBackfill ? null : baseSyncTag;

  return {
    currentTargetFilePath,
    currentSectionHeading,
    shouldResetBaseline,
    resetReasons,
    effectivePrevRecords,
    baseSyncTag,
    needsCreatedAtBackfill,
    effectiveSyncTag,
  };
}
