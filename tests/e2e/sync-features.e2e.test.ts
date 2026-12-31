import { describe, expect } from 'vitest';
import {
  detectActiveTaskFormat,
  ensureProviderAuthenticated,
  extractMiIdByTitle,
  fetchRemoteTodosByPrefix,
  makeE2ePrefix,
  makeSandboxPath,
  PLUGIN_ID,
  PLUGIN_ID_LITERAL,
  removeLinesContaining,
  replaceLineContaining,
  syncAndRead,
  updateRemoteTodoDirect,
  withIsolatedPluginSession,
  writeAndSync,
  writeVaultFile,
} from './helpers/mitodo';
import { test } from './helpers/obsidian';

describe('E2E 核心特性、UI 弹窗与配置验证', () => {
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

          // Remote update: change title and append a subtask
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

          const mainLine = afterPull
            .split(/\r?\n/)
            .find((line) => line.includes(`^mi-${miId}`));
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
    'UI 交互：Dry-Run 预览弹窗执行同步与设置页控件联动',
    async ({ obsidian }) => {
      await ensureProviderAuthenticated(obsidian, 'hyperconnect', {
        forceLogin: false,
      });

      const prefix = makeE2ePrefix('ui');
      const { dirPath, filePath: targetPath } = makeSandboxPath(
        'ui',
        'dryrun-and-settings.md',
      );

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
          await writeVaultFile(
            obsidian,
            targetPath,
            `- [ ] ${prefix} 预览任务\n`,
          );

          // 1. Open DryRunModal and wait inside Obsidian for preview list to render
          const modalState = await obsidian.dev.evalJsonAsync<{
            hasExecBtn: boolean;
            matchedItem: boolean;
          }>(
            `(async () => {
              app.commands.executeCommandById(${JSON.stringify(`${PLUGIN_ID}:dry-run-preview`)});
              const targetText = ${JSON.stringify(`${prefix} 预览任务`)};
              const deadline = Date.now() + 20000;
              while (Date.now() < deadline) {
                const modal = document.querySelector('.just-mitodo-dryrun-modal');
                if (modal) {
                  const items = Array.from(modal.querySelectorAll('.just-mitodo-dryrun-list li'))
                    .map((el) => el.textContent?.trim() ?? '');
                  const hasExecBtn = Boolean(modal.querySelector('button.mod-cta'));
                  if (hasExecBtn && items.some((text) => text.includes(targetText))) {
                    return { hasExecBtn: true, matchedItem: true };
                  }
                }
                await new Promise((r) => setTimeout(r, 50));
              }
              throw new Error('Dry-Run 预览弹窗未渲染预期变更项');
            })()`,
            { timeoutMs: 25_000 },
          );
          expect(modalState.hasExecBtn).toBe(true);
          expect(modalState.matchedItem).toBe(true);

          // Confirm dry-run did not push to remote yet
          const remoteBeforeExec = await fetchRemoteTodosByPrefix(
            obsidian,
            'hyperconnect',
            prefix,
          );
          expect(remoteBeforeExec).toEqual([]);

          // Click "Execute Sync" button inside DryRunModal and wait for sync & ^mi-ID writeback
          const execResult = await obsidian.dev.evalJsonAsync<{
            modalClosed: boolean;
            content: string;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const btn = document.querySelector('.just-mitodo-dryrun-modal button.mod-cta');
              if (!(btn instanceof HTMLButtonElement)) {
                throw new Error('Execute button missing in DryRunModal');
              }
              btn.click();

              const closeDeadline = Date.now() + 5000;
              let modalClosed = false;
              while (Date.now() < closeDeadline) {
                if (!document.querySelector('.just-mitodo-dryrun-modal')) {
                  modalClosed = true;
                  break;
                }
                await new Promise((r) => setTimeout(r, 30));
              }

              const syncDeadline = Date.now() + 25000;
              const target = ${JSON.stringify(targetPath)};
              const snippet = ${JSON.stringify(`${prefix} 预览任务`)};
              await new Promise((r) => setTimeout(r, 30));
              while (Date.now() < syncDeadline) {
                if (!p.syncEngine.isSyncing()) {
                  const file = app.vault.getAbstractFileByPath(target);
                  const content = file && 'stat' in file ? await app.vault.read(file) : '';
                  if (content.includes(snippet) && /\\^mi-[^\\s]+/.test(content)) {
                    return { modalClosed, content };
                  }
                }
                await new Promise((r) => setTimeout(r, 50));
              }
              throw new Error('点击执行同步后未回写 ^mi-ID');
            })()`,
            { timeoutMs: 30_000 },
          );
          expect(execResult.modalClosed).toBe(true);
          expect(
            extractMiIdByTitle(execResult.content, `${prefix} 预览任务`),
          ).toBeTruthy();

          // 2. Settings tab UI: masked UID, conditional controls & provider switch clearing syncTag
          const uiResult = await obsidian.dev.evalJsonAsync<{
            hasMaskedUid: boolean;
            hasSinceDateInput: boolean;
            providerAfterSwitch: string;
            syncTagAfterSwitch: string | null;
            buttonCountAfterSwitch: number;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              p.syncState.syncTag = 'e2e-before-switch';
              await p.savePluginData();

              app.setting.open();
              app.setting.openTabById(${PLUGIN_ID_LITERAL});

              const deadline = Date.now() + 10000;
              let container = null;
              while (Date.now() < deadline) {
                const candidate = app.setting.activeTab?.containerEl ?? null;
                if (candidate && candidate.querySelectorAll('select.dropdown').length >= 3) {
                  container = candidate;
                  break;
                }
                await new Promise((r) => setTimeout(r, 50));
              }
              if (!container) throw new Error('设置页渲染超时');

              const hasMaskedUid = (container.textContent ?? '').includes('***');

              const selects1 = Array.from(container.querySelectorAll('select.dropdown'));
              const scopeSelect = selects1.find((s) =>
                Array.from(s.options).some((opt) => opt.value === 'since-date'),
              );
              if (!(scopeSelect instanceof HTMLSelectElement)) {
                throw new Error('Scope dropdown missing');
              }
              scopeSelect.value = 'since-date';
              scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
              let hasSinceDateInput = false;
              const scopeDeadline = Date.now() + 3000;
              while (Date.now() < scopeDeadline) {
                if (container.querySelector('input[placeholder="2026-01-01"]')) {
                  hasSinceDateInput = true;
                  break;
                }
                await new Promise((r) => setTimeout(r, 30));
              }

              const selects2 = Array.from(container.querySelectorAll('select.dropdown'));
              const providerSelect = selects2.find((s) =>
                Array.from(s.options).some((opt) => opt.value === 'webcookie'),
              );
              if (!(providerSelect instanceof HTMLSelectElement)) {
                throw new Error('Provider dropdown missing');
              }
              providerSelect.value = 'webcookie';
              providerSelect.dispatchEvent(new Event('change', { bubbles: true }));
              const providerDeadline = Date.now() + 3000;
              while (Date.now() < providerDeadline) {
                if (
                  p.settings.provider === 'webcookie' &&
                  p.syncState.syncTag === null &&
                  container.querySelectorAll('.setting-item-control button').length >= 3
                ) {
                  break;
                }
                await new Promise((r) => setTimeout(r, 30));
              }

              const buttonCountAfterSwitch = container.querySelectorAll(
                '.setting-item-control button',
              ).length;
              const providerAfterSwitch = p.settings.provider;
              const syncTagAfterSwitch = p.syncState.syncTag;

              app.setting.close();
              return {
                hasMaskedUid,
                hasSinceDateInput,
                providerAfterSwitch,
                syncTagAfterSwitch,
                buttonCountAfterSwitch,
              };
            })()`,
            { timeoutMs: 20_000 },
          );

          expect(uiResult.hasMaskedUid).toBe(true);
          expect(uiResult.hasSinceDateInput).toBe(true);
          expect(uiResult.providerAfterSwitch).toBe('webcookie');
          expect(uiResult.syncTagAfterSwitch).toBeNull();
          expect(uiResult.buttonCountAfterSwitch).toBeGreaterThanOrEqual(3);
          expect(await obsidian.dev.runtimeErrors()).toEqual([]);
        },
      );
    },
    60_000,
  );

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

          // Create remote task & mark local task completed & sync in 2 calls
          const remoteCreated = await obsidian.dev.evalJsonAsync<{
            id: string;
            tag: string;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const created = await p.hyperConnectProvider.createTodo({
                title: ${JSON.stringify(`${prefix} 远端拉取任务`)},
                completed: false,
                dueAt: null,
                recurrence: null,
                subtasks: [],
                notes: [],
              });
              return { id: created.id, tag: created.tag };
            })()`,
            { timeoutMs: 30_000 },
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
          const pulledLine = sectionSlice
            .split(/\r?\n/)
            .find((line) => line.includes(`^mi-${remoteCreated.id}`));
          expect(pulledLine).toBeDefined();
          expect(pulledLine).toContain(testDefaultTag);
          if (format === 'dataview') {
            expect(pulledLine).toMatch(/\[created:: \d{4}-\d{2}-\d{2}\]/);
          } else {
            expect(pulledLine).toMatch(/➕ \d{4}-\d{2}-\d{2}/);
          }

          // Remove completed local task; with deleteRemoteCompleted=false, remote must stay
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
    '编辑防抖自动同步与自写入 5 秒防回环抑制',
    async ({ obsidian }) => {
      await ensureProviderAuthenticated(obsidian, 'hyperconnect', {
        forceLogin: false,
      });

      const prefix = makeE2ePrefix('debounce');
      const { dirPath, filePath: targetPath } = makeSandboxPath(
        'debounce',
        'debounce.md',
      );

      await withIsolatedPluginSession(
        obsidian,
        {
          provider: 'hyperconnect',
          targetFilePath: targetPath,
          sandboxDirToClean: dirPath,
          settingsOverrides: {
            debounceSyncEnabled: true,
            debounceDelaySeconds: 1,
          },
          cleanupPrefixes: [prefix],
        },
        async () => {
          await obsidian.dev.resetDiagnostics();
          await writeAndSync(obsidian, targetPath, '');

          // Modify target file and wait inside Obsidian for debounce auto-sync + 2.5s self-write guard
          const debounceResult = await obsidian.dev.evalJsonAsync<{
            content: string;
            afterAutoSyncAt: number;
            settledSyncAt: number;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const target = ${JSON.stringify(targetPath)};
              const snippet = ${JSON.stringify(`${prefix} 防抖自动推送`)};
              const file = app.vault.getAbstractFileByPath(target);
              if (!file || !('stat' in file)) throw new Error('Target file missing');

              const baseline = await app.vault.read(file);
              const beforeSyncAt = p.syncState.lastSyncAt;
              await app.vault.modify(file, baseline.trimEnd() + '\\n- [ ] ' + snippet + '\\n');

              const deadline = Date.now() + 25000;
              let syncedContent = '';
              while (Date.now() < deadline) {
                if (!p.syncEngine.isSyncing() && p.syncState.lastSyncAt > beforeSyncAt) {
                  const content = await app.vault.read(file);
                  if (content.includes(snippet) && /\\^mi-[^\\s]+/.test(content)) {
                    syncedContent = content;
                    break;
                  }
                }
                await new Promise((r) => setTimeout(r, 50));
              }
              if (!syncedContent) throw new Error('编辑防抖自动同步未触发');

              const afterAutoSyncAt = p.syncState.lastSyncAt;
              await new Promise((r) => setTimeout(r, 1500));
              const settledSyncAt = p.syncState.lastSyncAt;
              return { content: syncedContent, afterAutoSyncAt, settledSyncAt };
            })()`,
            { timeoutMs: 30_000 },
          );

          const miId = extractMiIdByTitle(
            debounceResult.content,
            `${prefix} 防抖自动推送`,
          );
          expect(miId).toBeTruthy();
          expect(debounceResult.settledSyncAt).toBe(
            debounceResult.afterAutoSyncAt,
          );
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

          // 1. Seed a local task in file A and sync to cloud
          const taskTitle = `${prefix} 切换目标防误删任务`;
          const afterFirst = await writeAndSync(
            obsidian,
            targetPathA,
            `- [ ] ${taskTitle}\n`,
          );
          const miId = extractMiIdByTitle(afterFirst, taskTitle);
          expect(miId).toBeTruthy();

          // 2. Open settings tab: typing into targetFilePath must NOT save on input, only on blur
          const uiCheck = await obsidian.dev.evalJsonAsync<{
            duringTypingPath: string;
            duringTypingRecordCount: number;
            afterBlurPath: string;
            afterBlurRecordCount: number;
            afterBlurSyncTag: string | null;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const nextPath = ${JSON.stringify(targetPathB)};
              app.setting.open();
              app.setting.openTabById(${PLUGIN_ID_LITERAL});
              await new Promise((r) => setTimeout(r, 150));

              const tab = app.setting.activeTab;
              const pathInput = tab?.containerEl?.querySelector('input[placeholder="MiTodo.md"]');
              if (!(pathInput instanceof HTMLInputElement)) {
                throw new Error('targetFilePath input not found in settings tab');
              }

              // Simulate partial typing without blur
              pathInput.value = nextPath.slice(0, -3);
              pathInput.dispatchEvent(new Event('input', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 50));
              const duringTypingPath = p.settings.targetFilePath;
              const duringTypingRecordCount = Object.keys(p.syncState.records).length;

              // Finish typing and blur to commit
              pathInput.value = nextPath;
              pathInput.dispatchEvent(new Event('input', { bubbles: true }));
              pathInput.dispatchEvent(new Event('blur'));
              await new Promise((r) => setTimeout(r, 150));

              const afterBlurPath = p.settings.targetFilePath;
              const afterBlurRecordCount = Object.keys(p.syncState.records).length;
              const afterBlurSyncTag = p.syncState.syncTag;
              app.setting.close();

              return {
                duringTypingPath,
                duringTypingRecordCount,
                afterBlurPath,
                afterBlurRecordCount,
                afterBlurSyncTag,
              };
            })()`,
            { timeoutMs: 20_000 },
          );

          expect(uiCheck.duringTypingPath).toBe(targetPathA);
          expect(uiCheck.duringTypingRecordCount).toBeGreaterThan(0);
          expect(uiCheck.afterBlurPath).toBe(targetPathB);
          expect(uiCheck.afterBlurRecordCount).toBe(0);
          expect(uiCheck.afterBlurSyncTag).toBeNull();

          // 3. Dry-run and sync to new empty file B: must NOT delete cloud todo, must pull into B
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

          // 4. Switch sectionHeading to a brand-new heading without manual reset -> must not delete cloud todo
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

          // 5. Delete target file B externally while settings & syncState remain -> engine guard must recreate instead of deleting cloud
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

          // 1. Seed one open todo and one completed todo directly on Xiaomi cloud
          const openTitle = `${prefix} 未完成基线任务`;
          const doneTitle = `${prefix} 历史已完成回填任务`;
          const seeded = await obsidian.dev.evalJsonAsync<{
            openId: string;
            doneId: string;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const provider = p.getActiveProvider();
              const open = await provider.createTodo({
                title: ${JSON.stringify(openTitle)},
                completed: false,
                dueAt: null,
                recurrence: null,
                subtasks: [],
                notes: [],
              });
              const done = await provider.createTodo({
                title: ${JSON.stringify(doneTitle)},
                completed: true,
                dueAt: null,
                recurrence: null,
                subtasks: [],
                notes: [],
              });
              return { openId: open.id, doneId: done.id };
            })()`,
            { timeoutMs: 30_000 },
          );

          // 2. Initial sync under incomplete-only: pulls open todo only, establishes non-null syncTag
          const afterInitial = await writeAndSync(obsidian, targetPath, '');
          expect(afterInitial).toContain(openTitle);
          expect(afterInitial).toContain(`^mi-${seeded.openId}`);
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

          // 3. Open settings tab: switch to since-date, verify completedSinceDate commits only on blur
          const uiCheck = await obsidian.dev.evalJsonAsync<{
            duringTypingDate: string;
            duringTypingSyncTag: string | null;
            afterFutureBlurDate: string;
            afterFutureBlurSyncTag: string | null;
            afterEarlierBlurDate: string;
            afterEarlierBlurSyncTag: string | null;
            afterEarlierBlurRecordCount: number;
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

              // Switch to since-date (with empty date -> does not widen yet)
              scopeSelect.value = 'since-date';
              scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 100));

              const dateInput = tab?.containerEl?.querySelector('input[placeholder="2026-01-01"]');
              if (!(dateInput instanceof HTMLInputElement)) {
                throw new Error('completedSinceDate input not found');
              }

              // Partial typing must NOT save or clear syncTag before blur
              dateInput.value = '2020-0';
              dateInput.dispatchEvent(new Event('input', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 50));
              const duringTypingDate = p.settings.completedSinceDate;
              const duringTypingSyncTag = p.syncState.syncTag;

              // Commit a future date first (widens from empty -> clears syncTag)
              dateInput.value = '2099-01-01';
              dateInput.dispatchEvent(new Event('input', { bubbles: true }));
              dateInput.dispatchEvent(new Event('blur'));
              await new Promise((r) => setTimeout(r, 150));
              const afterFutureBlurDate = p.settings.completedSinceDate;
              const afterFutureBlurSyncTag = p.syncState.syncTag;

              // Sync once to restore non-null syncTag under 2099-01-01
              await p.syncEngine.sync();

              // Now move completedSinceDate earlier to 2020-01-01 and blur -> must clear syncTag while keeping records
              dateInput.value = '2020-01-01';
              dateInput.dispatchEvent(new Event('input', { bubbles: true }));
              dateInput.dispatchEvent(new Event('blur'));
              await new Promise((r) => setTimeout(r, 150));
              const afterEarlierBlurDate = p.settings.completedSinceDate;
              const afterEarlierBlurSyncTag = p.syncState.syncTag;
              const afterEarlierBlurRecordCount = Object.keys(p.syncState.records).length;

              app.setting.close();
              return {
                duringTypingDate,
                duringTypingSyncTag,
                afterFutureBlurDate,
                afterFutureBlurSyncTag,
                afterEarlierBlurDate,
                afterEarlierBlurSyncTag,
                afterEarlierBlurRecordCount,
              };
            })()`,
            { timeoutMs: 40_000 },
          );

          expect(uiCheck.duringTypingDate).toBe('');
          expect(uiCheck.duringTypingSyncTag).toBeTruthy();
          expect(uiCheck.afterFutureBlurDate).toBe('2099-01-01');
          expect(uiCheck.afterFutureBlurSyncTag).toBeNull();
          expect(uiCheck.afterEarlierBlurDate).toBe('2020-01-01');
          expect(uiCheck.afterEarlierBlurSyncTag).toBeNull();
          expect(uiCheck.afterEarlierBlurRecordCount).toBeGreaterThanOrEqual(1);

          // 4. Dry-run previews backfill, then sync pulls historical completed task into local note
          const dryPlan = await obsidian.dev.evalJsonAsync<{
            hasDoneBackfill: boolean;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const plan = await p.syncEngine.dryRun();
              return {
                hasDoneBackfill: plan.actions.some(
                  (a) => a.type === 'create-local' && a.id === ${JSON.stringify(seeded.doneId)},
                ),
              };
            })()`,
            { timeoutMs: 30_000 },
          );
          expect(dryPlan.hasDoneBackfill).toBe(true);

          const afterBackfill = await syncAndRead(obsidian, targetPath);
          expect(afterBackfill).toContain(doneTitle);
          expect(afterBackfill).toContain(`^mi-${seeded.doneId}`);

          // 5. Narrow back to incomplete-only -> syncTag stays non-null and local completed task stays intact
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
          expect(afterNarrow.content).toContain(`^mi-${seeded.doneId}`);
          expect(await obsidian.dev.runtimeErrors()).toEqual([]);
        },
      );
    },
    90_000,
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

          // 1. Seed a remote todo with an explicit historical createdAt
          const historicalCreatedAt = Date.UTC(2025, 0, 15, 8, 30, 0);
          const seeded = await obsidian.dev.evalJsonAsync<{
            id: string;
            createdAt: number;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const provider = p.getActiveProvider();
              const created = await provider.createTodo({
                title: ${JSON.stringify(initialTitle)},
                completed: false,
                dueAt: null,
                recurrence: null,
                createdAt: ${historicalCreatedAt},
                subtasks: [],
                notes: [],
              });
              const full = await provider.fetchChanges(null);
              const remoteItem = full.items.find((i) => i.id === created.id);
              return {
                id: created.id,
                createdAt: remoteItem?.createdAt ?? created.createdAt,
              };
            })()`,
            { timeoutMs: 30_000 },
          );
          expect(seeded.id).toBeTruthy();
          expect(seeded.createdAt).toBeGreaterThan(0);

          // 2. Initial full sync pulls the todo into local note and records syncTag + createdAt
          await writeVaultFile(obsidian, targetPath, '');
          const afterPull = await syncAndRead(obsidian, targetPath);
          expect(afterPull).toContain(initialTitle);
          expect(afterPull).toContain(`^mi-${seeded.id}`);

          const beforeEditState = await obsidian.dev.evalJsonAsync<{
            syncTag: string | null;
            snapshotCreatedAt: number | undefined;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              return {
                syncTag: p.syncState.syncTag,
                snapshotCreatedAt: p.syncState.records[${JSON.stringify(seeded.id)}]?.createdAt,
              };
            })()`,
          );
          expect(beforeEditState.syncTag).toBeTruthy();
          expect(beforeEditState.snapshotCreatedAt).toBe(seeded.createdAt);

          // Wait briefly so Date.now() is strictly different from original createTime
          await obsidian.dev.evalJsonAsync<boolean>(
            '(async () => { await new Promise((r) => setTimeout(r, 1500)); return true; })()',
          );

          // 3. Edit the task locally and run incremental sync (remote returns no changes)
          const editedContent = afterPull.replace(initialTitle, editedTitle);
          await writeVaultFile(obsidian, targetPath, editedContent);
          await syncAndRead(obsidian, targetPath);

          // 4. Verify both local snapshot createdAt and remote cloud createTime are preserved
          const verified = await obsidian.dev.evalJsonAsync<{
            snapshotCreatedAt: number | undefined;
            remoteTitle: string | undefined;
            remoteCreatedAt: number | undefined;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const snapshotCreatedAt = p.syncState.records[${JSON.stringify(seeded.id)}]?.createdAt;
              const full = await p.getActiveProvider().fetchChanges(null);
              const remoteItem = full.items.find((i) => i.id === ${JSON.stringify(seeded.id)});
              return {
                snapshotCreatedAt,
                remoteTitle: remoteItem?.title,
                remoteCreatedAt: remoteItem?.createdAt,
              };
            })()`,
            { timeoutMs: 30_000 },
          );

          expect(verified.remoteTitle).toBe(editedTitle);
          expect(verified.snapshotCreatedAt).toBe(seeded.createdAt);
          expect(verified.remoteCreatedAt).toBe(seeded.createdAt);
          expect(await obsidian.dev.runtimeErrors()).toEqual([]);
        },
      );
    },
    90_000,
  );
});
