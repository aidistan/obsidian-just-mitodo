import { describe, expect, it } from 'vitest';
import { parseLocalDateTime } from '../../../src/markdown/tokens';
import { ThreeWaySyncEngine } from '../../../src/sync/engine';
import type { PluginSettings, SyncState, TaskFormat } from '../../../src/types';
import {
  makeRemoteTodo,
  makeSettings,
  makeSyncState,
} from '../helpers/fixtures';
import { InMemoryFileAdapter } from '../helpers/in-memory-file';
import { MockTodoProvider } from '../helpers/mock-provider';

function createHarness(options?: {
  initialContent?: string;
  initialMtime?: number;
  exists?: boolean;
  settings?: Partial<PluginSettings>;
  syncState?: Partial<SyncState>;
  initialFormat?: TaskFormat;
}) {
  const file = new InMemoryFileAdapter(
    options?.initialContent ?? '',
    options?.initialMtime ?? 1_700_000_000_000,
    options?.exists ?? true,
  );
  const provider = new MockTodoProvider();
  const settings = makeSettings(options?.settings);
  let state = makeSyncState(options?.syncState);
  let taskFormat: TaskFormat = options?.initialFormat ?? 'emoji';

  const engine = new ThreeWaySyncEngine(
    file,
    () => provider,
    () => settings,
    () => state,
    (next) => {
      state = next;
      return Promise.resolve();
    },
    () => {},
    () => Promise.resolve(taskFormat),
  );

  return {
    file,
    provider,
    settings,
    engine,
    getState: () => state,
    setState: (next: SyncState) => {
      state = next;
    },
    setTaskFormat: (next: TaskFormat) => {
      taskFormat = next;
    },
  };
}

