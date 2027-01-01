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
  removeLinesContaining,
  replaceLineContaining,
  syncAndRead,
  withIsolatedPluginSession,
  writeAndSync,
} from './helpers/mitodo';
import { test } from './helpers/obsidian';

describe('E2E 文件路径、区块与同步范围配置验证', () => {
  test(
    '文件与同步范围配置：sectionHeading 区块隔离、defaultTag、writeCreatedDate 与已完成保护',
    async ({ obsidian }) => {
      await ensureProviderAuthenticated(obsidian, 'hyperconnect', {
        forceLogin: false,
      });

      const prefix = makeE2ePrefix('scope');
      const testDefaultTag = '#mitodo-e2e';
      const { dirPath, filePath: targetPath } = makeSandboxPath(
        'scope',
        'section-scope.md',
      );
      const format = await detectActiveTaskFormat(obsidian);

      await withIsolatedPluginSession(
        obsidian,
        {
          provider: 'hyperconnect',
          targetFilePath: targetPath,
          sandboxDirToClean: dirPath,
          settingsOverrides: {
            sectionHeading: '## 小米待办',
            defaultTag: testDefaultTag,
            writeCreatedDate: true,
            completedSyncScope: 'incomplete-only',
            deleteRemoteCompleted: false,
          },
          cleanupPrefixes: [prefix],
        },
        async () => {
          await obsidian.dev.resetDiagnostics();

          const seededDoc = [
            '# 顶部标题',
            '',
            '区块外前置正文不可破坏',
            '',
            '## 小米待办',
            '',
            `- [ ] ${prefix} 本地区块任务`,
            '',
            '## 其他区块',
            '',
            '区块外尾部正文不可破坏',
            '',
          ].join('\n');
          const afterFirst = await writeAndSync(
            obsidian,
            targetPath,
            seededDoc,
          );
          expect(afterFirst).toContain('区块外前置正文不可破坏');
          expect(afterFirst).toContain('区块外尾部正文不可破坏');

          const localId = extractMiIdByTitle(
            afterFirst,
            `${prefix} 本地区块任务`,
          );
          expect(localId).toBeTruthy();

          const remoteCreated = await createRemoteTodoDirect(
            obsidian,
            'hyperconnect',
            { title: `${prefix} 远端拉取任务` },
          );

          const completedDoc = replaceLineContaining(
            afterFirst,
            `^mi-${localId}`,
            (line) => line.replace('- [ ] ', '- [x] '),
          );
          const afterPull = await writeAndSync(
            obsidian,
            targetPath,
            completedDoc,
          );
          expect(afterPull).toContain('区块外前置正文不可破坏');
          expect(afterPull).toContain('区块外尾部正文不可破坏');

          const sectionStart = afterPull.indexOf('## 小米待办');
          const nextSectionStart = afterPull.indexOf('## 其他区块');
          const sectionSlice = afterPull.slice(sectionStart, nextSectionStart);
          const pulledLine = findLineContaining(
            sectionSlice,
            `^mi-${remoteCreated.id}`,
          );
          expect(pulledLine).toBeDefined();
          expect(pulledLine).toContain(testDefaultTag);
          if (format === 'dataview') {
            expect(pulledLine).toMatch(/\[created:: \d{4}-\d{2}-\d{2}\]/);
          } else {
            expect(pulledLine).toMatch(/➕ \d{4}-\d{2}-\d{2}/);
          }

          const afterLocalRemove = removeLinesContaining(
            afterPull,
            `^mi-${localId}`,
          );
          await writeAndSync(obsidian, targetPath, afterLocalRemove);

          const remoteItems = await fetchRemoteTodosByPrefix(
            obsidian,
            'hyperconnect',
            prefix,
          );
          const protectedRemote = remoteItems.find(
            (item) => item.id === localId,
          );
          expect(protectedRemote).toBeDefined();
          expect(protectedRemote?.completed).toBe(true);
          expect(await obsidian.dev.runtimeErrors()).toEqual([]);
        },
      );
    },
    60_000,
  );

  test(
    '切换 targetFilePath / sectionHeading 与目标文件缺失时防止误删云端待办',
    async ({ obsidian }) => {
      await ensureProviderAuthenticated(obsidian, 'hyperconnect', {
        forceLogin: false,
      });

      const prefix = makeE2ePrefix('target-guard');
      const { dirPath, filePath: targetPathA } = makeSandboxPath(
        'target-guard',
        'target-a.md',
      );
      const targetPathB = `${dirPath}/target-b.md`;

      await withIsolatedPluginSession(
        obsidian,
        {
          provider: 'hyperconnect',
          targetFilePath: targetPathA,
          sandboxDirToClean: dirPath,
          cleanupPrefixes: [prefix],
        },
        async () => {
          await obsidian.dev.resetDiagnostics();

          const taskTitle = `${prefix} 切换目标防误删任务`;
          const afterFirst = await writeAndSync(
            obsidian,
            targetPathA,
            `- [ ] ${taskTitle}\n`,
          );
          const miId = extractMiIdByTitle(afterFirst, taskTitle);
          expect(miId).toBeTruthy();

          const uiCheck = await obsidian.dev.evalJsonAsync<{
            duringTypingHeading: string;
            duringTypingRecordCount: number;
            afterSwitchPath: string;
            afterSwitchRecordCount: number;
            afterSwitchSyncTag: string | null;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const nextPath = ${JSON.stringify(targetPathB)};
              app.setting.open();
              app.setting.openTabById(${PLUGIN_ID_LITERAL});
              await new Promise((r) => setTimeout(r, 150));

              const tab = app.setting.activeTab;
              if (!tab || typeof tab.setControlValue !== 'function') {
                throw new Error('settings tab setControlValue not available');
              }

              const headingInput = tab.containerEl?.querySelector('input[placeholder*="##"]');
              if (!(headingInput instanceof HTMLInputElement)) {
                throw new Error('sectionHeading input not found in settings tab');
              }

              headingInput.value = '## 临时输入未失焦';
              headingInput.dispatchEvent(new Event('input', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 50));
              const duringTypingHeading = p.settings.sectionHeading;
              const duringTypingRecordCount = Object.keys(p.syncState.records).length;

              headingInput.value = '';
              headingInput.dispatchEvent(new Event('input', { bubbles: true }));

              await tab.setControlValue('targetFilePath', nextPath);
              await new Promise((r) => setTimeout(r, 150));

              const afterSwitchPath = p.settings.targetFilePath;
              const afterSwitchRecordCount = Object.keys(p.syncState.records).length;
              const afterSwitchSyncTag = p.syncState.syncTag;
              app.setting.close();

              return {
                duringTypingHeading,
                duringTypingRecordCount,
                afterSwitchPath,
                afterSwitchRecordCount,
                afterSwitchSyncTag,
              };
            })()`,
            { timeoutMs: 20_000 },
          );

          expect(uiCheck.duringTypingHeading).toBe('');
          expect(uiCheck.duringTypingRecordCount).toBeGreaterThan(0);
          expect(uiCheck.afterSwitchPath).toBe(targetPathB);
          expect(uiCheck.afterSwitchRecordCount).toBe(0);
          expect(uiCheck.afterSwitchSyncTag).toBeNull();

          const dryPlanSummary = await obsidian.dev.evalJsonAsync<{
            deletedRemote: number;
            createdLocal: number;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const plan = await p.syncEngine.dryRun();
              return {
                deletedRemote: plan.summary.deletedRemote,
                createdLocal: plan.summary.createdLocal,
              };
            })()`,
            { timeoutMs: 30_000 },
          );
          expect(dryPlanSummary.deletedRemote).toBe(0);
          expect(dryPlanSummary.createdLocal).toBeGreaterThanOrEqual(1);

          const contentB = await syncAndRead(obsidian, targetPathB);
          expect(contentB).toContain(taskTitle);
          expect(contentB).toContain(`^mi-${miId}`);

          let remoteItems = await fetchRemoteTodosByPrefix(
            obsidian,
            'hyperconnect',
            prefix,
          );
          expect(remoteItems.some((item) => item.id === miId)).toBe(true);

          await obsidian.dev.evalJsonAsync(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              await p.updateSyncTarget(${JSON.stringify(targetPathB)}, '## 迁移区块');
              return true;
            })()`,
            { timeoutMs: 15_000 },
          );
          const contentWithSection = await syncAndRead(obsidian, targetPathB);
          expect(contentWithSection).toContain('## 迁移区块');
          expect(contentWithSection).toContain(`^mi-${miId}`);

          remoteItems = await fetchRemoteTodosByPrefix(
            obsidian,
            'hyperconnect',
            prefix,
          );
          expect(remoteItems.some((item) => item.id === miId)).toBe(true);

          await obsidian.dev.evalJsonAsync(
            `(async () => {
              const file = app.vault.getAbstractFileByPath(${JSON.stringify(targetPathB)});
              if (file) await app.vault.delete(file);
              return true;
            })()`,
            { timeoutMs: 15_000 },
          );
          const rebuiltContent = await syncAndRead(obsidian, targetPathB);
          expect(rebuiltContent).toContain('## 迁移区块');
          expect(rebuiltContent).toContain(taskTitle);
          expect(rebuiltContent).toContain(`^mi-${miId}`);

          remoteItems = await fetchRemoteTodosByPrefix(
            obsidian,
            'hyperconnect',
            prefix,
          );
          expect(remoteItems.some((item) => item.id === miId)).toBe(true);
          expect(await obsidian.dev.runtimeErrors()).toEqual([]);
        },
      );
    },
    90_000,
  );

  test(
    '放宽已完成任务同步范围后自动触发全量回填（含设置页日期提交与收窄保留本地）',
    async ({ obsidian }) => {
      await ensureProviderAuthenticated(obsidian, 'hyperconnect', {
        forceLogin: false,
      });

      const prefix = makeE2ePrefix('completed-backfill');
      const { dirPath, filePath: targetPath } = makeSandboxPath(
        'completed-backfill',
        'completed-backfill.md',
      );

      await withIsolatedPluginSession(
        obsidian,
        {
          provider: 'hyperconnect',
          targetFilePath: targetPath,
          sandboxDirToClean: dirPath,
          settingsOverrides: {
            completedSyncScope: 'incomplete-only',
            completedSinceDate: '',
          },
          cleanupPrefixes: [prefix],
        },
        async () => {
          await obsidian.dev.resetDiagnostics();

          const openTitle = `${prefix} 未完成基线任务`;
          const doneTitle = `${prefix} 历史已完成回填任务`;
          const open = await createRemoteTodoDirect(obsidian, 'hyperconnect', {
            title: openTitle,
            completed: false,
          });
          const done = await createRemoteTodoDirect(obsidian, 'hyperconnect', {
            title: doneTitle,
            completed: true,
          });

          const afterInitial = await writeAndSync(obsidian, targetPath, '');
          expect(afterInitial).toContain(openTitle);
          expect(afterInitial).toContain(`^mi-${open.id}`);
          expect(afterInitial).not.toContain(doneTitle);

          const initialState = await obsidian.dev.evalJsonAsync<{
            syncTag: string | null;
            syncedCompletedScope?: string;
            recordCount: number;
          }>(
            `(() => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              return {
                syncTag: p.syncState.syncTag,
                syncedCompletedScope: p.syncState.syncedCompletedScope,
                recordCount: Object.keys(p.syncState.records).length,
              };
            })()`,
            { timeoutMs: 15_000 },
          );
          expect(initialState.syncTag).toBeTruthy();
          expect(initialState.syncedCompletedScope).toBe('incomplete-only');

          const uiCheck = await obsidian.dev.evalJsonAsync<{
            duringTypingDate: string;
            duringTypingSyncTag: string | null;
            afterFutureChangeDate: string;
            afterFutureChangeSyncTag: string | null;
            afterEarlierChangeDate: string;
            afterEarlierChangeSyncTag: string | null;
            afterEarlierChangeRecordCount: number;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              app.setting.open();
              app.setting.openTabById(${PLUGIN_ID_LITERAL});
              await new Promise((r) => setTimeout(r, 150));

              const tab = app.setting.activeTab;
              const selects = Array.from(tab?.containerEl?.querySelectorAll('select') ?? []);
              const scopeSelect = selects.find((el) =>
                Array.from(el.options).some((o) => o.value === 'since-date'),
              );
              if (!(scopeSelect instanceof HTMLSelectElement)) {
                throw new Error('completedSyncScope dropdown not found');
              }

              scopeSelect.value = 'since-date';
              scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 100));

              const dateInput = tab?.containerEl?.querySelector('input[type="date"]');
              if (!(dateInput instanceof HTMLInputElement)) {
                throw new Error('completedSinceDate input not found');
              }

              dateInput.value = '2099-01-01';
              dateInput.dispatchEvent(new Event('input', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 50));
              const duringTypingDate = p.settings.completedSinceDate;
              const duringTypingSyncTag = p.syncState.syncTag;

              dateInput.dispatchEvent(new Event('change', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 150));
              const afterFutureChangeDate = p.settings.completedSinceDate;
              const afterFutureChangeSyncTag = p.syncState.syncTag;

              await p.syncEngine.sync();

              dateInput.value = '2020-01-01';
              dateInput.dispatchEvent(new Event('input', { bubbles: true }));
              dateInput.dispatchEvent(new Event('change', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 150));
              const afterEarlierChangeDate = p.settings.completedSinceDate;
              const afterEarlierChangeSyncTag = p.syncState.syncTag;
              const afterEarlierChangeRecordCount = Object.keys(p.syncState.records).length;

              app.setting.close();
              return {
                duringTypingDate,
                duringTypingSyncTag,
                afterFutureChangeDate,
                afterFutureChangeSyncTag,
                afterEarlierChangeDate,
                afterEarlierChangeSyncTag,
                afterEarlierChangeRecordCount,
              };
            })()`,
            { timeoutMs: 40_000 },
          );

          expect(uiCheck.duringTypingDate).toBe('');
          expect(uiCheck.duringTypingSyncTag).toBeTruthy();
          expect(uiCheck.afterFutureChangeDate).toBe('2099-01-01');
          expect(uiCheck.afterFutureChangeSyncTag).toBeNull();
          expect(uiCheck.afterEarlierChangeDate).toBe('2020-01-01');
          expect(uiCheck.afterEarlierChangeSyncTag).toBeNull();
          expect(uiCheck.afterEarlierChangeRecordCount).toBeGreaterThanOrEqual(1);

          const dryPlan = await obsidian.dev.evalJsonAsync<{
            hasDoneBackfill: boolean;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const plan = await p.syncEngine.dryRun();
              return {
                hasDoneBackfill: plan.actions.some(
                  (a) => a.type === 'create-local' && a.id === ${JSON.stringify(done.id)},
                ),
              };
            })()`,
            { timeoutMs: 30_000 },
          );
          expect(dryPlan.hasDoneBackfill).toBe(true);

          const afterBackfill = await syncAndRead(obsidian, targetPath);
          expect(afterBackfill).toContain(doneTitle);
          expect(afterBackfill).toContain(`^mi-${done.id}`);

          const afterNarrow = await obsidian.dev.evalJsonAsync<{
            syncTagAfterNarrow: string | null;
            content: string;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              await p.updateCompletedSyncScope('incomplete-only', '2020-01-01');
              const syncTagAfterNarrow = p.syncState.syncTag;
              await p.syncEngine.sync();
              const file = app.vault.getAbstractFileByPath(${JSON.stringify(targetPath)});
              const content = file && 'stat' in file ? await app.vault.read(file) : '';
              return { syncTagAfterNarrow, content };
            })()`,
            { timeoutMs: 30_000 },
          );
          expect(afterNarrow.syncTagAfterNarrow).toBeTruthy();
          expect(afterNarrow.content).toContain(doneTitle);
          expect(afterNarrow.content).toContain(`^mi-${done.id}`);
          expect(await obsidian.dev.runtimeErrors()).toEqual([]);
        },
      );
    },
    90_000,
  );
});
