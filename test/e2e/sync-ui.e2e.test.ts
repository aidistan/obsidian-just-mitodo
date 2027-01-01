import { describe, expect } from 'vitest';
import {
  ensureProviderAuthenticated,
  extractMiIdByTitle,
  fetchRemoteTodosByPrefix,
  makeE2ePrefix,
  makeSandboxPath,
  PLUGIN_ID,
  PLUGIN_ID_LITERAL,
  waitForVaultTaskAnchored,
  withIsolatedPluginSession,
  writeVaultFile,
} from './helpers/mitodo';
import { test } from './helpers/obsidian';

describe('E2E UI 弹窗与设置页控件联动', () => {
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
      const taskSnippet = `${prefix} 预览任务`;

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
          await writeVaultFile(obsidian, targetPath, `- [ ] ${taskSnippet}\n`);

          const modalState = await obsidian.dev.evalJsonAsync<{
            hasExecBtn: boolean;
            matchedItem: boolean;
          }>(
            `(async () => {
              app.commands.executeCommandById(${JSON.stringify(`${PLUGIN_ID}:dry-run-preview`)});
              const targetText = ${JSON.stringify(taskSnippet)};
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

          const remoteBeforeExec = await fetchRemoteTodosByPrefix(
            obsidian,
            'hyperconnect',
            prefix,
          );
          expect(remoteBeforeExec).toEqual([]);

          const modalClosed = await obsidian.dev.evalJsonAsync<boolean>(
            `(async () => {
              const btn = document.querySelector('.just-mitodo-dryrun-modal button.mod-cta');
              if (!(btn instanceof HTMLButtonElement)) {
                throw new Error('Execute button missing in DryRunModal');
              }
              btn.click();

              const closeDeadline = Date.now() + 5000;
              while (Date.now() < closeDeadline) {
                if (!document.querySelector('.just-mitodo-dryrun-modal')) {
                  return true;
                }
                await new Promise((r) => setTimeout(r, 30));
              }
              return false;
            })()`,
            { timeoutMs: 10_000 },
          );
          expect(modalClosed).toBe(true);

          const synced = await waitForVaultTaskAnchored(
            obsidian,
            targetPath,
            taskSnippet,
          );
          expect(extractMiIdByTitle(synced.content, taskSnippet)).toBeTruthy();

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
                if (container.querySelector('input[type="date"]')) {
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
    '未配置同步文件路径时跳过同步并提示配置，且设置页原生 file 控件与标题区块联动显隐',
    async ({ obsidian }) => {
      await ensureProviderAuthenticated(obsidian, 'hyperconnect', {
        forceLogin: false,
      });

      const { dirPath, filePath: existingPath } = makeSandboxPath(
        'ui-target-path',
        'existing.md',
      );

      await withIsolatedPluginSession(
        obsidian,
        {
          provider: 'hyperconnect',
          targetFilePath: '',
          sandboxDirToClean: dirPath,
        },
        async () => {
          await obsidian.dev.resetDiagnostics();
          await writeVaultFile(obsidian, existingPath, '# Todo\n');

          const result = await obsidian.dev.evalJsonAsync<{
            syncNowNotified: boolean;
            dryRunNotified: boolean;
            dryRunModalOpened: boolean;
            hasNativeFileControl: boolean;
            sectionVisibleWhenEmpty: boolean;
            sectionVisibleWhenSelected: boolean;
            sectionVisibleAfterClear: boolean;
            settingAfterSelect: string;
            syncTagAfterSelect: string | null;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              p.settings.targetFilePath = '';
              p.syncState.syncTag = 'e2e-before-target-change';
              await p.savePluginData();

              const clearNotices = () => {
                for (const el of Array.from(document.querySelectorAll('.notice'))) {
                  el.remove();
                }
              };
              const hasMissingTargetNotice = () =>
                Array.from(document.querySelectorAll('.notice')).some((el) => {
                  const text = el.textContent ?? '';
                  return (
                    text.includes('MiTodo 同步文件路径') ||
                    text.includes('MiTodo sync file path')
                  );
                });

              // 1. 手动同步：未配置路径应跳过并弹提示
              clearNotices();
              await p.runSync(true);
              await new Promise((r) => setTimeout(r, 100));
              const syncNowNotified = hasMissingTargetNotice();

              // 2. 预览后同步：应直接拦截不打开弹窗并弹提示
              clearNotices();
              p.openDryRunModal();
              await new Promise((r) => setTimeout(r, 100));
              const dryRunNotified = hasMissingTargetNotice();
              const dryRunModalOpened = Boolean(
                document.querySelector('.just-mitodo-dryrun-modal'),
              );

              // 3. 设置页：原生 file 控件 & sectionHeading 随路径空/非空联动显隐
              app.setting.open();
              app.setting.openTabById(${PLUGIN_ID_LITERAL});

              const deadline = Date.now() + 10000;
              let container = null;
              let tab = null;
              while (Date.now() < deadline) {
                const candidate = app.setting.activeTab?.containerEl ?? null;
                if (
                  candidate &&
                  candidate.querySelector('.combobox-button.mod-file')
                ) {
                  container = candidate;
                  tab = app.setting.activeTab;
                  break;
                }
                await new Promise((r) => setTimeout(r, 50));
              }
              if (!container || !tab) {
                app.setting.close();
                throw new Error('设置页原生 file 控件渲染超时');
              }

              const hasNativeFileControl = Boolean(
                container.querySelector('.combobox-button.mod-file'),
              );
              const isSectionHeadingVisible = () => {
                const items = Array.from(container.querySelectorAll('.setting-item'));
                const matched = items.find((el) => {
                  const name = el.querySelector('.setting-item-name')?.textContent ?? '';
                  return (
                    name.includes('同步区域标题') ||
                    name.includes('Sync section heading')
                  );
                });
                if (!matched) return false;
                return getComputedStyle(matched).display !== 'none';
              };

              const sectionVisibleWhenEmpty = isSectionHeadingVisible();

              await tab.setControlValue('targetFilePath', ${JSON.stringify(existingPath)});
              await new Promise((r) => setTimeout(r, 100));
              const sectionVisibleWhenSelected = isSectionHeadingVisible();
              const settingAfterSelect = p.settings.targetFilePath;
              const syncTagAfterSelect = p.syncState.syncTag;

              await tab.setControlValue('targetFilePath', '');
              await new Promise((r) => setTimeout(r, 100));
              const sectionVisibleAfterClear = isSectionHeadingVisible();

              app.setting.close();
              return {
                syncNowNotified,
                dryRunNotified,
                dryRunModalOpened,
                hasNativeFileControl,
                sectionVisibleWhenEmpty,
                sectionVisibleWhenSelected,
                sectionVisibleAfterClear,
                settingAfterSelect,
                syncTagAfterSelect,
              };
            })()`,
            { timeoutMs: 25_000 },
          );

          expect(result.syncNowNotified).toBe(true);
          expect(result.dryRunNotified).toBe(true);
          expect(result.dryRunModalOpened).toBe(false);
          expect(result.hasNativeFileControl).toBe(true);
          expect(result.sectionVisibleWhenEmpty).toBe(false);
          expect(result.sectionVisibleWhenSelected).toBe(true);
          expect(result.sectionVisibleAfterClear).toBe(false);
          expect(result.settingAfterSelect).toBe(existingPath);
          expect(result.syncTagAfterSelect).toBeNull();
          expect(await obsidian.dev.runtimeErrors()).toEqual([]);
        },
      );
    },
    60_000,
  );
});
