import { describe, expect, it } from 'vitest';
import { parseLocalDateTime } from '../src/parser/markdown-tasks';
import type { TodoProvider } from '../src/providers/provider';
import { ThreeWaySyncEngine, type TargetFileAdapter } from '../src/sync/engine';
import {
  DEFAULT_SETTINGS,
  DEFAULT_SYNC_STATE,
  normalizeSectionHeading,
  normalizeTargetFilePath,
  type CreateTodoInput,
  type FetchChangesResult,
  type PluginSettings,
  type RemoteTodoItem,
  type SyncState,
  type UpdateTodoInput,
} from '../src/types';

class InMemoryFileAdapter implements TargetFileAdapter {
  content: string;
  mtime: number;
  exists: boolean;

  constructor(initialContent = '', mtime = 1000, exists?: boolean) {
    this.content = initialContent;
    this.mtime = mtime;
    this.exists = exists ?? initialContent.length > 0;
  }

  async read() {
    return {
      content: this.content,
      mtime: this.mtime,
      exists: this.exists,
    };
  }

  async write(next: string) {
    this.content = next;
    this.exists = true;
    this.mtime += 10;
  }
}

class MockTodoProvider implements TodoProvider {
  readonly id = 'mock';
  private nextId = 100;
  items = new Map<string, RemoteTodoItem>();
  deletedIds: string[] = [];

  isAuthenticated(): boolean {
    return true;
  }

  async fetchChanges(syncTag?: string | null): Promise<FetchChangesResult> {
    return {
      items: Array.from(this.items.values()),
      deletedIds: [...this.deletedIds],
      nextSyncTag: syncTag ? `${syncTag}_next` : 'tag_1',
      isFullSync: !syncTag,
    };
  }

  async createTodo(input: CreateTodoInput): Promise<RemoteTodoItem> {
    const id = String(this.nextId++);
    const item: RemoteTodoItem = {
      id,
      tag: `etag_${id}_1`,
      title: input.title,
      completed: input.completed,
      completedAt: input.completed ? Date.now() : null,
      dueAt: input.dueAt,
      firstRemindAt: input.dueAt,
      recurrence: input.recurrence,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      subtasks: input.subtasks,
      notes: input.notes,
    };
    this.items.set(id, item);
    return item;
  }

  async updateTodo(input: UpdateTodoInput): Promise<RemoteTodoItem> {
    const existing = this.items.get(input.id);
    const item: RemoteTodoItem = {
      id: input.id,
      tag: `${input.tag}_u`,
      title: input.title,
      completed: input.completed,
      completedAt: input.completed ? Date.now() : null,
      dueAt: input.dueAt,
      firstRemindAt: input.dueAt,
      recurrence: input.recurrence,
      createdAt: existing?.createdAt ?? 1700000000000,
      updatedAt: Date.now(),
      subtasks: input.subtasks,
      notes: input.notes,
    };
    this.items.set(input.id, item);
    return item;
  }

  async deleteTodo(id: string): Promise<void> {
    this.items.delete(id);
    this.deletedIds.push(id);
  }
}

