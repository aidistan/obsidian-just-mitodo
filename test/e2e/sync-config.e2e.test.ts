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

describe('E2E 文件路径与区块配置验证', () => {
  test(
    '文件与格式配置：sectionHeading 区块隔离、defaultTag、writeCreatedDate 与已完成对等删除',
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
          const removedRemote = remoteItems.find(
            (item) => item.id === localId,
          );
          expect(removedRemote).toBeUndefined();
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
});
