import { describe, expect } from 'vitest';
import {
  createRemoteTodoDirect,
  detectActiveTaskFormat,
  ensureProviderAuthenticated,
  extractMiIdByTitle,
  fetchRemoteTodosByPrefix,
  findLineContaining,
  makeE2ePrefix,
  makeSandboxPath,
  PLUGIN_ID_LITERAL,
  syncAndRead,
  updateRemoteTodoDirect,
  withIsolatedPluginSession,
  writeAndSync,
  writeVaultFile,
} from './helpers/mitodo';
import { test } from './helpers/obsidian';

describe('E2E 字段双向映射与元数据保留', () => {
  test(
    '字段双向映射（子待办/备注/截止日期/重复周期）与远端更新时私有元数据无损保留',
    async ({ obsidian }) => {
      await ensureProviderAuthenticated(obsidian, 'hyperconnect', {
        forceLogin: false,
      });

      const prefix = makeE2ePrefix('fields');
      const { dirPath, filePath: targetPath } = makeSandboxPath(
        'fields',
        'fields-mapping.md',
      );
      const format = await detectActiveTaskFormat(obsidian);
      const dueToken =
        format === 'dataview' ? '[due:: 2027-01-15]' : '📅 2027-01-15';
      const repeatToken =
        format === 'dataview' ? '[repeat:: every week]' : '🔁 every week';

      await withIsolatedPluginSession(
        obsidian,
        {
          provider: 'hyperconnect',
          targetFilePath: targetPath,
          sandboxDirToClean: dirPath,
          cleanupPrefixes: [prefix],
        },
        async () => {
          await obsidian.dev.resetDiagnostics();

          const initialMd = [
            `- [ ] ${prefix} 复合字段任务 ⏫ #custom-meta [[测试双链]] ${repeatToken} ${dueToken}`,
            '    - [ ] 子项A',
            '    - [x] 子项B',
            '    - 备注行1',
            '',
          ].join('\n');
          const afterPush = await writeAndSync(obsidian, targetPath, initialMd);
          const miId = extractMiIdByTitle(afterPush, `${prefix} 复合字段任务`);
          expect(miId).toBeTruthy();

          const remoteItems = await fetchRemoteTodosByPrefix(
            obsidian,
            'hyperconnect',
            prefix,
          );
          const pushed = remoteItems.find((item) => item.id === miId);
          expect(pushed).toBeDefined();
          expect(pushed?.dueAt).toBeTruthy();
          expect(pushed?.recurrence).toBe('weekly');
          expect(pushed?.subtasks).toEqual([
            expect.objectContaining({ title: '子项A', completed: false }),
            expect.objectContaining({ title: '子项B', completed: true }),
          ]);
          expect(pushed?.notes).toContain('备注行1');

          await updateRemoteTodoDirect(obsidian, 'hyperconnect', {
            id: pushed!.id,
            tag: pushed!.tag,
            title: `${prefix} 远端更新复合标题`,
            completed: false,
            dueAt: pushed!.dueAt,
            recurrence: pushed!.recurrence,
            subtasks: [
              { title: '子项A', completed: false },
              { title: '子项B', completed: true },
              { title: '子项C', completed: false },
            ],
            notes: ['备注行1'],
            rawEntity: pushed!.rawEntity,
          });
          const afterPull = await syncAndRead(obsidian, targetPath);

          const mainLine = findLineContaining(afterPull, `^mi-${miId}`);
          expect(mainLine).toBeDefined();
          expect(mainLine).toContain(`${prefix} 远端更新复合标题`);
          expect(mainLine).toContain('⏫');
          expect(mainLine).toContain('#custom-meta');
          expect(mainLine).toContain('[[测试双链]]');
          expect(afterPull).toContain('子项C');
          expect(await obsidian.dev.runtimeErrors()).toEqual([]);
        },
      );
    },
    60_000,
  );

  test(
    '增量同步推送本地修改时保留云端 createTime 与快照 createdAt',
    async ({ obsidian }) => {
      await ensureProviderAuthenticated(obsidian, 'hyperconnect', {
        forceLogin: false,
      });

      const prefix = makeE2ePrefix('created-at');
      const { dirPath, filePath: targetPath } = makeSandboxPath(
        'created-at',
        'preserve-created-at.md',
      );
      const initialTitle = `${prefix} 保留创建时间初始任务`;
      const editedTitle = `${prefix} 保留创建时间修改后任务`;

      await withIsolatedPluginSession(
        obsidian,
        {
          provider: 'hyperconnect',
          targetFilePath: targetPath,
          sandboxDirToClean: dirPath,
          cleanupPrefixes: [prefix],
          settingsOverrides: {
            sectionHeading: '',
            defaultTag: '',
            writeCreatedDate: true,
            completedSyncScope: 'incomplete-only',
          },
        },
        async () => {
          await obsidian.dev.resetDiagnostics();

          const historicalCreatedAt = Date.UTC(2025, 0, 15, 8, 30, 0);
          const created = await createRemoteTodoDirect(
            obsidian,
            'hyperconnect',
            {
              title: initialTitle,
              createdAt: historicalCreatedAt,
            },
          );
          const remoteItemsBefore = await fetchRemoteTodosByPrefix(
            obsidian,
            'hyperconnect',
            prefix,
          );
          const seededCreatedAt =
            remoteItemsBefore.find((i) => i.id === created.id)?.createdAt ??
            created.createdAt;
          expect(created.id).toBeTruthy();
          expect(seededCreatedAt).toBeGreaterThan(0);

          await writeVaultFile(obsidian, targetPath, '');
          const afterPull = await syncAndRead(obsidian, targetPath);
          expect(afterPull).toContain(initialTitle);
          expect(afterPull).toContain(`^mi-${created.id}`);

          const beforeEditState = await obsidian.dev.evalJsonAsync<{
            syncTag: string | null;
            snapshotCreatedAt: number | undefined;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              return {
                syncTag: p.syncState.syncTag,
                snapshotCreatedAt: p.syncState.records[${JSON.stringify(created.id)}]?.createdAt,
              };
            })()`,
          );
          expect(beforeEditState.syncTag).toBeTruthy();
          expect(beforeEditState.snapshotCreatedAt).toBe(seededCreatedAt);

          await obsidian.dev.evalJsonAsync<boolean>(
            '(async () => { await new Promise((r) => setTimeout(r, 1500)); return true; })()',
          );

          const editedContent = afterPull.replace(initialTitle, editedTitle);
          await writeVaultFile(obsidian, targetPath, editedContent);
          await syncAndRead(obsidian, targetPath);

          const verified = await obsidian.dev.evalJsonAsync<{
            snapshotCreatedAt: number | undefined;
            remoteTitle: string | undefined;
            remoteCreatedAt: number | undefined;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const snapshotCreatedAt = p.syncState.records[${JSON.stringify(created.id)}]?.createdAt;
              const full = await p.getActiveProvider().fetchChanges(null);
              const remoteItem = full.items.find((i) => i.id === ${JSON.stringify(created.id)});
              return {
                snapshotCreatedAt,
                remoteTitle: remoteItem?.title,
                remoteCreatedAt: remoteItem?.createdAt,
              };
            })()`,
            { timeoutMs: 30_000 },
          );

          expect(verified.remoteTitle).toBe(editedTitle);
          expect(verified.snapshotCreatedAt).toBe(seededCreatedAt);
          expect(verified.remoteCreatedAt).toBe(seededCreatedAt);
          expect(await obsidian.dev.runtimeErrors()).toEqual([]);
        },
      );
    },
    90_000,
  );
});
