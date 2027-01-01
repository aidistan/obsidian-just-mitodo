import { describe, expect, it } from 'vitest';
import { parseDocumentTasks } from '../../../src/markdown/parser';
import { parseLocalDateTime } from '../../../src/markdown/tokens';
import {
  partitionLocalTasks,
  planThreeWaySync,
} from '../../../src/sync/planner';
import { makeRemoteTodo, makeSettings, makeSnapshot } from '../helpers/fixtures';

describe('sync/planner', () => {
  it('plans create-remote, create-local, update-remote, update-local, and duplicate anchor splits', () => {
    const baseItem = makeRemoteTodo({ id: '1', title: '原始任务' });
    const remoteUpdated = makeRemoteTodo({
      id: '2',
      title: '远端已更新',
      updatedAt: 2000,
    });
    const base2 = makeRemoteTodo({ id: '2', title: '远端旧标题', updatedAt: 1000 });
    const remoteNew = makeRemoteTodo({ id: '3', title: '云端新增' });

    const md = [
      '- [ ] 本地已修改 ^mi-1',
      '- [ ] 重复锚点副本 ^mi-1',
      '- [ ] 远端旧标题 ^mi-2',
      '- [ ] 本地全新任务',
    ].join('\n');

    const doc = parseDocumentTasks(md);
    const { localById, localNewTasks } = partitionLocalTasks(doc.tasks);

    const plan = planThreeWaySync({
      doc,
      localById,
      localNewTasks,
      remoteItems: [baseItem, remoteUpdated, remoteNew],
      remoteDeletedIds: [],
      isFullSync: true,
      baseRecords: {
        '1': makeSnapshot(baseItem, 1000),
        '2': makeSnapshot(base2, 1000),
      },
      settings: makeSettings({ writeCreatedDate: false }),
      formatOpts: {
        taskFormat: 'emoji',
        writeCreatedDate: false,
        defaultTag: '',
      },
      localMtime: 1500,
    });

    expect(plan.summary.createdRemote).toBe(2); // local new + duplicate anchor split
    expect(plan.summary.updatedRemote).toBe(1); // id 1
    expect(plan.summary.updatedLocal).toBe(1); // id 2
    expect(plan.summary.createdLocal).toBe(1); // id 3

    const dupOp = plan.operations.find(
      (op) => op.kind === 'create-remote' && op.duplicatedFromId === '1',
    );
    expect(dupOp).toBeDefined();
  });

  it('resolves concurrent edits by Last-Write-Wins and preserves modifications on modify-vs-delete conflicts', () => {
    const base1 = makeRemoteTodo({ id: '1', title: '原始1', updatedAt: 1000 });
    const remoteNewer = makeRemoteTodo({
      id: '1',
      title: '远端更新1',
      updatedAt: 5000,
    });
    const base2 = makeRemoteTodo({ id: '2', title: '原始2', updatedAt: 1000 });
    const remoteOlder = makeRemoteTodo({
      id: '2',
      title: '远端较旧2',
      updatedAt: 1200,
    });
    const base3 = makeRemoteTodo({ id: '3', title: '原始3', updatedAt: 1000 });
    const base4 = makeRemoteTodo({ id: '4', title: '原始4', updatedAt: 1000 });
    const remoteModified4 = makeRemoteTodo({
      id: '4',
      title: '远端修改4',
      updatedAt: 4000,
    });

    const md = [
      '- [ ] 本地更新1 ^mi-1',
      '- [ ] 本地较新2 ^mi-2',
      '- [ ] 本地修改3 ^mi-3',
    ].join('\n');

    const doc = parseDocumentTasks(md);
    const { localById, localNewTasks } = partitionLocalTasks(doc.tasks);

    const plan = planThreeWaySync({
      doc,
      localById,
      localNewTasks,
      remoteItems: [remoteNewer, remoteOlder, remoteModified4],
      remoteDeletedIds: ['3'],
      isFullSync: false,
      baseRecords: {
        '1': makeSnapshot(base1, 1000),
        '2': makeSnapshot(base2, 1000),
        '3': makeSnapshot(base3, 1000),
        '4': makeSnapshot(base4, 1000),
      },
      settings: makeSettings({ writeCreatedDate: false }),
      formatOpts: {
        taskFormat: 'emoji',
        writeCreatedDate: false,
        defaultTag: '',
      },
      localMtime: 3000,
    });

    expect(plan.summary.conflictsResolved).toBe(4);
    expect(
      plan.operations.some(
        (op) => op.kind === 'update-local' && op.id === '1' && op.isConflict,
      ),
    ).toBe(true);
    expect(
      plan.operations.some(
        (op) => op.kind === 'update-remote' && op.id === '2' && op.isConflict,
      ),
    ).toBe(true);
    expect(
      plan.operations.some(
        (op) => op.kind === 'create-remote' && op.conflictFromId === '3',
      ),
    ).toBe(true);
    expect(
      plan.operations.some(
        (op) => op.kind === 'create-local' && op.id === '4' && op.isConflict,
      ),
    ).toBe(true);
  });

  it('protects remote completed tasks when deleteRemoteCompleted=false and reformats unchanged tasks on config change', () => {
    const doneBase = makeRemoteTodo({
      id: '10',
      title: '已完成归档',
      completed: true,
    });
    const activeBase = makeRemoteTodo({
      id: '11',
      title: '存量待办',
      dueAt: parseLocalDateTime('2026-05-01'),
      createdAt: parseLocalDateTime('2026-04-01')!,
    });

    const md = '- [ ] 存量待办 #old 📅 2026-05-01 ➕ 2026-04-01 ^mi-11';
    const doc = parseDocumentTasks(md, '', '#new', '#old');
    const { localById, localNewTasks } = partitionLocalTasks(doc.tasks);

    const plan = planThreeWaySync({
      doc,
      localById,
      localNewTasks,
      remoteItems: [],
      remoteDeletedIds: [],
      isFullSync: false,
      baseRecords: {
        '10': makeSnapshot(doneBase, 1000),
        '11': makeSnapshot(activeBase, 1000),
      },
      settings: makeSettings({
        deleteRemoteCompleted: false,
        writeCreatedDate: false,
        defaultTag: '#new',
      }),
      formatOpts: {
        taskFormat: 'dataview',
        writeCreatedDate: false,
        defaultTag: '#new',
        previousDefaultTag: '#old',
      },
      localMtime: 2000,
    });

    expect(plan.summary.deletedRemote).toBe(0);
    expect(
      plan.operations.some(
        (op) =>
          op.kind === 'drop-snapshot' &&
          op.id === '10' &&
          op.reason === 'completed-protected',
      ),
    ).toBe(true);
    const reformatOp = plan.operations.find(
      (op) => op.kind === 'update-local' && op.id === '11' && op.isReformat,
    );
    expect(reformatOp).toBeDefined();
    if (reformatOp && reformatOp.kind === 'update-local') {
      expect(reformatOp.lines[0]).toBe(
        '- [ ] 存量待办 #new [due:: 2026-05-01] ^mi-11',
      );
    }
  });

  it('forwards base.remoteMeta into rawEntity during incremental local updates', () => {
    const remote = makeRemoteTodo({
      id: '20',
      tag: 'etag-20',
      title: '原标题',
      rawEntity: {
        folderId: '888',
        colorLabel: 2,
        customSortId: 4096,
      },
    });
    const baseSnapshot = makeSnapshot(remote, 1000);
    expect(baseSnapshot.remoteMeta).toEqual({
      folderId: '888',
      colorLabel: 2,
      customSortId: 4096,
    });

    const doc = parseDocumentTasks('- [ ] 修改后的标题 ^mi-20');
    const { localById, localNewTasks } = partitionLocalTasks(doc.tasks);
    const plan = planThreeWaySync({
      doc,
      localById,
      localNewTasks,
      remoteItems: [],
      remoteDeletedIds: [],
      isFullSync: false,
      baseRecords: { '20': baseSnapshot },
      settings: makeSettings(),
      formatOpts: {
        taskFormat: 'emoji',
        writeCreatedDate: false,
        defaultTag: '',
        previousDefaultTag: '',
      },
      localMtime: 2000,
    });

    const updateOp = plan.operations.find(
      (op) => op.kind === 'update-remote' && op.id === '20',
    );
    expect(updateOp).toBeDefined();
    if (updateOp && updateOp.kind === 'update-remote') {
      expect(updateOp.payload.rawEntity).toEqual({
        folderId: '888',
        colorLabel: 2,
        customSortId: 4096,
      });
    }
  });

  it('recreates orphan anchored tasks on full sync and ignores them on incremental sync', () => {
    const doc = parseDocumentTasks('- [ ] 孤儿任务 ^mi-999');
    const { localById, localNewTasks } = partitionLocalTasks(doc.tasks);

    const fullPlan = planThreeWaySync({
      doc,
      localById,
      localNewTasks,
      remoteItems: [],
      remoteDeletedIds: [],
      isFullSync: true,
      baseRecords: {},
      settings: makeSettings(),
      formatOpts: {
        taskFormat: 'emoji',
        writeCreatedDate: false,
        defaultTag: '',
        previousDefaultTag: '',
      },
      localMtime: 2000,
    });

    expect(fullPlan.summary.createdRemote).toBe(1);
    expect(fullPlan.actions[0]?.type).toBe('create-remote');
    expect(fullPlan.actions[0]?.detail).toContain('^mi-999');
    expect(
      fullPlan.operations.some((op) => op.kind === 'create-remote'),
    ).toBe(true);

    const incPlan = planThreeWaySync({
      doc,
      localById,
      localNewTasks,
      remoteItems: [],
      remoteDeletedIds: [],
      isFullSync: false,
      baseRecords: {},
      settings: makeSettings(),
      formatOpts: {
        taskFormat: 'emoji',
        writeCreatedDate: false,
        defaultTag: '',
        previousDefaultTag: '',
      },
      localMtime: 2000,
    });

    expect(incPlan.summary.createdRemote).toBe(0);
    expect(incPlan.operations).toHaveLength(0);
  });
});
