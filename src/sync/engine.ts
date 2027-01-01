import {
  parseDocumentTasks,
  type ParsedLocalTask,
} from '../markdown/parser';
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

export const SYNC_STALE_ABORTED = 'SYNC_STALE_ABORTED';

export interface TargetFileReadResult {
  content: string;
  mtime: number;
  exists: boolean;
  path?: string;
}

export interface TargetFileAdapter {
  read(): Promise<TargetFileReadResult>;
  write(content: string, targetPath?: string): Promise<void>;
  process?(
    updater: (latestContent: string) => string,
    targetPath?: string,
  ): Promise<{ written: boolean; content: string }>;
}

type PendingLocalEdit =
  | {
      kind: 'attach-anchor';
      miId: string;
      title: string;
      originalRawLine: string;
      lineStart: number;
      lineEnd: number;
      replacement: string[];
    }
  | {
      kind: 'task-edit';
      miId: string;
      title: string;
      lineStart: number;
      lineEnd: number;
      replacement: string[];
      previousSnapshot?: SyncRecordSnapshot;
    };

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
    private readonly retryBaseMs = 400,
    private readonly getGeneration: () => number = () => 0,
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
      const startGen = this.getGeneration();
      const provider = this.getProvider();
      const settings = this.getSettings();
      const prevState = this.getSyncState();
      const retryBaseMs = this.retryBaseMs;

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
      const pendingEdits: PendingLocalEdit[] = [];
      const appends: string[][] = [];
      let writeOpsCount = 0;
      let hasStateChanges = false;
      let authExpiredError: AuthExpiredError | null = null;

      const throttleIfNeeded = async () => {
        if (writeOpsCount > 0 && settings.requestIntervalMs > 0) {
          await sleep(settings.requestIntervalMs);
        }
        writeOpsCount += 1;
      };

      opLoop: for (const op of plan.operations) {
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
              pendingEdits.push({
                kind: 'attach-anchor',
                miId: created.id,
                title: op.local.title,
                originalRawLine: op.local.rawLine,
                lineStart: op.local.lineStart,
                lineEnd: op.local.lineEnd,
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
              hasStateChanges = true;
              summary.createdRemote += 1;
            } catch (err) {
              if (err instanceof AuthExpiredError) {
                authExpiredError = err;
                break opLoop;
              }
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
              hasStateChanges = true;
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
              if (err instanceof AuthExpiredError) {
                authExpiredError = err;
                break opLoop;
              }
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
              hasStateChanges = true;
              summary.deletedRemote += 1;
              this.debugLog(`[Sync] Deleted remotely id=${op.id}`);
            } catch (err) {
              if (err instanceof AuthExpiredError) {
                authExpiredError = err;
                break opLoop;
              }
              const errMsg = `Delete remote ${op.id}: ${err instanceof Error ? err.message : String(err)}`;
              summary.errors.push(errMsg);
              this.debugLog(`[SyncError] ${errMsg}`);
            }
            break;
          }

          case 'create-local': {
            appends.push(op.lines);
            nextRecords[op.id] = op.snapshot;
            hasStateChanges = true;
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
            pendingEdits.push({
              kind: 'task-edit',
              miId: op.id,
              title: op.local.title,
              lineStart: op.local.lineStart,
              lineEnd: op.local.lineEnd,
              replacement: op.lines,
              previousSnapshot: baseline.effectivePrevRecords[op.id],
            });
            if (op.snapshot) {
              nextRecords[op.id] = op.snapshot;
              hasStateChanges = true;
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
            pendingEdits.push({
              kind: 'task-edit',
              miId: op.id,
              title: op.local.title,
              lineStart: op.local.lineStart,
              lineEnd: op.local.lineEnd,
              replacement: [],
              previousSnapshot: baseline.effectivePrevRecords[op.id],
            });
            delete nextRecords[op.id];
            hasStateChanges = true;
            summary.deletedLocal += 1;
            this.debugLog(`[Sync] Deleted locally (removed remotely) id=${op.id}`);
            break;
          }

          case 'drop-snapshot': {
            delete nextRecords[op.id];
            hasStateChanges = true;
            if (op.reason === 'completed-protected') {
              this.debugLog(
                `[Sync] Local removed completed task id=${op.id}; skipping remote delete per setting`,
              );
            }
            break;
          }

          case 'touch-snapshot': {
            nextRecords[op.id] = op.snapshot;
            hasStateChanges = true;
            break;
          }
        }
      }

      // 6. Write updated Markdown file with generation check & TOCTOU protection
      if (this.getGeneration() !== startGen) {
        this.debugLog(
          '[Sync] Aborted local write and state persistence because configuration generation changed during sync',
        );
        if (authExpiredError) throw authExpiredError;
        throw new Error(SYNC_STALE_ABORTED);
      }

      const computeSafeNextContent = (latestContent: string): string => {
        if (latestContent === fileData.content) {
          const directEdits: LineEdit[] = pendingEdits.map((e) => ({
            start: e.lineStart,
            end: e.lineEnd,
            replacement: e.replacement,
          }));
          return applyLineEdits(
            doc.lines,
            directEdits,
            appends,
            baseline.currentSectionHeading,
            doc.hasSectionHeading,
            doc.sectionEndLine,
          );
        }

        this.debugLog(
          '[Sync] Detected concurrent external edit during sync; relocating local edits safely',
        );
        const latestDoc = parseDocumentTasks(
          latestContent,
          baseline.currentSectionHeading,
          currentDefaultTag,
          previousDefaultTag,
        );
        const latestById = new Map<string, ParsedLocalTask>();
        for (const task of latestDoc.tasks) {
          if (task.miId && !latestById.has(task.miId)) {
            latestById.set(task.miId, task);
          }
        }

        const relocatedEdits: LineEdit[] = [];
        const claimedAnchorLines = new Set<number>();

        for (const edit of pendingEdits) {
          if (edit.kind === 'attach-anchor') {
            let matchedLineIdx = -1;
            if (
              !claimedAnchorLines.has(edit.lineStart) &&
              latestDoc.lines[edit.lineStart] === edit.originalRawLine
            ) {
              matchedLineIdx = edit.lineStart;
            } else {
              for (
                let idx = latestDoc.sectionStartLine;
                idx < latestDoc.sectionEndLine;
                idx++
              ) {
                if (
                  !claimedAnchorLines.has(idx) &&
                  latestDoc.lines[idx] === edit.originalRawLine
                ) {
                  matchedLineIdx = idx;
                  break;
                }
              }
            }

            if (matchedLineIdx >= 0) {
              claimedAnchorLines.add(matchedLineIdx);
              relocatedEdits.push({
                start: matchedLineIdx,
                end: matchedLineIdx,
                replacement: [attachMiIdToLine(edit.originalRawLine, edit.miId)],
              });
            } else {
              const errMsg = `Concurrent edit prevented attaching ^mi-${edit.miId} to "${edit.title}"`;
              summary.errors.push(errMsg);
              this.debugLog(`[SyncError] ${errMsg}`);
            }
            continue;
          }

          const latestTask = latestById.get(edit.miId);
          if (latestTask) {
            relocatedEdits.push({
              start: latestTask.lineStart,
              end: latestTask.lineEnd,
              replacement: edit.replacement,
            });
          } else {
            if (edit.previousSnapshot) {
              nextRecords[edit.miId] = edit.previousSnapshot;
            } else {
              delete nextRecords[edit.miId];
            }
            const errMsg = `Concurrent edit skipped local update for "${edit.title}" (^mi-${edit.miId})`;
            summary.errors.push(errMsg);
            this.debugLog(`[SyncError] ${errMsg}`);
          }
        }

        return applyLineEdits(
          latestDoc.lines,
          relocatedEdits,
          appends,
          baseline.currentSectionHeading,
          latestDoc.hasSectionHeading,
          latestDoc.sectionEndLine,
        );
      };

      if (pendingEdits.length > 0 || appends.length > 0) {
        if (this.fileAdapter.process) {
          await this.fileAdapter.process((latestContent) => {
            const nextContent = computeSafeNextContent(latestContent);
            if (nextContent !== latestContent) {
              this.lastWrittenHash = simpleHash(nextContent);
              this.lastWrittenAt = Date.now();
            }
            return nextContent;
          }, fileData.path);
        } else {
          const latestFile = await this.fileAdapter.read();
          const nextContent = computeSafeNextContent(latestFile.content);
          if (nextContent !== latestFile.content) {
            this.lastWrittenHash = simpleHash(nextContent);
            this.lastWrittenAt = Date.now();
            await this.fileAdapter.write(nextContent, fileData.path);
          }
        }
      }

      // 7. Persist updated sync state (verify generation again before saving)
      if (this.getGeneration() !== startGen) {
        this.debugLog(
          '[Sync] Aborted sync state persistence because configuration generation changed during write',
        );
        if (authExpiredError) throw authExpiredError;
        throw new Error(SYNC_STALE_ABORTED);
      }

      const syncSucceeded =
        summary.errors.length === 0 && authExpiredError === null;
      if (authExpiredError === null || hasStateChanges) {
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
      }

      if (authExpiredError) {
        throw authExpiredError;
      }

      return { actions: plan.actions, summary };
    } finally {
      this.syncing = false;
    }
  }
}
