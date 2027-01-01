import { buildSnapshot } from '../../../src/sync/policy';
import {
  DEFAULT_SETTINGS,
  DEFAULT_SYNC_STATE,
  type PluginSettings,
  type RemoteTodoItem,
  type SyncRecordSnapshot,
  type SyncState,
} from '../../../src/types';

export function makeSettings(
  overrides: Partial<PluginSettings> = {},
): PluginSettings {
  return {
    ...DEFAULT_SETTINGS,
    targetFilePath: 'MiTodo.md',
    requestIntervalMs: 0,
    ...overrides,
  };
}

export function makeSyncState(overrides: Partial<SyncState> = {}): SyncState {
  return {
    ...DEFAULT_SYNC_STATE,
    records: {},
    ...overrides,
  };
}

export function makeRemoteTodo(
  overrides: Partial<RemoteTodoItem> = {},
): RemoteTodoItem {
  const id = overrides.id ?? '1';
  const now = 1_700_000_000_000;
  return {
    id,
    tag: `etag-${id}`,
    title: `Todo ${id}`,
    completed: false,
    completedAt: null,
    dueAt: null,
    firstRemindAt: null,
    recurrence: null,
    createdAt: now,
    updatedAt: now,
    subtasks: [],
    notes: [],
    ...overrides,
  };
}

export function makeSnapshot(
  remote: RemoteTodoItem,
  localUpdatedAt = remote.updatedAt,
): SyncRecordSnapshot {
  return buildSnapshot(remote, localUpdatedAt);
}
