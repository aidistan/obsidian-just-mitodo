import { simpleHash } from '../crypto';
import { t } from '../i18n';
import {
  attachMiIdToLine,
  computeSubtasksHash,
  computeTaskContentHash,
  formatRemoteTaskLines,
  normalizeDefaultTag,
  parseDocumentTasks,
  parseLocalDateTime,
  patchLocalTaskLines,
  reformatLocalTaskLine,
  type FormatTaskOptions,
  type ParsedLocalTask,
} from '../parser/markdown-tasks';
import {
  AuthExpiredError,
  ProviderApiError,
  type TodoProvider,
} from '../providers/provider';
import {
  isCompletedScopeWidened,
  normalizeCompletedSinceDate,
  normalizeSectionHeading,
  normalizeTargetFilePath,
  parseCompletedSinceDateMs,
  type DryRunAction,
  type DryRunPlan,
  type PluginSettings,
  type RemoteTodoItem,
  type SyncRecordSnapshot,
  type SyncState,
  type SyncSummary,
  type TaskFormat,
} from '../types';

export interface TargetFileAdapter {
  read(): Promise<{ content: string; mtime: number; exists: boolean }>;
  write(content: string): Promise<void>;
}

interface LineEdit {
  start: number;
  end: number;
  replacement: string[];
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof AuthExpiredError) return false;
  if (err instanceof ProviderApiError) {
    if (err.httpStatus === 429) return true;
    if (err.httpStatus !== undefined && err.httpStatus >= 500) return true;
    if (err.httpStatus === undefined) return true;
    return false;
  }
  return true;
}

async function withRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 2,
  baseDelayMs = 400,
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !isRetryableError(err)) {
        throw err;
      }
      attempt += 1;
      await sleep(baseDelayMs * Math.pow(2, attempt - 1));
    }
  }
}

