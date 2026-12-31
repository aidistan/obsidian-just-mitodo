export type ProviderType = 'hyperconnect' | 'webcookie';

export type TaskFormat = 'emoji' | 'dataview';

export type CompletedSyncScope = 'incomplete-only' | 'since-date' | 'all';

export type RecurrenceRule =
  | 'daily'
  | 'weekly'
  | 'weekday'
  | 'monthly'
  | 'yearly'
  | null;

export interface RemoteSubtaskItem {
  id?: string;
  title: string;
  completed: boolean;
}

export interface RemoteTodoItem {
  id: string;
  /** Optimistic lock eTag / tag from Xiaomi server */
  tag: string;
  title: string;
  completed: boolean;
  completedAt: number | null;
  dueAt: number | null;
  firstRemindAt: number | null;
  recurrence: RecurrenceRule;
  createdAt: number;
  updatedAt: number;
  subtasks: RemoteSubtaskItem[];
  notes: string[];
  deleted?: boolean;
  rawEntity?: Record<string, unknown>;
}

export interface CreateTodoInput {
  title: string;
  completed: boolean;
  dueAt: number | null;
  recurrence: RecurrenceRule;
  createdAt?: number;
  subtasks: RemoteSubtaskItem[];
  notes: string[];
}

export interface UpdateTodoInput extends CreateTodoInput {
  id: string;
  tag: string;
  rawEntity?: Record<string, unknown>;
}

export interface FetchChangesResult {
  items: RemoteTodoItem[];
  deletedIds: string[];
  nextSyncTag: string | null;
  isFullSync: boolean;
}

export interface SyncRecordSnapshot {
  id: string;
  tag: string;
  title: string;
  completed: boolean;
  dueAt: number | null;
  recurrence: RecurrenceRule;
  createdAt?: number;
  subtasksHash: string;
  contentHash: string;
  remoteUpdatedAt: number;
  localUpdatedAt: number;
}

export interface SyncState {
  syncTag: string | null;
  lastSyncAt: number;
  records: Record<string, SyncRecordSnapshot>;
  appliedDefaultTag?: string;
  syncedTargetFilePath?: string;
  syncedSectionHeading?: string;
  syncedCompletedScope?: CompletedSyncScope;
  syncedCompletedSinceDate?: string;
}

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
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date.getTime();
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

export interface PluginSettings {
  provider: ProviderType;
  cloudHost: string;
  webCloudHost: string;
  targetFilePath: string;
  sectionHeading: string;
  writeCreatedDate: boolean;
  defaultTag: string;
  completedSyncScope: CompletedSyncScope;
  completedSinceDate: string;
  deleteRemoteCompleted: boolean;
  syncOnStartup: boolean;
  startupDelaySeconds: number;
  autoSyncEnabled: boolean;
  autoSyncIntervalMinutes: number;
  debounceSyncEnabled: boolean;
  debounceDelaySeconds: number;
  requestIntervalMs: number;
  debugLogging: boolean;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  provider: 'hyperconnect',
  cloudHost: 'noteapi.micloud.xiaomi.net',
  webCloudHost: 'i.mi.com',
  targetFilePath: 'MiTodo.md',
  sectionHeading: '',
  writeCreatedDate: true,
  defaultTag: '',
  completedSyncScope: 'incomplete-only',
  completedSinceDate: '',
  deleteRemoteCompleted: false,
  syncOnStartup: true,
  startupDelaySeconds: 10,
  autoSyncEnabled: true,
  autoSyncIntervalMinutes: 15,
  debounceSyncEnabled: true,
  debounceDelaySeconds: 5,
  requestIntervalMs: 300,
  debugLogging: false,
};

export const DEFAULT_SYNC_STATE: SyncState = {
  syncTag: null,
  lastSyncAt: 0,
  records: {},
};

export interface PluginPersistedData {
  settings: PluginSettings;
  syncState: SyncState;
}

export interface HyperConnectCredentials {
  userId: string;
  cUserId: string;
  serviceToken: string;
  ssecurity: string;
  deviceId: string;
  passToken?: string;
  userAgent?: string;
}

export interface WebCookieCredentials {
  cookie: string;
  userId: string;
  serviceToken: string;
  xsrfToken: string;
  deviceId?: string;
  passToken?: string;
  userAgent?: string;
}

export type DryRunActionType =
  | 'create-remote'
  | 'update-remote'
  | 'delete-remote'
  | 'create-local'
  | 'update-local'
  | 'delete-local'
  | 'conflict';

export interface DryRunAction {
  type: DryRunActionType;
  id?: string;
  title: string;
  detail?: string;
}

export interface DryRunPlan {
  actions: DryRunAction[];
  summary: SyncSummary;
}

export interface SyncSummary {
  createdRemote: number;
  updatedRemote: number;
  deletedRemote: number;
  createdLocal: number;
  updatedLocal: number;
  deletedLocal: number;
  conflictsResolved: number;
  errors: string[];
}
