import { t } from '../i18n';
import {
  computeTaskContentHash,
  type ParsedDocument,
  type ParsedLocalTask,
} from '../markdown/parser';
import { parseLocalDateTime } from '../markdown/tokens';
import {
  formatRemoteTaskLines,
  patchLocalTaskLines,
  reformatLocalTaskLine,
  type FormatTaskOptions,
} from '../markdown/writer';
import type {
  CreateTodoInput,
  DryRunAction,
  PluginSettings,
  RemoteTodoItem,
  SyncRecordSnapshot,
  SyncSummary,
  UpdateTodoInput,
} from '../types';
import {
  buildSnapshot,
  mergeDueAtPreservingTime,
  resolvePreservedCreatedAt,
  shouldPullCompleted,
} from './policy';

export interface LocalNewTaskEntry {
  task: ParsedLocalTask;
  duplicatedFromId?: string;
}

export type SyncOperation =
  | {
      kind: 'create-remote';
      local: ParsedLocalTask;
      payload: CreateTodoInput;
      duplicatedFromId?: string;
      conflictFromId?: string;
    }
  | {
      kind: 'update-remote';
      id: string;
      local: ParsedLocalTask;
      payload: UpdateTodoInput;
      isConflict: boolean;
      prevRemoteTitle?: string;
    }
  | {
      kind: 'delete-remote';
      id: string;
      eTag: string;
      title: string;
    }
  | {
      kind: 'create-local';
      id: string;
      remote: RemoteTodoItem;
      lines: string[];
      snapshot: SyncRecordSnapshot;
      isConflict: boolean;
    }
  | {
      kind: 'update-local';
      id: string;
      local: ParsedLocalTask;
      lines: string[];
      snapshot?: SyncRecordSnapshot;
      isConflict: boolean;
      isReformat: boolean;
      prevLocalTitle?: string;
      remoteTitle?: string;
    }
  | {
      kind: 'delete-local';
      id: string;
      local: ParsedLocalTask;
    }
  | {
      kind: 'drop-snapshot';
      id: string;
      reason: 'both-deleted' | 'completed-protected';
    }
  | {
      kind: 'touch-snapshot';
      id: string;
      snapshot: SyncRecordSnapshot;
    };

export interface ThreeWayPlanInput {
  doc: ParsedDocument;
  localById: Map<string, ParsedLocalTask>;
  localNewTasks: LocalNewTaskEntry[];
  remoteItems: RemoteTodoItem[];
  remoteDeletedIds: string[];
  isFullSync: boolean;
  baseRecords: Record<string, SyncRecordSnapshot>;
  settings: PluginSettings;
  formatOpts: FormatTaskOptions;
  localMtime: number;
}

export interface ThreeWaySyncPlan {
  operations: SyncOperation[];
  actions: DryRunAction[];
  summary: SyncSummary;
}

export function partitionLocalTasks(tasks: ParsedLocalTask[]): {
  localById: Map<string, ParsedLocalTask>;
  localNewTasks: LocalNewTaskEntry[];
} {
  const localById = new Map<string, ParsedLocalTask>();
  const localNewTasks: LocalNewTaskEntry[] = [];
  for (const task of tasks) {
    if (task.miId) {
      if (localById.has(task.miId)) {
        localNewTasks.push({ task, duplicatedFromId: task.miId });
      } else {
        localById.set(task.miId, task);
      }
    } else {
      localNewTasks.push({ task });
    }
  }
  return { localById, localNewTasks };
}

