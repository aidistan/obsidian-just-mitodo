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
});