describe('ThreeWaySyncEngine', () => {
  it('handles bidirectional create, update, and delete accurately', async () => {
    const file = new InMemoryFileAdapter('- [ ] Local new task\n', 2000);
    const provider = new MockTodoProvider();
    provider.items.set('1', {
      id: '1',
      tag: 'e1',
      title: 'Remote new task',
      completed: false,
      completedAt: null,
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      subtasks: [],
      notes: [],
    });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      requestIntervalMs: 0,
      writeCreatedDate: false,
    };
    let state: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };

    const engine = new ThreeWaySyncEngine(
      file,
      () => provider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
    );

    // First sync: push local new, pull remote new
    const s1 = await engine.sync();
    expect(s1.createdRemote).toBe(1);
    expect(s1.createdLocal).toBe(1);
    expect(file.content).toContain('- [ ] Local new task ^mi-100');
    expect(file.content).toContain('- [ ] Remote new task ^mi-1');
    expect(engine.isSelfWrite(file.content)).toBe(true);

    // Second sync: delete task 1 locally -> should delete remotely
    file.content = '- [ ] Local new task ^mi-100\n';
    file.mtime = 3000;
    const s2 = await engine.sync();
    expect(s2.deletedRemote).toBe(1);
    expect(provider.items.has('1')).toBe(false);

    // Third sync: delete task 100 remotely -> should delete locally
    provider.items.delete('100');
    provider.deletedIds.push('100');
    const s3 = await engine.sync();
    expect(s3.deletedLocal).toBe(1);
    expect(file.content.trim()).toBe('');
  });

  it('resolves concurrent edit conflicts using Last-Write-Wins', async () => {
    const file = new InMemoryFileAdapter(
      '- [ ] Initial title <!-- mi:1 -->\n',
      1000,
    );
    const provider = new MockTodoProvider();
    provider.items.set('1', {
      id: '1',
      tag: 'e1',
      title: 'Initial title',
      completed: false,
      completedAt: null,
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: 1000,
      updatedAt: 1000,
      subtasks: [],
      notes: [],
    });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      requestIntervalMs: 0,
      writeCreatedDate: false,
    };
    let state: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };

    const engine = new ThreeWaySyncEngine(
      file,
      () => provider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
    );

    // Establish baseline
    await engine.sync();

    // Both edit concurrently; remote is newer (5000 > 3000)
    file.content = '- [ ] Local edit <!-- mi:1 -->\n';
    file.mtime = 3000;
    const remoteItem = provider.items.get('1')!;
    remoteItem.title = 'Remote newer edit';
    remoteItem.updatedAt = 5000;

    const summary = await engine.sync();
    expect(summary.conflictsResolved).toBe(1);
    expect(summary.updatedLocal).toBe(1);
    expect(file.content).toContain('Remote newer edit');
  });

  it('dryRun computes actions without modifying local file, remote items, or syncState', async () => {
    const file = new InMemoryFileAdapter('- [ ] Local draft\n', 1000);
    const provider = new MockTodoProvider();
    provider.items.set('1', {
      id: '1',
      tag: 'e1',
      title: 'Remote incoming',
      completed: false,
      completedAt: null,
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: 1000,
      updatedAt: 1000,
      subtasks: [],
      notes: [],
    });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      requestIntervalMs: 0,
      writeCreatedDate: false,
    };
    let state: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };

    const engine = new ThreeWaySyncEngine(
      file,
      () => provider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
    );

    const plan = await engine.dryRun();
    expect(plan.actions).toHaveLength(2);
    expect(plan.summary.createdRemote).toBe(1);
    expect(plan.summary.createdLocal).toBe(1);
    // Nothing mutated
    expect(file.content).toBe('- [ ] Local draft\n');
    expect(provider.items.size).toBe(1);
    expect(Object.keys(state.records)).toHaveLength(0);
  });

  it('respects completedSyncScope and deleteRemoteCompleted protection', async () => {
    const file = new InMemoryFileAdapter('', 1000);
    const provider = new MockTodoProvider();
    provider.items.set('old-done', {
      id: 'old-done',
      tag: 'e1',
      title: 'Old completed',
      completed: true,
      completedAt: new Date(2025, 0, 10).getTime(),
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: new Date(2025, 0, 1).getTime(),
      updatedAt: new Date(2025, 0, 10).getTime(),
      subtasks: [],
      notes: [],
    });
    provider.items.set('recent-done', {
      id: 'recent-done',
      tag: 'e2',
      title: 'Recent completed',
      completed: true,
      completedAt: new Date(2026, 11, 20).getTime(),
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: new Date(2026, 11, 19).getTime(),
      updatedAt: new Date(2026, 11, 20).getTime(),
      subtasks: [],
      notes: [],
    });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      requestIntervalMs: 0,
      writeCreatedDate: false,
      completedSyncScope: 'since-date',
      completedSinceDate: '2026-01-01',
      deleteRemoteCompleted: false,
    };
    let state: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };

    const engine = new ThreeWaySyncEngine(
      file,
      () => provider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
    );

    const s1 = await engine.sync();
    expect(s1.createdLocal).toBe(1);
    expect(file.content).toContain('Recent completed');
    expect(file.content).not.toContain('Old completed');

    // Archive (remove) completed task locally; remote must be preserved when deleteRemoteCompleted=false
    file.content = '';
    const s2 = await engine.sync();
    expect(s2.deletedRemote).toBe(0);
    expect(provider.items.has('recent-done')).toBe(true);
  });

  it('preserves modifications on modify-vs-delete conflicts in both directions', async () => {
    const file = new InMemoryFileAdapter(
      '- [ ] Task A <!-- mi:1 -->\n- [ ] Task B <!-- mi:2 -->\n',
      1000,
    );
    const provider = new MockTodoProvider();
    provider.items.set('1', {
      id: '1',
      tag: 'e1',
      title: 'Task A',
      completed: false,
      completedAt: null,
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: 1000,
      updatedAt: 1000,
      subtasks: [],
      notes: [],
    });
    provider.items.set('2', {
      id: '2',
      tag: 'e2',
      title: 'Task B',
      completed: false,
      completedAt: null,
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: 1000,
      updatedAt: 1000,
      subtasks: [],
      notes: [],
    });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      requestIntervalMs: 0,
      writeCreatedDate: false,
    };
    let state: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };

    const engine = new ThreeWaySyncEngine(
      file,
      () => provider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
    );

    await engine.sync();

    // Task A: modified locally, deleted remotely -> recreate remotely
    // Task B: deleted locally, modified remotely -> restore locally
    file.content = '- [ ] Task A edited locally <!-- mi:1 -->\n';
    provider.items.delete('1');
    provider.deletedIds.push('1');
    provider.items.get('2')!.title = 'Task B edited remotely';
    provider.items.get('2')!.updatedAt = 4000;

    const summary = await engine.sync();
    expect(summary.conflictsResolved).toBe(2);
    expect(summary.createdRemote).toBe(1);
    expect(summary.createdLocal).toBe(1);
    expect(file.content).toContain('Task A edited locally');
    expect(file.content).toContain('Task B edited remotely');
  });

  it('preserves remote reminder HH:mm when pushing local edits and supports Dataview format', async () => {
    const file = new InMemoryFileAdapter('', 1000);
    const provider = new MockTodoProvider();
    const initialDue = parseLocalDateTime('2026-12-25', '14:30')!;
    provider.items.set('10', {
      id: '10',
      tag: 'e1',
      title: '预约体检',
      completed: false,
      completedAt: null,
      dueAt: initialDue,
      firstRemindAt: initialDue,
      recurrence: 'weekly',
      createdAt: parseLocalDateTime('2026-12-20')!,
      updatedAt: 1000,
      subtasks: [],
      notes: [],
    });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      requestIntervalMs: 0,
      writeCreatedDate: true,
    };
    let state: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };

    const engine = new ThreeWaySyncEngine(
      file,
      () => provider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
      () => {},
      async () => 'dataview',
    );

    // 1. Pull remote task in Dataview format (date-only)
    const s1 = await engine.sync();
    expect(s1.createdLocal).toBe(1);
    expect(file.content).toContain(
      '- [ ] 预约体检 [repeat:: every week] [created:: 2026-12-20] [due:: 2026-12-25] ^mi-10',
    );
    expect(file.content).not.toContain('14:30');

    // 2. Immediate re-sync should detect NO changes despite remote having 14:30
    const s2 = await engine.sync();
    expect(s2.updatedLocal).toBe(0);
    expect(s2.updatedRemote).toBe(0);

    // 3. Edit title and move due date locally -> remote should keep original 14:30
    file.content =
      '- [ ] 预约全身体检 [repeat:: every week] [created:: 2026-12-20] [due:: 2026-12-28] ^mi-10\n';
    file.mtime = 5000;
    const s3 = await engine.sync();
    expect(s3.updatedRemote).toBe(1);
    expect(provider.items.get('10')?.title).toBe('预约全身体检');
    expect(provider.items.get('10')?.dueAt).toBe(
      parseLocalDateTime('2026-12-28', '14:30'),
    );

    // 4. Remove due date locally -> remote reminder should be cleared
    file.content =
      '- [ ] 预约全身体检 [repeat:: every week] [created:: 2026-12-20] ^mi-10\n';
    file.mtime = 6000;
    const s4 = await engine.sync();
    expect(s4.updatedRemote).toBe(1);
    expect(provider.items.get('10')?.dueAt).toBeNull();
  });

  it('reformats existing local tasks when writeCreatedDate or Tasks format changes', async () => {
    const file = new InMemoryFileAdapter('', 1000);
    const provider = new MockTodoProvider();
    provider.items.set('20', {
      id: '20',
      tag: 'e1',
      title: '写周报',
      completed: false,
      completedAt: null,
      dueAt: parseLocalDateTime('2026-12-29', '18:00'),
      firstRemindAt: parseLocalDateTime('2026-12-29', '18:00'),
      recurrence: 'weekly',
      createdAt: parseLocalDateTime('2026-12-20')!,
      updatedAt: 1000,
      subtasks: [{ title: '整理数据', completed: false }],
      notes: [],
    });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      requestIntervalMs: 0,
      writeCreatedDate: true,
    };
    let state: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };
    let currentFormat: 'emoji' | 'dataview' = 'emoji';

    const engine = new ThreeWaySyncEngine(
      file,
      () => provider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
      () => {},
      async () => currentFormat,
    );

    // 1. Initial pull with writeCreatedDate=true and Emoji format
    await engine.sync();
    expect(file.content).toContain(
      '- [ ] 写周报 🔁 every week ➕ 2026-12-20 📅 2026-12-29 ^mi-20',
    );
    expect(file.content).toContain('    - [ ] 整理数据');

    // 2. Turn off writeCreatedDate -> next sync removes created date locally
    settings.writeCreatedDate = false;
    const s2 = await engine.sync();
    expect(s2.updatedLocal).toBe(1);
    expect(file.content).toContain(
      '- [ ] 写周报 🔁 every week 📅 2026-12-29 ^mi-20',
    );
    expect(file.content).not.toContain('➕ 2026-12-20');
    expect(file.content).toContain('    - [ ] 整理数据');

    // 3. Switch to Dataview and re-enable writeCreatedDate -> next sync reformats locally
    currentFormat = 'dataview';
    settings.writeCreatedDate = true;
    const s3 = await engine.sync();
    expect(s3.updatedLocal).toBe(1);
    expect(file.content).toContain('[repeat:: every week]');
    expect(file.content).toContain('[due:: 2026-12-29]');
    expect(file.content).toContain('[created:: 2026-12-20]');
    expect(file.content).toContain('^mi-20');
    expect(file.content).toContain('    - [ ] 整理数据');
  });

  it('backfills createdAt via full fetch when writeCreatedDate is re-enabled on legacy snapshots', async () => {
    const file = new InMemoryFileAdapter(
      '- [ ] 遗留任务 📅 2026-12-29 ^mi-30\n',
      1000,
    );
    const createdTs = parseLocalDateTime('2026-12-15')!;
    const dueTs = parseLocalDateTime('2026-12-29')!;
    const fullItem: RemoteTodoItem = {
      id: '30',
      tag: 'e1',
      title: '遗留任务',
      completed: false,
      completedAt: null,
      dueAt: dueTs,
      firstRemindAt: dueTs,
      recurrence: null,
      createdAt: createdTs,
      updatedAt: 1000,
      subtasks: [],
      notes: [],
    };

    const seenSyncTags: Array<string | null | undefined> = [];
    const incrementalProvider: TodoProvider = {
      id: 'inc-mock',
      isAuthenticated: () => true,
      async fetchChanges(syncTag?: string | null) {
        seenSyncTags.push(syncTag);
        if (syncTag) {
          return {
            items: [],
            deletedIds: [],
            nextSyncTag: syncTag,
            isFullSync: false,
          };
        }
        return {
          items: [fullItem],
          deletedIds: [],
          nextSyncTag: 'tag_full',
          isFullSync: true,
        };
      },
      async createTodo() {
        throw new Error('not expected');
      },
      async updateTodo() {
        throw new Error('not expected');
      },
      async deleteTodo() {
        throw new Error('not expected');
      },
    };

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      requestIntervalMs: 0,
      writeCreatedDate: true,
    };
    // Legacy snapshot without createdAt and with existing syncTag
    let state: SyncState = {
      syncTag: 'tag_old',
      lastSyncAt: 1000,
      records: {
        '30': {
          id: '30',
          tag: 'e1',
          title: '遗留任务',
          completed: false,
          dueAt: dueTs,
          recurrence: null,
          subtasksHash: '',
          contentHash: '',
          remoteUpdatedAt: 1000,
          localUpdatedAt: 1000,
        },
      },
    };

    const engine = new ThreeWaySyncEngine(
      file,
      () => incrementalProvider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
    );

    const s1 = await engine.sync();
    expect(seenSyncTags[0]).toBeNull();
    expect(s1.updatedLocal).toBe(1);
    expect(file.content).toContain('➕ 2026-12-15');
    expect(state.records['30']?.createdAt).toBe(createdTs);
  });

  it('keeps defaultTag local-only without pushing it back to remote or duplicating across syncs', async () => {
    const file = new InMemoryFileAdapter('', 1000);
    const provider = new MockTodoProvider();
    provider.items.set('40', {
      id: '40',
      tag: 'e1',
      title: '待办清单',
      completed: false,
      completedAt: null,
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: parseLocalDateTime('2026-12-20')!,
      updatedAt: 1000,
      subtasks: [],
      notes: [],
    });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      requestIntervalMs: 0,
      writeCreatedDate: true,
      defaultTag: '#inbox',
    };
    let state: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };

    const engine = new ThreeWaySyncEngine(
      file,
      () => provider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
    );

    // 1. Pull remote todo -> local gets #inbox
    const s1 = await engine.sync();
    expect(s1.createdLocal).toBe(1);
    expect(file.content).toContain('待办清单 #inbox');
    expect(provider.items.get('40')?.title).toBe('待办清单');

    // 2. Sync again without edits -> must NOT push #inbox back to remote
    const s2 = await engine.sync();
    expect(s2.updatedRemote).toBe(0);
    expect(s2.updatedLocal).toBe(0);
    expect(provider.items.get('40')?.title).toBe('待办清单');
    expect((file.content.match(/#inbox/g) ?? []).length).toBe(1);

    // 3. Remote updates title -> patch preserves single #inbox without duplicating
    provider.items.get('40')!.title = '待办清单更新';
    provider.items.get('40')!.updatedAt = 2000;
    const s3 = await engine.sync();
    expect(s3.updatedLocal).toBe(1);
    expect(s3.updatedRemote).toBe(0);
    expect(file.content).toContain('待办清单更新 #inbox');
    expect((file.content.match(/#inbox/g) ?? []).length).toBe(1);

    // 4. Switch defaultTag to another tag -> reformat replaces old tag without pushing to remote
    settings.defaultTag = '#work';
    const s4 = await engine.sync();
    expect(s4.updatedRemote).toBe(0);
    expect(file.content).toContain('#work');
    expect(file.content).not.toContain('#inbox');
    expect(provider.items.get('40')?.title).toBe('待办清单更新');

    // 5. Clear defaultTag -> reformat removes old tag without pushing to remote
    settings.defaultTag = '';
    const s5 = await engine.sync();
    expect(s5.updatedRemote).toBe(0);
    expect(file.content).not.toContain('#work');
    expect(provider.items.get('40')?.title).toBe('待办清单更新');

    // 6. Re-enable defaultTag -> reformat restores tag without pushing to remote
    settings.defaultTag = '#inbox';
    const s6 = await engine.sync();
    expect(s6.updatedRemote).toBe(0);
    expect(file.content).toContain('#inbox');
    expect(provider.items.get('40')?.title).toBe('待办清单更新');
  });

  it('normalizes target file paths and section headings consistently', () => {
    expect(normalizeTargetFilePath('')).toBe('MiTodo.md');
    expect(normalizeTargetFilePath('   ')).toBe('MiTodo.md');
    expect(normalizeTargetFilePath('/Folder//Sub\\MiTodo.md/')).toBe(
      'Folder/Sub/MiTodo.md',
    );
    expect(normalizeSectionHeading('  ## MiTodo  ')).toBe('## MiTodo');
    expect(normalizeSectionHeading('   ')).toBe('');
  });

  it('prevents cloud deletion on targetFilePath round-trip (A -> B -> A) and previews safely in dryRun', async () => {
    const files = new Map<string, { content: string; mtime: number }>();
    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      targetFilePath: 'Notes/A.md',
      requestIntervalMs: 0,
      writeCreatedDate: false,
    };
    const fileAdapter: TargetFileAdapter = {
      read: async () => {
        const key = normalizeTargetFilePath(settings.targetFilePath);
        const entry = files.get(key);
        if (!entry) {
          return { content: '', mtime: 1000, exists: false };
        }
        return { content: entry.content, mtime: entry.mtime, exists: true };
      },
      write: async (content: string) => {
        const key = normalizeTargetFilePath(settings.targetFilePath);
        const prev = files.get(key);
        files.set(key, { content, mtime: (prev?.mtime ?? 1000) + 10 });
      },
    };

    const provider = new MockTodoProvider();
    provider.items.set('1', {
      id: '1',
      tag: 'e1',
      title: 'Cloud task 1',
      completed: false,
      completedAt: null,
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: 1000,
      updatedAt: 1000,
      subtasks: [],
      notes: [],
    });

    let state: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };
    const engine = new ThreeWaySyncEngine(
      fileAdapter,
      () => provider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
    );

    // 1. Sync to file A
    const s1 = await engine.sync();
    expect(s1.createdLocal).toBe(1);
    expect(state.syncedTargetFilePath).toBe('Notes/A.md');
    expect(state.syncedSectionHeading).toBe('');
    expect(files.get('Notes/A.md')?.content).toContain('Cloud task 1 ^mi-1');

    // 2. Switch targetFilePath directly to empty file B (simulating external/data.json change without manual reset)
    settings.targetFilePath = 'Notes/B.md';

    // Dry-run must preview pulling into B, NOT deleting from cloud
    const dryPlan = await engine.dryRun();
    expect(dryPlan.summary.deletedRemote).toBe(0);
    expect(dryPlan.summary.createdLocal).toBe(1);
    expect(provider.deletedIds).toHaveLength(0);

    // Real sync must pull into B without deleting cloud todo
    const s2 = await engine.sync();
    expect(s2.deletedRemote).toBe(0);
    expect(s2.createdLocal).toBe(1);
    expect(provider.items.has('1')).toBe(true);
    expect(files.get('Notes/B.md')?.content).toContain('Cloud task 1 ^mi-1');
    expect(state.syncedTargetFilePath).toBe('Notes/B.md');

    // 3. Switch back to file A (which already has ^mi-1) -> aligns via Case 5 without duplicating or deleting
    settings.targetFilePath = 'Notes/A.md';
    const s3 = await engine.sync();
    expect(s3.deletedRemote).toBe(0);
    expect(s3.createdRemote).toBe(0);
    expect(s3.createdLocal).toBe(0);
    expect(provider.items.size).toBe(1);
    expect(state.syncedTargetFilePath).toBe('Notes/A.md');
  });

  it('prevents cloud deletion on sectionHeading round-trip ("" -> "## MiTodo" -> "")', async () => {
    const file = new InMemoryFileAdapter('', 1000, true);
    const provider = new MockTodoProvider();
    provider.items.set('10', {
      id: '10',
      tag: 'e10',
      title: 'Section task',
      completed: false,
      completedAt: null,
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: 1000,
      updatedAt: 1000,
      subtasks: [],
      notes: [],
    });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      sectionHeading: '',
      requestIntervalMs: 0,
      writeCreatedDate: false,
    };
    let state: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };
    const engine = new ThreeWaySyncEngine(
      file,
      () => provider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
    );

    // 1. Whole-file sync
    await engine.sync();
    expect(file.content).toContain('Section task ^mi-10');
    expect(state.syncedSectionHeading).toBe('');

    // 2. Switch to a brand new sectionHeading that doesn't exist yet
    settings.sectionHeading = '## MiTodo';
    const s2 = await engine.sync();
    expect(s2.deletedRemote).toBe(0);
    expect(s2.createdLocal).toBe(1);
    expect(provider.items.has('10')).toBe(true);
    expect(file.content).toContain('## MiTodo');
    expect(state.syncedSectionHeading).toBe('## MiTodo');

    // 3. Switch back to whole-file sync (strip duplicate line outside section first to simulate clean whole file)
    file.content = '## MiTodo\n\n- [ ] Section task ^mi-10\n';
    settings.sectionHeading = '';
    const s3 = await engine.sync();
    expect(s3.deletedRemote).toBe(0);
    expect(s3.createdRemote).toBe(0);
    expect(provider.items.has('10')).toBe(true);
    expect(state.syncedSectionHeading).toBe('');
  });

  it('prevents cloud deletion when target file or section heading is deleted externally', async () => {
    const file = new InMemoryFileAdapter('', 1000, true);
    const provider = new MockTodoProvider();
    provider.items.set('20', {
      id: '20',
      tag: 'e20',
      title: 'Protected task',
      completed: false,
      completedAt: null,
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: 1000,
      updatedAt: 1000,
      subtasks: [],
      notes: [],
    });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      sectionHeading: '## Tasks',
      requestIntervalMs: 0,
      writeCreatedDate: false,
    };
    let state: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };
    const engine = new ThreeWaySyncEngine(
      file,
      () => provider,
      () => settings,
      () => state,
      async (next) => {
        state = next;
      },
    );

    // 1. Initial sync creates section and pulls task
    const s1 = await engine.sync();
    expect(s1.createdLocal).toBe(1);
    expect(file.content).toContain('## Tasks');
    expect(file.content).toContain('Protected task ^mi-20');

    // 2. Simulate deleting the section heading while keeping the file
    file.content = '# Unrelated note content\n';
    file.exists = true;
    const s2 = await engine.sync();
    expect(s2.deletedRemote).toBe(0);
    expect(s2.createdLocal).toBe(1);
    expect(provider.items.has('20')).toBe(true);
    expect(file.content).toContain('## Tasks');
    expect(file.content).toContain('Protected task ^mi-20');

    // 3. Simulate deleting the entire target file
    file.content = '';
    file.exists = false;
    const dryPlan = await engine.dryRun();
    expect(dryPlan.summary.deletedRemote).toBe(0);
    expect(dryPlan.summary.createdLocal).toBe(1);

    const s3 = await engine.sync();
    expect(s3.deletedRemote).toBe(0);
    expect(s3.createdLocal).toBe(1);
    expect(provider.items.has('20')).toBe(true);
    expect(file.exists).toBe(true);
    expect(file.content).toContain('Protected task ^mi-20');
  });
});
