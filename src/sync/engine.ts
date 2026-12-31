import { parseDocumentTasks } from '../markdown/parser';
import { normalizeDefaultTag } from '../markdown/tokens';
import {
  applyLineEdits,
  attachMiIdToLine,
  type FormatTaskOptions,
  type LineEdit,
} from '../markdown/writer';
import { simpleHash } from '../providers/crypto';
import { AuthExpiredError, type TodoProvider } from '../providers/provider';
import type {
  DryRunPlan,
  PluginSettings,
  SyncRecordSnapshot,
  SyncState,
  SyncSummary,
  TaskFormat,
} from '../types';
import { partitionLocalTasks, planThreeWaySync } from './planner';
import { buildSnapshot, evaluateSyncBaseline } from './policy';
import { sleep, withRetry } from './retry';

export interface TargetFileAdapter {
  read(): Promise<{ content: string; mtime: number; exists: boolean }>;
  write(content: string): Promise<void>;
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

    try {
      const provider = this.getProvider();
      const settings = this.getSettings();
      const prevState = this.getSyncState();
      const retryBaseMs = Math.min(settings.requestIntervalMs || 0, 400);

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
        settings.sectionHeading.trim(),
        currentDefaultTag,
        previousDefaultTag,
      );

      const { localById, localNewTasks } = partitionLocalTasks(doc.tasks);
      for (const entry of localNewTasks) {
        if (entry.duplicatedFromId) {
          this.debugLog(
            `[Sync] Duplicate anchor ^mi-${entry.duplicatedFromId} at line ${entry.task.lineStart + 1}; treating as new local task`,
          );
        }
      }

      // 2. Evaluate baseline safety & backfill policy
      const baseline = evaluateSyncBaseline({
        prevState,
        settings,
        fileExists: fileData.exists,
        hasSectionHeading: doc.hasSectionHeading,
        localById,
      });

      if (baseline.shouldResetBaseline) {
        this.debugLog(
          `[Sync] Resetting baseline for safety (${baseline.resetReasons.join(', ')}) -> full pull`,
        );
      }
      if (baseline.needsCompletedBackfill) {
        this.debugLog(
          `[Sync] Completed sync scope widened or legacy baseline (${prevState.syncedCompletedScope ?? 'legacy'}/${prevState.syncedCompletedSinceDate ?? ''} -> ${settings.completedSyncScope}/${baseline.currentCompletedSinceDate}) -> full pull`,
        );
      }

      // 3. Fetch remote changes
      const remoteRes = await withRetry(
        () => provider.fetchChanges(baseline.effectiveSyncTag),
        2,
        retryBaseMs,
      );
      this.debugLog(
        `[Sync] Fetched remote: provider=${provider.id} isFullSync=${String(remoteRes.isFullSync)} items=${remoteRes.items.length} deleted=${remoteRes.deletedIds.length} hasSyncTag=${String(Boolean(baseline.effectiveSyncTag))}`,
      );

      // 4. Plan three-way merge operations (pure decision)
      const plan = planThreeWaySync({
        doc,
        localById,
        localNewTasks,
        remoteItems: remoteRes.items,
        remoteDeletedIds: remoteRes.deletedIds,
        isFullSync: remoteRes.isFullSync,
        baseRecords: baseline.effectivePrevRecords,
        settings,
        formatOpts,
        localMtime,
      });

      if (dryRun) {
        return { actions: plan.actions, summary: plan.summary };
      }

      // 5. Execute planned operations with throttling, retry, and error isolation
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
      const nextRecords: Record<string, SyncRecordSnapshot> = {
        ...baseline.effectivePrevRecords,
      };
      const edits: LineEdit[] = [];
      const appends: string[][] = [];
      let writeOpsCount = 0;

      const throttleIfNeeded = async () => {
        if (writeOpsCount > 0 && settings.requestIntervalMs > 0) {
          await sleep(settings.requestIntervalMs);
        }
        writeOpsCount += 1;
      };

