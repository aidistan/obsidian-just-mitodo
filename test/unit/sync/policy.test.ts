import { describe, expect, it } from 'vitest';
import { parseDocumentTasks } from '../../../src/markdown/parser';
import { parseLocalDateTime } from '../../../src/markdown/tokens';
import { partitionLocalTasks } from '../../../src/sync/planner';
import {
  buildSnapshot,
  evaluateSyncBaseline,
  isCompletedScopeWidened,
  mergeDueAtPreservingTime,
  normalizeCompletedSinceDate,
  normalizeSectionHeading,
  normalizeTargetFilePath,
  parseCompletedSinceDateMs,
  resolvePreservedCreatedAt,
  shouldPullCompleted,
} from '../../../src/sync/policy';
import { makeRemoteTodo, makeSettings, makeSyncState } from '../helpers/fixtures';

describe('sync/policy', () => {
  it('normalizes target file paths, section headings, and since-date strings', () => {
    expect(normalizeTargetFilePath('  /Tasks//MiTodo.md/  ')).toBe(
      'Tasks/MiTodo.md',
    );
    expect(normalizeTargetFilePath('folder\\sub\\todo.md')).toBe(
      'folder/sub/todo.md',
    );
    expect(normalizeTargetFilePath('   ')).toBe('');
    expect(normalizeTargetFilePath('')).toBe('');
    expect(normalizeSectionHeading('  ## 小米待办  ')).toBe('## 小米待办');
    expect(normalizeCompletedSinceDate(' 2026-04-01 ')).toBe('2026-04-01');
  });

  it('parses YYYY-MM-DD strictly and evaluates completed scope widening accurately', () => {
    expect(parseCompletedSinceDateMs('2026-04-01')).toBe(
      new Date(2026, 3, 1, 0, 0, 0, 0).getTime(),
    );
    expect(parseCompletedSinceDateMs('2026-02-30')).toBeNull();
    expect(parseCompletedSinceDateMs('invalid')).toBeNull();

    expect(
      isCompletedScopeWidened(
        'incomplete-only',
        '',
        'since-date',
        '2026-04-01',
      ),
    ).toBe(true);
    expect(isCompletedScopeWidened('incomplete-only', '', 'all', '')).toBe(true);
    expect(
      isCompletedScopeWidened(
        'since-date',
        '2026-04-10',
        'since-date',
        '2026-04-01',
      ),
    ).toBe(true);
    expect(
      isCompletedScopeWidened(
        'since-date',
        '2026-04-01',
        'since-date',
        '2026-04-10',
      ),
    ).toBe(false);
    expect(
      isCompletedScopeWidened('since-date', '2026-04-01', 'all', ''),
    ).toBe(true);
    expect(isCompletedScopeWidened('all', '', 'incomplete-only', '')).toBe(
      false,
    );
    // Legacy SyncState missing syncedCompletedScope
    expect(
      isCompletedScopeWidened(undefined, undefined, 'incomplete-only', ''),
    ).toBe(false);
    expect(
      isCompletedScopeWidened(undefined, undefined, 'since-date', '2026-04-01'),
    ).toBe(true);
    expect(isCompletedScopeWidened(undefined, undefined, 'all', '')).toBe(true);
  });

  it('filters completed remote todos according to completedSyncScope', () => {
    const doneOld = makeRemoteTodo({
      id: '1',
      completed: true,
      completedAt: parseLocalDateTime('2026-03-10'),
      updatedAt: parseLocalDateTime('2026-03-10')!,
      createdAt: parseLocalDateTime('2026-03-01')!,
    });
    const doneNew = makeRemoteTodo({
      id: '2',
      completed: true,
      completedAt: parseLocalDateTime('2026-04-10'),
      updatedAt: parseLocalDateTime('2026-04-10')!,
      createdAt: parseLocalDateTime('2026-04-01')!,
    });

    expect(
      shouldPullCompleted(
        doneOld,
        makeSettings({ completedSyncScope: 'incomplete-only' }),
      ),
    ).toBe(false);
    expect(
      shouldPullCompleted(
        doneOld,
        makeSettings({ completedSyncScope: 'all' }),
      ),
    ).toBe(true);
    expect(
      shouldPullCompleted(
        doneOld,
        makeSettings({
          completedSyncScope: 'since-date',
          completedSinceDate: '2026-04-01',
        }),
      ),
    ).toBe(false);
    expect(
      shouldPullCompleted(
        doneNew,
        makeSettings({
          completedSyncScope: 'since-date',
          completedSinceDate: '2026-04-01',
        }),
      ),
    ).toBe(true);
  });

  it('preserves remote reminder HH:mm and resolves createdAt precedence cleanly', () => {
    const localDue = parseLocalDateTime('2026-05-03')!;
    const refDue = parseLocalDateTime('2026-05-01', '14:45')!;
    const merged = mergeDueAtPreservingTime(localDue, refDue)!;
    const d = new Date(merged);
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(4);
    expect(d.getDate()).toBe(3);
    expect(d.getHours()).toBe(14);
    expect(d.getMinutes()).toBe(45);
    expect(mergeDueAtPreservingTime(null, refDue)).toBeNull();

    expect(resolvePreservedCreatedAt({ createdDate: '2026-01-01' }, 200, 300)).toBe(
      300,
    );
    expect(resolvePreservedCreatedAt({ createdDate: '2026-01-01' }, 200)).toBe(
      200,
    );
    expect(resolvePreservedCreatedAt({ createdDate: '2026-01-01' })).toBe(
      parseLocalDateTime('2026-01-01'),
    );
  });

  it('evaluates baseline reset and full-fetch backfill triggers accurately', () => {
    const r1 = makeRemoteTodo({ id: '1', title: '任务A' });
    const snapWithoutCreated = {
      ...buildSnapshot(r1, 1000),
      createdAt: undefined,
    };
    const doc = parseDocumentTasks('- [ ] 任务A ^mi-1');
    const { localById } = partitionLocalTasks(doc.tasks);

    // 1. Target path changed -> reset baseline
    const targetChanged = evaluateSyncBaseline({
      prevState: makeSyncState({
        syncTag: 't1',
        records: { '1': buildSnapshot(r1, 1000) },
        syncedTargetFilePath: 'A.md',
        syncedSectionHeading: '',
      }),
      settings: makeSettings({ targetFilePath: 'B.md' }),
      fileExists: true,
      hasSectionHeading: true,
      localById,
    });
    expect(targetChanged.shouldResetBaseline).toBe(true);
    expect(targetChanged.resetReasons).toContain('targetChanged');
    expect(targetChanged.effectiveSyncTag).toBeNull();
    expect(targetChanged.effectivePrevRecords).toEqual({});

    // 2. Legacy snapshot missing createdAt when writeCreatedDate=true -> force full fetch
    const createdBackfill = evaluateSyncBaseline({
      prevState: makeSyncState({
        syncTag: 't1',
        records: { '1': snapWithoutCreated },
        syncedTargetFilePath: 'MiTodo.md',
        syncedSectionHeading: '',
        syncedCompletedScope: 'incomplete-only',
        syncedCompletedSinceDate: '',
      }),
      settings: makeSettings({ writeCreatedDate: true }),
      fileExists: true,
      hasSectionHeading: true,
      localById,
    });
    expect(createdBackfill.shouldResetBaseline).toBe(false);
    expect(createdBackfill.needsCreatedAtBackfill).toBe(true);
    expect(createdBackfill.effectiveSyncTag).toBeNull();

    // 3. Legacy snapshot missing syncedCompletedScope when scope is all -> force full fetch
    const completedBackfill = evaluateSyncBaseline({
      prevState: makeSyncState({
        syncTag: 't1',
        records: { '1': buildSnapshot(r1, 1000) },
        syncedTargetFilePath: 'MiTodo.md',
        syncedSectionHeading: '',
      }),
      settings: makeSettings({
        writeCreatedDate: false,
        completedSyncScope: 'all',
      }),
      fileExists: true,
      hasSectionHeading: true,
      localById,
    });
    expect(completedBackfill.needsCompletedBackfill).toBe(true);
    expect(completedBackfill.effectiveSyncTag).toBeNull();
  });
});