describe('sync/engine', () => {
  it('handles bidirectional create, update, delete, dryRun, and self-write suppression', async () => {
    const h = createHarness({
      initialContent: '- [ ] 本地新建任务\n',
      settings: { writeCreatedDate: false },
    });
    h.provider.remote.set(
      '1',
      makeRemoteTodo({ id: '1', title: '小米云端任务', updatedAt: 1_700_000_001_000 }),
    );

    // dryRun must not mutate file, remote, or state
    const plan = await h.engine.dryRun();
    expect(plan.summary.createdRemote).toBe(1);
    expect(plan.summary.createdLocal).toBe(1);
    expect(h.file.writeCount).toBe(0);
    expect(h.provider.remote.size).toBe(1);
    expect(h.getState().syncTag).toBeNull();

    // Real sync
    const s1 = await h.engine.sync();
    expect(s1.createdRemote).toBe(1);
    expect(s1.createdLocal).toBe(1);
    expect(h.file.content).toContain('- [ ] 本地新建任务 ^mi-100');
    expect(h.file.content).toContain('- [ ] 小米云端任务 ^mi-1');
    expect(h.engine.isSelfWrite(h.file.content)).toBe(true);
    expect(h.engine.isSelfWrite('different content')).toBe(false);

    // Local edit + remote delete
    h.file.content = h.file.content.replace('本地新建任务', '本地已改名');
    h.provider.remote.delete('1');
    h.provider.deletedIds.push('1');

    const s2 = await h.engine.sync();
    expect(s2.updatedRemote).toBe(1);
    expect(s2.deletedLocal).toBe(1);
    expect(h.provider.remote.get('100')?.title).toBe('本地已改名');
    expect(h.file.content).not.toContain('小米云端任务');
  });

  it('prevents cloud deletion on targetFilePath and sectionHeading round-trips and missing target', async () => {
    const h = createHarness({
      settings: {
        targetFilePath: 'A.md',
        sectionHeading: '',
        writeCreatedDate: false,
      },
    });
    h.provider.remote.set('1', makeRemoteTodo({ id: '1', title: '受保护任务' }));

    await h.engine.sync();
    expect(h.file.content).toContain('受保护任务 ^mi-1');

    // Switch targetFilePath A -> B (empty file) -> must NOT delete remote
    h.settings.targetFilePath = 'B.md';
    h.file.content = '';
    const dryPlan = await h.engine.dryRun();
    expect(dryPlan.summary.deletedRemote).toBe(0);
    expect(dryPlan.summary.createdLocal).toBe(1);

    await h.engine.sync();
    expect(h.provider.deleteCalls).toHaveLength(0);
    expect(h.provider.remote.has('1')).toBe(true);
    expect(h.file.content).toContain('受保护任务 ^mi-1');

    // Switch back B -> A -> still no remote deletion
    h.settings.targetFilePath = 'A.md';
    h.file.content = '';
    await h.engine.sync();
    expect(h.provider.deleteCalls).toHaveLength(0);

    // Switch sectionHeading "" -> "## MiTodo" -> ""
    h.settings.sectionHeading = '## MiTodo';
    h.file.content = '# 顶部\n';
    await h.engine.sync();
    expect(h.provider.deleteCalls).toHaveLength(0);
    expect(h.file.content).toContain('## MiTodo');
    expect(h.file.content).toContain('受保护任务 ^mi-1');

    // Target file deleted externally -> must re-pull instead of deleting cloud
    h.file.exists = false;
    h.file.content = '';
    await h.engine.sync();
    expect(h.provider.deleteCalls).toHaveLength(0);
    expect(h.file.content).toContain('受保护任务 ^mi-1');
  });

  it('reformats existing tasks across full round-trips of writeCreatedDate, defaultTag, and Tasks format', async () => {
    const createdTs = parseLocalDateTime('2026-04-01')!;
    const dueTs = parseLocalDateTime('2026-05-01', '09:30')!;
    const h = createHarness({
      settings: {
        writeCreatedDate: true,
        defaultTag: '#inbox',
      },
      initialFormat: 'emoji',
    });
    h.provider.remote.set(
      '1',
      makeRemoteTodo({
        id: '1',
        title: '往返测试任务',
        dueAt: dueTs,
        createdAt: createdTs,
      }),
    );

    // 1. Initial pull (Emoji + writeCreatedDate=true + #inbox)
    await h.engine.sync();
    expect(h.file.content).toContain(
      '- [ ] 往返测试任务 #inbox ➕ 2026-04-01 📅 2026-05-01 ^mi-1',
    );

    // 2. Toggle off writeCreatedDate, change defaultTag to #work, switch to Dataview (incremental empty)
    h.settings.writeCreatedDate = false;
    h.settings.defaultTag = '#work';
    h.setTaskFormat('dataview');
    h.provider.incrementalItemsOverride = [];
    await h.engine.sync();
    expect(h.file.content).toContain(
      '- [ ] 往返测试任务 #work [due:: 2026-05-01] ^mi-1',
    );
    expect(h.file.content).not.toContain('#inbox');
    expect(h.file.content).not.toContain('created::');

    // 3. Toggle back on writeCreatedDate, clear defaultTag, switch back to Emoji
    h.settings.writeCreatedDate = true;
    h.settings.defaultTag = '';
    h.setTaskFormat('emoji');
    h.provider.incrementalItemsOverride = [];
    await h.engine.sync();
    expect(h.file.content).toContain('往返测试任务');
    expect(h.file.content).toContain('➕ 2026-04-01');
    expect(h.file.content).toContain('📅 2026-05-01');
    expect(h.file.content).toContain('^mi-1');
    expect(h.file.content).not.toContain('#work');
  });

  it('auto-backfills createdAt and completed tasks on legacy snapshots and retries after partial error', async () => {
    const createdTs = parseLocalDateTime('2026-03-15')!;
    const h = createHarness({
      initialContent: '- [ ] 旧快照任务 ^mi-1\n',
      settings: {
        writeCreatedDate: true,
        completedSyncScope: 'all',
      },
      syncState: {
        syncTag: 'legacy-tag',
        syncedTargetFilePath: 'MiTodo.md',
        syncedSectionHeading: '',
        // Intentionally omit syncedCompletedScope & records['1'].createdAt to simulate legacy upgrade
        records: {
          '1': {
            id: '1',
            tag: 'etag-1',
            title: '旧快照任务',
            completed: false,
            dueAt: null,
            recurrence: null,
            subtasksHash: '811c9dc5',
            contentHash: 'outdated-or-matching',
            remoteUpdatedAt: 1000,
            localUpdatedAt: 1000,
          },
        },
      },
    });
    h.provider.remote.set(
      '1',
      makeRemoteTodo({ id: '1', title: '旧快照任务', createdAt: createdTs }),
    );
    h.provider.remote.set(
      '2',
      makeRemoteTodo({
        id: '2',
        title: '历史已完成任务',
        completed: true,
        completedAt: parseLocalDateTime('2026-03-20'),
      }),
    );

    // Even if incremental override were empty, legacy upgrade must force full fetch (syncTag=null)
    h.provider.incrementalItemsOverride = [];
    await h.engine.sync();

    expect(h.provider.fetchCalls[0]).toBeNull();
    expect(h.file.content).toContain('➕ 2026-03-15');
    expect(h.file.content).toContain('- [x] 历史已完成任务');
    expect(h.getState().syncedCompletedScope).toBe('all');

    // Partial error on remote create must preserve previous syncTag so next sync retries cleanly
    h.file.content += '- [ ] 首次会失败的任务\n';
    h.provider.failNextCreateTitle = '首次会失败的任务';
    const prevTag = h.getState().syncTag;
    const errSummary = await h.engine.sync();
    expect(errSummary.errors.length).toBe(1);
    expect(h.getState().syncTag).toBe(prevTag);

    const retrySummary = await h.engine.sync();
    expect(retrySummary.errors).toHaveLength(0);
    expect(retrySummary.createdRemote).toBe(1);
  });

  it('splits duplicate ^mi-<id> anchors into new remote todos without overwriting the first', async () => {
    const h = createHarness({
      settings: { writeCreatedDate: false },
    });
    h.provider.remote.set('1', makeRemoteTodo({ id: '1', title: '原始任务' }));
    await h.engine.sync();

    // User copies line and edits second copy while keeping ^mi-1
    h.file.content = [
      '- [ ] 原始任务 ^mi-1',
      '- [ ] 复制出的新任务 ^mi-1',
      '',
    ].join('\n');

    const summary = await h.engine.sync();
    expect(summary.createdRemote).toBe(1);
    expect(h.provider.remote.get('1')?.title).toBe('原始任务');
    expect(h.provider.remote.get('100')?.title).toBe('复制出的新任务');
    expect(h.file.content).toContain('- [ ] 原始任务 ^mi-1');
    expect(h.file.content).toContain('- [ ] 复制出的新任务 ^mi-100');
  });
});