function shouldPullCompleted(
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

function resolvePreservedCreatedAt(
  local: ParsedLocalTask,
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

function mergeDueAtPreservingTime(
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

function buildSnapshot(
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
  };
}

function applyLineEdits(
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

export class ThreeWaySyncEngine {
  private syncing = false;
  private lastWrittenHash: string | null = null;
  private lastWrittenAt = 0;

  constructor(
    private readonly fileAdapter: TargetFileAdapter,
    private readonly getProvider: () => TodoProvider,
    private readonly getSettings: () => PluginSettings,
    private readonly getSyncState: () => SyncState,
    private readonly saveSyncState: (next: SyncState) => Promise<void>,
    private readonly debugLog: (msg: string) => void = () => {},
    private readonly getTaskFormat: () => Promise<TaskFormat> = async () =>
      'emoji',
  ) {}

  isSyncing(): boolean {
    return this.syncing;
  }

  isSelfWrite(content: string): boolean {
    if (!this.lastWrittenHash) return false;
    const withinWindow = Date.now() - this.lastWrittenAt < 5000;
    return withinWindow && simpleHash(content) === this.lastWrittenHash;
  }

  async sync(): Promise<SyncSummary> {
    const plan = await this.execute(false);
    return plan.summary;
  }

  async dryRun(): Promise<DryRunPlan> {
    return this.execute(true);
  }

  private async execute(dryRun: boolean): Promise<DryRunPlan> {
    if (this.syncing) {
      throw new Error('SYNC_IN_PROGRESS');
    }

    this.syncing = true;
    const summary: SyncSummary = {
      createdRemote: 0,
      updatedRemote: 0,
      deletedRemote: 0,
      createdLocal: 0,
      updatedLocal: 0,
      deletedLocal: 0,
      conflictsResolved: 0,
      errors: [],
    };
    const actions: DryRunAction[] = [];

    try {
      const provider = this.getProvider();
      const settings = this.getSettings();
      const prevState = this.getSyncState();
      const retryBaseMs = Math.min(settings.requestIntervalMs || 0, 400);

      const currentTargetFilePath = normalizeTargetFilePath(
        settings.targetFilePath,
      );
      const currentSectionHeading = normalizeSectionHeading(
        settings.sectionHeading,
      );
      const currentCompletedSinceDate = normalizeCompletedSinceDate(
        settings.completedSinceDate,
      );

      const taskFormat = await this.getTaskFormat();
      const previousDefaultTag = normalizeDefaultTag(
        prevState.appliedDefaultTag ?? '',
      );
      const currentDefaultTag = normalizeDefaultTag(settings.defaultTag);
      const formatOpts: FormatTaskOptions = {
        taskFormat,
        writeCreatedDate: settings.writeCreatedDate,
        defaultTag: currentDefaultTag,
        previousDefaultTag,
      };

      // 1. Read and parse local note
      const fileData = await this.fileAdapter.read();
      const localMtime = fileData.mtime || Date.now();
      const doc = parseDocumentTasks(
        fileData.content,
        currentSectionHeading,
        currentDefaultTag,
        previousDefaultTag,
      );

      // Guard against accidental cloud deletions when sync target changes or target file/section is missing.
      const hasExistingRecords = Object.keys(prevState.records).length > 0;
      const hasExistingBaseline =
        prevState.syncTag !== null || hasExistingRecords;
      const targetChanged =
        hasExistingBaseline &&
        (prevState.syncedTargetFilePath === undefined ||
          normalizeTargetFilePath(prevState.syncedTargetFilePath) !==
            currentTargetFilePath ||
          prevState.syncedSectionHeading === undefined ||
          normalizeSectionHeading(prevState.syncedSectionHeading) !==
            currentSectionHeading);
      const fileMissing = !fileData.exists;
      const sectionMissing =
        currentSectionHeading.length > 0 && !doc.hasSectionHeading;
      const targetMissing =
        hasExistingRecords && (fileMissing || sectionMissing);
      const shouldResetBaseline = targetChanged || targetMissing;

      if (shouldResetBaseline) {
        const reasons: string[] = [];
        if (targetChanged) reasons.push('targetChanged');
        if (fileMissing && hasExistingRecords) reasons.push('fileMissing');
        if (sectionMissing && hasExistingRecords) {
          reasons.push('sectionMissing');
        }
        this.debugLog(
          `[Sync] Resetting baseline for safety (${reasons.join(', ')}) -> full pull`,
        );
      }

      const effectivePrevRecords: Record<string, SyncRecordSnapshot> =
        shouldResetBaseline ? {} : prevState.records;
      const nextRecords: Record<string, SyncRecordSnapshot> = {
        ...effectivePrevRecords,
      };

      const localById = new Map<string, ParsedLocalTask>();
      const localNewTasks: Array<{
        task: ParsedLocalTask;
        duplicatedFromId?: string;
      }> = [];
      for (const task of doc.tasks) {
        if (task.miId) {
          if (localById.has(task.miId)) {
            this.debugLog(
              `[Sync] Duplicate anchor ^mi-${task.miId} at line ${task.lineStart + 1}; treating as new local task`,
            );
            localNewTasks.push({ task, duplicatedFromId: task.miId });
          } else {
            localById.set(task.miId, task);
          }
        } else {
          localNewTasks.push({ task });
        }
      }

      // If writeCreatedDate is enabled and any synced local task lacks both local createdDate
      // and snapshot createdAt, force a full fetch once to backfill createdAt from remote.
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
      if (needsCompletedBackfill) {
        this.debugLog(
          `[Sync] Completed sync scope widened or legacy baseline (${prevState.syncedCompletedScope ?? 'legacy'}/${prevState.syncedCompletedSinceDate ?? ''} -> ${settings.completedSyncScope}/${currentCompletedSinceDate}) -> full pull`,
        );
      }
      const effectiveSyncTag =
        needsCreatedAtBackfill || needsCompletedBackfill ? null : baseSyncTag;

      // 2. Fetch remote changes
      const remoteRes = await withRetry(
        () => provider.fetchChanges(effectiveSyncTag),
        2,
        retryBaseMs,
      );
      this.debugLog(
        `[Sync] Fetched remote: provider=${provider.id} isFullSync=${String(remoteRes.isFullSync)} items=${remoteRes.items.length} deleted=${remoteRes.deletedIds.length} hasSyncTag=${String(Boolean(effectiveSyncTag))}`,
      );
      const remoteMap = new Map<string, RemoteTodoItem>();
      for (const item of remoteRes.items) {
        remoteMap.set(item.id, item);
      }
      const remoteDeletedSet = new Set<string>(remoteRes.deletedIds);

      const edits: LineEdit[] = [];
      const appends: string[][] = [];
      let writeOpsCount = 0;

      const throttleIfNeeded = async () => {
        if (dryRun) return;
        if (writeOpsCount > 0 && settings.requestIntervalMs > 0) {
          await sleep(settings.requestIntervalMs);
        }
        writeOpsCount += 1;
      };

      // 3A. Push newly created local tasks (no mi:ID or duplicate anchor split as new)
      for (const { task: local, duplicatedFromId } of localNewTasks) {
        if (!local.title.trim()) continue;
        actions.push({
          type: 'create-remote',
          title: local.title,
          detail: duplicatedFromId
            ? t('dryRunDetailDuplicateAnchor')(duplicatedFromId)
            : undefined,
        });
        if (dryRun) {
          summary.createdRemote += 1;
          continue;
        }
        try {
          await throttleIfNeeded();
          const created = await withRetry(
            () =>
              provider.createTodo({
                title: local.title,
                completed: local.completed,
                dueAt: local.dueAt,
                recurrence: local.recurrence,
                createdAt: resolvePreservedCreatedAt(local),
                subtasks: local.subtasks,
                notes: local.notes,
              }),
            2,
            retryBaseMs,
          );
          const updatedMainLine = attachMiIdToLine(local.rawLine, created.id);
          const preservedChildren = doc.lines.slice(
            local.lineStart + 1,
            local.lineEnd + 1,
          );
          edits.push({
            start: local.lineStart,
            end: local.lineEnd,
            replacement: [updatedMainLine, ...preservedChildren],
          });
          nextRecords[created.id] = buildSnapshot(created, localMtime);
          summary.createdRemote += 1;
          this.debugLog(`[Sync] Created remote todo id=${created.id}`);
        } catch (err) {
          if (err instanceof AuthExpiredError) throw err;
          const errMsg = `Create "${local.title}": ${err instanceof Error ? err.message : String(err)}`;
          summary.errors.push(errMsg);
          this.debugLog(`[SyncError] ${errMsg}`);
        }
      }

      // Collect all known IDs across Local, Remote, and Base Snapshot
      const allIds = new Set<string>([
        ...localById.keys(),
        ...remoteMap.keys(),
        ...Object.keys(effectivePrevRecords),
      ]);

      // 3B. Evaluate 3-Way matrix for each anchored ID
      for (const id of allIds) {
        const local = localById.get(id);
        const remote = remoteMap.get(id);
        const base = effectivePrevRecords[id];

        const explicitlyDeletedRemotely =
          remoteDeletedSet.has(id) || (remoteRes.isFullSync && !remote);

        // Case 1: Exists locally & in base, deleted remotely
        if (local && !remote && base && explicitlyDeletedRemotely) {
          const localHash = computeTaskContentHash({
            title: local.title,
            completed: local.completed,
            dueAt: local.dueAt,
            recurrence: local.recurrence,
            subtasks: local.subtasks,
            notes: local.notes,
          });
          const localChanged = localHash !== base.contentHash;

          if (localChanged) {
            actions.push({
              type: 'conflict',
              id,
              title: local.title,
              detail: t('dryRunDetailKeepLocal'),
            });
            if (dryRun) {
              summary.createdRemote += 1;
              summary.conflictsResolved += 1;
              continue;
            }
            try {
              await throttleIfNeeded();
              const recreated = await withRetry(
                () =>
                  provider.createTodo({
                    title: local.title,
                    completed: local.completed,
                    dueAt: mergeDueAtPreservingTime(local.dueAt, base.dueAt),
                    recurrence: local.recurrence,
                    createdAt: resolvePreservedCreatedAt(local, base.createdAt),
                    subtasks: local.subtasks,
                    notes: local.notes,
                  }),
                2,
                retryBaseMs,
              );
              const updatedMainLine = attachMiIdToLine(
                local.rawLine,
                recreated.id,
              );
              const preservedChildren = doc.lines.slice(
                local.lineStart + 1,
                local.lineEnd + 1,
              );
              edits.push({
                start: local.lineStart,
                end: local.lineEnd,
                replacement: [updatedMainLine, ...preservedChildren],
              });
              delete nextRecords[id];
              nextRecords[recreated.id] = buildSnapshot(recreated, localMtime);
              summary.createdRemote += 1;
              summary.conflictsResolved += 1;
              this.debugLog(
                `[Sync] Conflict (local modified vs remote deleted) id=${id} -> recreated id=${recreated.id}`,
              );
            } catch (err) {
              if (err instanceof AuthExpiredError) throw err;
              const errMsg = `Recreate "${local.title}": ${err instanceof Error ? err.message : String(err)}`;
              summary.errors.push(errMsg);
              this.debugLog(`[SyncError] ${errMsg}`);
            }
          } else {
            actions.push({ type: 'delete-local', id, title: local.title });
            if (!dryRun) {
              edits.push({
                start: local.lineStart,
                end: local.lineEnd,
                replacement: [],
              });
              delete nextRecords[id];
            }
            summary.deletedLocal += 1;
            this.debugLog(`[Sync] Deleted locally (removed remotely) id=${id}`);
          }
          continue;
        }

        // Case 2: Remote new (not in local, not in base)
        if (!local && remote && !base) {
          if (!shouldPullCompleted(remote, settings)) {
            continue;
          }
          actions.push({ type: 'create-local', id, title: remote.title });
          if (!dryRun) {
            appends.push(formatRemoteTaskLines(remote, formatOpts));
            nextRecords[id] = buildSnapshot(remote, localMtime);
          }
          summary.createdLocal += 1;
          this.debugLog(`[Sync] Pulled new remote todo id=${id}`);
          continue;
        }

        // Case 3: Deleted locally (not in local, exists in base)
        if (!local && base) {
          if (explicitlyDeletedRemotely) {
            if (!dryRun) delete nextRecords[id];
            continue;
          }
          const remoteChanged = remote
            ? computeTaskContentHash({
                title: remote.title,
                completed: remote.completed,
                dueAt: remote.dueAt,
                recurrence: remote.recurrence,
                subtasks: remote.subtasks,
                notes: remote.notes,
              }) !== base.contentHash
            : false;

          if (remote && remoteChanged) {
            actions.push({
              type: 'conflict',
              id,
              title: remote.title,
              detail: t('dryRunDetailKeepRemote'),
            });
            if (!dryRun) {
              appends.push(formatRemoteTaskLines(remote, formatOpts));
              nextRecords[id] = buildSnapshot(remote, localMtime);
            }
            summary.createdLocal += 1;
            summary.conflictsResolved += 1;
            this.debugLog(
              `[Sync] Conflict (remote modified vs local deleted) id=${id} -> restored locally`,
            );
            continue;
          }

          const isCompleted = remote ? remote.completed : base.completed;
          if (isCompleted && !settings.deleteRemoteCompleted) {
            if (!dryRun) delete nextRecords[id];
            this.debugLog(
              `[Sync] Local removed completed task id=${id}; skipping remote delete per setting`,
            );
            continue;
          }

          actions.push({
            type: 'delete-remote',
            id,
            title: remote?.title || base.title,
          });
          if (dryRun) {
            summary.deletedRemote += 1;
            continue;
          }
          try {
            await throttleIfNeeded();
            const eTag = remote?.tag || base.tag;
            await withRetry(
              () => provider.deleteTodo(id, eTag),
              2,
              retryBaseMs,
            );
            delete nextRecords[id];
            summary.deletedRemote += 1;
            this.debugLog(`[Sync] Deleted remotely id=${id}`);
          } catch (err) {
            if (err instanceof AuthExpiredError) throw err;
            const errMsg = `Delete remote ${id}: ${err instanceof Error ? err.message : String(err)}`;
            summary.errors.push(errMsg);
            this.debugLog(`[SyncError] ${errMsg}`);
          }
          continue;
        }

        // Case 4: Exists locally & in base, incremental sync had no remote update for this ID
        if (local && !remote && base && !explicitlyDeletedRemotely) {
          const localHash = computeTaskContentHash({
            title: local.title,
            completed: local.completed,
            dueAt: local.dueAt,
            recurrence: local.recurrence,
            subtasks: local.subtasks,
            notes: local.notes,
          });
          if (localHash !== base.contentHash) {
            actions.push({ type: 'update-remote', id, title: local.title });
            if (dryRun) {
              summary.updatedRemote += 1;
              continue;
            }
            try {
              await throttleIfNeeded();
              const updated = await withRetry(
                () =>
                  provider.updateTodo({
                    id,
                    tag: base.tag,
                    title: local.title,
                    completed: local.completed,
                    dueAt: mergeDueAtPreservingTime(local.dueAt, base.dueAt),
                    recurrence: local.recurrence,
                    createdAt: resolvePreservedCreatedAt(local, base.createdAt),
                    subtasks: local.subtasks,
                    notes: local.notes,
                  }),
                2,
                retryBaseMs,
              );
              nextRecords[id] = buildSnapshot(updated, localMtime);
              summary.updatedRemote += 1;
              this.debugLog(`[Sync] Pushed local update id=${id}`);
            } catch (err) {
              if (err instanceof AuthExpiredError) throw err;
              const errMsg = `Update remote "${local.title}": ${err instanceof Error ? err.message : String(err)}`;
              summary.errors.push(errMsg);
              this.debugLog(`[SyncError] ${errMsg}`);
            }
          } else {
            const preservedCreatedAt =
              base.createdAt ??
              (local.createdDate
                ? (parseLocalDateTime(local.createdDate) ?? undefined)
                : undefined);
            if (!dryRun && preservedCreatedAt && !base.createdAt) {
              nextRecords[id] = { ...base, createdAt: preservedCreatedAt };
            }
            const reformatted = reformatLocalTaskLine(
              local,
              formatOpts,
              preservedCreatedAt,
            );
            if (reformatted !== local.rawLine) {
              actions.push({ type: 'update-local', id, title: local.title });
              if (!dryRun) {
                const preservedChildren = doc.lines.slice(
                  local.lineStart + 1,
                  local.lineEnd + 1,
                );
                edits.push({
                  start: local.lineStart,
                  end: local.lineEnd,
                  replacement: [reformatted, ...preservedChildren],
                });
              }
              summary.updatedLocal += 1;
              this.debugLog(`[Sync] Reformatted local task line id=${id}`);
            }
          }
          continue;
        }

        // Case 5: Exists both locally and remotely
        if (local && remote) {
          const localHash = computeTaskContentHash({
            title: local.title,
            completed: local.completed,
            dueAt: local.dueAt,
            recurrence: local.recurrence,
            subtasks: local.subtasks,
            notes: local.notes,
          });
          const remoteHash = computeTaskContentHash({
            title: remote.title,
            completed: remote.completed,
            dueAt: remote.dueAt,
            recurrence: remote.recurrence,
            subtasks: remote.subtasks,
            notes: remote.notes,
          });

          if (localHash === remoteHash) {
            const reformatted = reformatLocalTaskLine(
              local,
              formatOpts,
              remote.createdAt || base?.createdAt,
            );
            if (reformatted !== local.rawLine) {
              actions.push({ type: 'update-local', id, title: remote.title });
              if (!dryRun) {
                const preservedChildren = doc.lines.slice(
                  local.lineStart + 1,
                  local.lineEnd + 1,
                );
                edits.push({
                  start: local.lineStart,
                  end: local.lineEnd,
                  replacement: [reformatted, ...preservedChildren],
                });
              }
              summary.updatedLocal += 1;
              this.debugLog(`[Sync] Reformatted local task line id=${id}`);
            }
            if (!dryRun) {
              nextRecords[id] = buildSnapshot(remote, localMtime);
            }
            continue;
          }

          const localChanged = !base || localHash !== base.contentHash;
          const remoteChanged = !base || remoteHash !== base.contentHash;

          if (localChanged && !remoteChanged) {
            actions.push({ type: 'update-remote', id, title: local.title });
            if (dryRun) {
              summary.updatedRemote += 1;
              continue;
            }
            try {
              await throttleIfNeeded();
              const updated = await withRetry(
                () =>
                  provider.updateTodo({
                    id,
                    tag: remote.tag,
                    title: local.title,
                    completed: local.completed,
                    dueAt: mergeDueAtPreservingTime(
                      local.dueAt,
                      remote.dueAt ?? base?.dueAt ?? null,
                    ),
                    recurrence: local.recurrence,
                    createdAt: resolvePreservedCreatedAt(
                      local,
                      base?.createdAt,
                      remote.createdAt,
                    ),
                    subtasks: local.subtasks,
                    notes: local.notes,
                    rawEntity: remote.rawEntity,
                  }),
                2,
                retryBaseMs,
              );
              nextRecords[id] = buildSnapshot(updated, localMtime);
              summary.updatedRemote += 1;
              this.debugLog(`[Sync] Pushed local update id=${id}`);
            } catch (err) {
              if (err instanceof AuthExpiredError) throw err;
              const errMsg = `Update remote "${local.title}": ${err instanceof Error ? err.message : String(err)}`;
              summary.errors.push(errMsg);
              this.debugLog(`[SyncError] ${errMsg}`);
            }
          } else if (!localChanged && remoteChanged) {
            actions.push({ type: 'update-local', id, title: remote.title });
            if (!dryRun) {
              const patched = patchLocalTaskLines(local, remote, formatOpts);
              edits.push({
                start: local.lineStart,
                end: local.lineEnd,
                replacement: patched,
              });
              nextRecords[id] = buildSnapshot(remote, localMtime);
            }
            summary.updatedLocal += 1;
            this.debugLog(`[Sync] Pulled remote update id=${id}`);
          } else {
            summary.conflictsResolved += 1;
            if (remote.updatedAt >= localMtime) {
              actions.push({
                type: 'conflict',
                id,
                title: remote.title,
                detail: t('dryRunDetailRemoteNewer')(local.title),
              });
              if (!dryRun) {
                const patched = patchLocalTaskLines(local, remote, formatOpts);
                edits.push({
                  start: local.lineStart,
                  end: local.lineEnd,
                  replacement: patched,
                });
                nextRecords[id] = buildSnapshot(remote, localMtime);
              }
              summary.updatedLocal += 1;
              this.debugLog(
                `[Sync] Conflict LWW (remote newer) id=${id}: prevLocal="${local.title}" -> remote="${remote.title}"`,
              );
            } else {
              actions.push({
                type: 'conflict',
                id,
                title: local.title,
                detail: t('dryRunDetailLocalNewer')(remote.title),
              });
              if (dryRun) {
                summary.updatedRemote += 1;
                continue;
              }
              try {
                await throttleIfNeeded();
                const updated = await withRetry(
                  () =>
                    provider.updateTodo({
                      id,
                      tag: remote.tag,
                      title: local.title,
                      completed: local.completed,
                      dueAt: mergeDueAtPreservingTime(
                        local.dueAt,
                        remote.dueAt ?? base?.dueAt ?? null,
                      ),
                      recurrence: local.recurrence,
                      createdAt: resolvePreservedCreatedAt(
                        local,
                        base?.createdAt,
                        remote.createdAt,
                      ),
                      subtasks: local.subtasks,
                      notes: local.notes,
                      rawEntity: remote.rawEntity,
                    }),
                  2,
                  retryBaseMs,
                );
                nextRecords[id] = buildSnapshot(updated, localMtime);
                summary.updatedRemote += 1;
                this.debugLog(
                  `[Sync] Conflict LWW (local newer) id=${id}: prevRemote="${remote.title}" -> local="${local.title}"`,
                );
              } catch (err) {
                if (err instanceof AuthExpiredError) throw err;
                const errMsg = `Conflict push "${local.title}": ${err instanceof Error ? err.message : String(err)}`;
                summary.errors.push(errMsg);
                this.debugLog(`[SyncError] ${errMsg}`);
              }
            }
          }
        }
      }

      if (!dryRun) {
        // 4. Write updated Markdown file if there were local edits/appends
        if (edits.length > 0 || appends.length > 0) {
          const nextContent = applyLineEdits(
            doc.lines,
            edits,
            appends,
            currentSectionHeading,
            doc.hasSectionHeading,
            doc.sectionEndLine,
          );
          if (nextContent !== fileData.content) {
            this.lastWrittenHash = simpleHash(nextContent);
            this.lastWrittenAt = Date.now();
            await this.fileAdapter.write(nextContent);
          }
        }

        // 5. Persist updated sync state
        const syncSucceeded = summary.errors.length === 0;
        await this.saveSyncState({
          syncTag: syncSucceeded
            ? (remoteRes.nextSyncTag ?? baseSyncTag)
            : baseSyncTag,
          lastSyncAt: Date.now(),
          records: nextRecords,
          appliedDefaultTag: currentDefaultTag,
          syncedTargetFilePath: currentTargetFilePath,
          syncedSectionHeading: currentSectionHeading,
          syncedCompletedScope: syncSucceeded
            ? settings.completedSyncScope
            : prevState.syncedCompletedScope,
          syncedCompletedSinceDate: syncSucceeded
            ? currentCompletedSinceDate
            : prevState.syncedCompletedSinceDate,
        });
      }

      return { actions, summary };
    } finally {
      this.syncing = false;
    }
  }
}