export function planThreeWaySync(input: ThreeWayPlanInput): ThreeWaySyncPlan {
  const {
    doc,
    localById,
    localNewTasks,
    remoteItems,
    remoteDeletedIds,
    isFullSync,
    baseRecords,
    settings,
    formatOpts,
    localMtime,
  } = input;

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
  const operations: SyncOperation[] = [];

  const remoteMap = new Map<string, RemoteTodoItem>();
  for (const item of remoteItems) {
    remoteMap.set(item.id, item);
  }
  const remoteDeletedSet = new Set<string>(remoteDeletedIds);

  // 1. Newly created local tasks (no ^mi-ID or duplicate anchor split as new)
  for (const { task: local, duplicatedFromId } of localNewTasks) {
    if (!local.title.trim()) continue;
    actions.push({
      type: 'create-remote',
      title: local.title,
      detail: duplicatedFromId
        ? t('dryRunDetailDuplicateAnchor')(duplicatedFromId)
        : undefined,
    });
    operations.push({
      kind: 'create-remote',
      local,
      duplicatedFromId,
      payload: {
        title: local.title,
        completed: local.completed,
        dueAt: local.dueAt,
        recurrence: local.recurrence,
        createdAt: resolvePreservedCreatedAt(local),
        subtasks: local.subtasks,
        notes: local.notes,
      },
    });
    summary.createdRemote += 1;
  }

  // 2. Collect all known anchored IDs across Local, Remote, and Base Snapshot
  const allIds = new Set<string>([
    ...localById.keys(),
    ...remoteMap.keys(),
    ...Object.keys(baseRecords),
  ]);

  for (const id of allIds) {
    const local = localById.get(id);
    const remote = remoteMap.get(id);
    const base = baseRecords[id];

    const explicitlyDeletedRemotely =
      remoteDeletedSet.has(id) || (isFullSync && !remote);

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
        operations.push({
          kind: 'create-remote',
          local,
          conflictFromId: id,
          payload: {
            title: local.title,
            completed: local.completed,
            dueAt: mergeDueAtPreservingTime(local.dueAt, base.dueAt),
            recurrence: local.recurrence,
            createdAt: resolvePreservedCreatedAt(local, base.createdAt),
            subtasks: local.subtasks,
            notes: local.notes,
          },
        });
        summary.createdRemote += 1;
        summary.conflictsResolved += 1;
      } else {
        actions.push({ type: 'delete-local', id, title: local.title });
        operations.push({ kind: 'delete-local', id, local });
        summary.deletedLocal += 1;
      }
      continue;
    }

    // Case 2: Remote new (not in local, not in base)
    if (!local && remote && !base) {
      if (!shouldPullCompleted(remote, settings)) {
        continue;
      }
      actions.push({ type: 'create-local', id, title: remote.title });
      operations.push({
        kind: 'create-local',
        id,
        remote,
        lines: formatRemoteTaskLines(remote, formatOpts),
        snapshot: buildSnapshot(remote, localMtime),
        isConflict: false,
      });
      summary.createdLocal += 1;
      continue;
    }

    // Case 3: Deleted locally (not in local, exists in base)
    if (!local && base) {
      if (explicitlyDeletedRemotely) {
        operations.push({
          kind: 'drop-snapshot',
          id,
          reason: 'both-deleted',
        });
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
        operations.push({
          kind: 'create-local',
          id,
          remote,
          lines: formatRemoteTaskLines(remote, formatOpts),
          snapshot: buildSnapshot(remote, localMtime),
          isConflict: true,
        });
        summary.createdLocal += 1;
        summary.conflictsResolved += 1;
        continue;
      }

      const isCompleted = remote ? remote.completed : base.completed;
      if (isCompleted && !settings.deleteRemoteCompleted) {
        operations.push({
          kind: 'drop-snapshot',
          id,
          reason: 'completed-protected',
        });
        continue;
      }

      const title = remote?.title || base.title;
      actions.push({ type: 'delete-remote', id, title });
      operations.push({
        kind: 'delete-remote',
        id,
        eTag: remote?.tag || base.tag,
        title,
      });
      summary.deletedRemote += 1;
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
        operations.push({
          kind: 'update-remote',
          id,
          local,
          isConflict: false,
          payload: {
            id,
            tag: base.tag,
            title: local.title,
            completed: local.completed,
            dueAt: mergeDueAtPreservingTime(local.dueAt, base.dueAt),
            recurrence: local.recurrence,
            createdAt: resolvePreservedCreatedAt(local, base.createdAt),
            subtasks: local.subtasks,
            notes: local.notes,
            rawEntity: base.remoteMeta ? { ...base.remoteMeta } : undefined,
          },
        });
        summary.updatedRemote += 1;
      } else {
        const preservedCreatedAt =
          base.createdAt ??
          (local.createdDate
            ? (parseLocalDateTime(local.createdDate) ?? undefined)
            : undefined);
        const updatedSnapshot =
          preservedCreatedAt && !base.createdAt
            ? { ...base, createdAt: preservedCreatedAt }
            : undefined;
        const reformatted = reformatLocalTaskLine(
          local,
          formatOpts,
          preservedCreatedAt,
        );
        if (reformatted !== local.rawLine) {
          const preservedChildren = doc.lines.slice(
            local.lineStart + 1,
            local.lineEnd + 1,
          );
          actions.push({ type: 'update-local', id, title: local.title });
          operations.push({
            kind: 'update-local',
            id,
            local,
            lines: [reformatted, ...preservedChildren],
            snapshot: updatedSnapshot,
            isConflict: false,
            isReformat: true,
          });
          summary.updatedLocal += 1;
        } else if (updatedSnapshot) {
          operations.push({
            kind: 'touch-snapshot',
            id,
            snapshot: updatedSnapshot,
          });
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
        const snapshot = buildSnapshot(remote, localMtime);
        const reformatted = reformatLocalTaskLine(
          local,
          formatOpts,
          remote.createdAt || base?.createdAt,
        );
        if (reformatted !== local.rawLine) {
          const preservedChildren = doc.lines.slice(
            local.lineStart + 1,
            local.lineEnd + 1,
          );
          actions.push({ type: 'update-local', id, title: remote.title });
          operations.push({
            kind: 'update-local',
            id,
            local,
            lines: [reformatted, ...preservedChildren],
            snapshot,
            isConflict: false,
            isReformat: true,
          });
          summary.updatedLocal += 1;
        } else {
          operations.push({ kind: 'touch-snapshot', id, snapshot });
        }
        continue;
      }

      const localChanged = !base || localHash !== base.contentHash;
      const remoteChanged = !base || remoteHash !== base.contentHash;

      if (localChanged && !remoteChanged) {
        actions.push({ type: 'update-remote', id, title: local.title });
        operations.push({
          kind: 'update-remote',
          id,
          local,
          isConflict: false,
          payload: {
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
          },
        });
        summary.updatedRemote += 1;
      } else if (!localChanged && remoteChanged) {
        actions.push({ type: 'update-local', id, title: remote.title });
        operations.push({
          kind: 'update-local',
          id,
          local,
          lines: patchLocalTaskLines(local, remote, formatOpts),
          snapshot: buildSnapshot(remote, localMtime),
          isConflict: false,
          isReformat: false,
        });
        summary.updatedLocal += 1;
      } else {
        summary.conflictsResolved += 1;
        if (remote.updatedAt >= localMtime) {
          actions.push({
            type: 'conflict',
            id,
            title: remote.title,
            detail: t('dryRunDetailRemoteNewer')(local.title),
          });
          operations.push({
            kind: 'update-local',
            id,
            local,
            lines: patchLocalTaskLines(local, remote, formatOpts),
            snapshot: buildSnapshot(remote, localMtime),
            isConflict: true,
            isReformat: false,
            prevLocalTitle: local.title,
            remoteTitle: remote.title,
          });
          summary.updatedLocal += 1;
        } else {
          actions.push({
            type: 'conflict',
            id,
            title: local.title,
            detail: t('dryRunDetailLocalNewer')(remote.title),
          });
          operations.push({
            kind: 'update-remote',
            id,
            local,
            isConflict: true,
            prevRemoteTitle: remote.title,
            payload: {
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
            },
          });
          summary.updatedRemote += 1;
        }
      }
      continue;
    }

    // Case 6: Orphan anchor in full sync (exists locally with ^mi-ID, absent remotely and in base)
    if (local && !remote && !base && isFullSync) {
      if (!local.title.trim()) continue;
      actions.push({
        type: 'create-remote',
        id,
        title: local.title,
        detail: t('dryRunDetailOrphanAnchor')(id),
      });
      operations.push({
        kind: 'create-remote',
        local,
        payload: {
          title: local.title,
          completed: local.completed,
          dueAt: local.dueAt,
          recurrence: local.recurrence,
          createdAt: resolvePreservedCreatedAt(local),
          subtasks: local.subtasks,
          notes: local.notes,
        },
      });
      summary.createdRemote += 1;
    }
  }

  return { operations, actions, summary };
}