      for (const op of plan.operations) {
        switch (op.kind) {
          case 'create-remote': {
            try {
              await throttleIfNeeded();
              const created = await withRetry(
                () => provider.createTodo(op.payload),
                2,
                retryBaseMs,
              );
              const updatedMainLine = attachMiIdToLine(
                op.local.rawLine,
                created.id,
              );
              const preservedChildren = doc.lines.slice(
                op.local.lineStart + 1,
                op.local.lineEnd + 1,
              );
              edits.push({
                start: op.local.lineStart,
                end: op.local.lineEnd,
                replacement: [updatedMainLine, ...preservedChildren],
              });
              if (op.conflictFromId) {
                delete nextRecords[op.conflictFromId];
                summary.conflictsResolved += 1;
                this.debugLog(
                  `[Sync] Conflict (local modified vs remote deleted) id=${op.conflictFromId} -> recreated id=${created.id}`,
                );
              } else {
                this.debugLog(`[Sync] Created remote todo id=${created.id}`);
              }
              nextRecords[created.id] = buildSnapshot(created, localMtime);
              summary.createdRemote += 1;
            } catch (err) {
              if (err instanceof AuthExpiredError) throw err;
              const prefix = op.conflictFromId ? 'Recreate' : 'Create';
              const errMsg = `${prefix} "${op.local.title}": ${err instanceof Error ? err.message : String(err)}`;
              summary.errors.push(errMsg);
              this.debugLog(`[SyncError] ${errMsg}`);
            }
            break;
          }

          case 'update-remote': {
            try {
              await throttleIfNeeded();
              const updated = await withRetry(
                () => provider.updateTodo(op.payload),
                2,
                retryBaseMs,
              );
              nextRecords[op.id] = buildSnapshot(updated, localMtime);
              summary.updatedRemote += 1;
              if (op.isConflict) {
                summary.conflictsResolved += 1;
                this.debugLog(
                  `[Sync] Conflict LWW (local newer) id=${op.id}: prevRemote="${op.prevRemoteTitle ?? ''}" -> local="${op.local.title}"`,
                );
              } else {
                this.debugLog(`[Sync] Pushed local update id=${op.id}`);
              }
            } catch (err) {
              if (err instanceof AuthExpiredError) throw err;
              const prefix = op.isConflict ? 'Conflict push' : 'Update remote';
              const errMsg = `${prefix} "${op.local.title}": ${err instanceof Error ? err.message : String(err)}`;
              summary.errors.push(errMsg);
              this.debugLog(`[SyncError] ${errMsg}`);
            }
            break;
          }

          case 'delete-remote': {
            try {
              await throttleIfNeeded();
              await withRetry(
                () => provider.deleteTodo(op.id, op.eTag),
                2,
                retryBaseMs,
              );
              delete nextRecords[op.id];
              summary.deletedRemote += 1;
              this.debugLog(`[Sync] Deleted remotely id=${op.id}`);
            } catch (err) {
              if (err instanceof AuthExpiredError) throw err;
              const errMsg = `Delete remote ${op.id}: ${err instanceof Error ? err.message : String(err)}`;
              summary.errors.push(errMsg);
              this.debugLog(`[SyncError] ${errMsg}`);
            }
            break;
          }

          case 'create-local': {
            appends.push(op.lines);
            nextRecords[op.id] = op.snapshot;
            summary.createdLocal += 1;
            if (op.isConflict) {
              summary.conflictsResolved += 1;
              this.debugLog(
                `[Sync] Conflict (remote modified vs local deleted) id=${op.id} -> restored locally`,
              );
            } else {
              this.debugLog(`[Sync] Pulled new remote todo id=${op.id}`);
            }
            break;
          }

          case 'update-local': {
            edits.push({
              start: op.local.lineStart,
              end: op.local.lineEnd,
              replacement: op.lines,
            });
            if (op.snapshot) {
              nextRecords[op.id] = op.snapshot;
            }
            summary.updatedLocal += 1;
            if (op.isConflict) {
              summary.conflictsResolved += 1;
              this.debugLog(
                `[Sync] Conflict LWW (remote newer) id=${op.id}: prevLocal="${op.prevLocalTitle ?? ''}" -> remote="${op.remoteTitle ?? ''}"`,
              );
            } else if (op.isReformat) {
              this.debugLog(`[Sync] Reformatted local task line id=${op.id}`);
            } else {
              this.debugLog(`[Sync] Pulled remote update id=${op.id}`);
            }
            break;
          }

          case 'delete-local': {
            edits.push({
              start: op.local.lineStart,
              end: op.local.lineEnd,
              replacement: [],
            });
            delete nextRecords[op.id];
            summary.deletedLocal += 1;
            this.debugLog(`[Sync] Deleted locally (removed remotely) id=${op.id}`);
            break;
          }

          case 'drop-snapshot': {
            delete nextRecords[op.id];
            if (op.reason === 'completed-protected') {
              this.debugLog(
                `[Sync] Local removed completed task id=${op.id}; skipping remote delete per setting`,
              );
            }
            break;
          }

          case 'touch-snapshot': {
            nextRecords[op.id] = op.snapshot;
            break;
          }
        }
      }

      // 6. Write updated Markdown file if there were local edits/appends
      if (edits.length > 0 || appends.length > 0) {
        const nextContent = applyLineEdits(
          doc.lines,
          edits,
          appends,
          baseline.currentSectionHeading,
          doc.hasSectionHeading,
          doc.sectionEndLine,
        );
        if (nextContent !== fileData.content) {
          this.lastWrittenHash = simpleHash(nextContent);
          this.lastWrittenAt = Date.now();
          await this.fileAdapter.write(nextContent);
        }
      }

      // 7. Persist updated sync state
      const syncSucceeded = summary.errors.length === 0;
      await this.saveSyncState({
        syncTag: syncSucceeded
          ? (remoteRes.nextSyncTag ?? baseline.baseSyncTag)
          : baseline.baseSyncTag,
        lastSyncAt: Date.now(),
        records: nextRecords,
        appliedDefaultTag: currentDefaultTag,
        syncedTargetFilePath: baseline.currentTargetFilePath,
        syncedSectionHeading: baseline.currentSectionHeading,
        syncedCompletedScope: syncSucceeded
          ? settings.completedSyncScope
          : prevState.syncedCompletedScope,
        syncedCompletedSinceDate: syncSucceeded
          ? baseline.currentCompletedSinceDate
          : prevState.syncedCompletedSinceDate,
      });

      return { actions: plan.actions, summary };
    } finally {
      this.syncing = false;
    }
  }
}
