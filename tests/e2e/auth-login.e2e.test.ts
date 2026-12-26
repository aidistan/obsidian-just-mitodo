import { describe, expect } from 'vitest';
import type { ProviderType } from '../../src/types';
import {
  ensureProviderAuthenticated,
  FORCE_LOGIN_TEST,
  makeSandboxPath,
  PLUGIN_ID,
  PLUGIN_ID_LITERAL,
  SNIPPET_CLOSE_MODALS,
  snippetWaitSyncIdle,
  withIsolatedPluginSession,
} from './helpers/mitodo';
import { test } from './helpers/obsidian';

describe('E2E 双通道登录与凭据安全', () => {
  test(
    '双通道凭据就绪有效（按需扫码），且仅存于 Keychain 不泄露至 data.json',
    { timeout: 180_000, retry: 0 },
    async ({ obsidian }) => {
      await withIsolatedPluginSession(
        obsidian,
        { resetSyncState: false },
        async () => {
          const hc = await ensureProviderAuthenticated(
            obsidian,
            'hyperconnect',
            { forceLogin: FORCE_LOGIN_TEST },
          );
          const web = await ensureProviderAuthenticated(obsidian, 'webcookie', {
            forceLogin: FORCE_LOGIN_TEST,
          });

          expect(typeof hc.performedInteractiveLogin).toBe('boolean');
          expect(typeof web.performedInteractiveLogin).toBe('boolean');

          // Single IPC: check Keychain credentials and inspect raw data.json
          const securityCheck = await obsidian.dev.evalJsonAsync<{
            hasHc: boolean;
            hasWeb: boolean;
            rawData: string;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const dataPath = app.vault.configDir + '/plugins/' + ${PLUGIN_ID_LITERAL} + '/data.json';
              const rawData = (await app.vault.adapter.exists(dataPath))
                ? await app.vault.adapter.read(dataPath)
                : '';
              return {
                hasHc: Boolean(p.credentialStore.getHyperConnectCredentials()),
                hasWeb: Boolean(p.credentialStore.getWebCookieCredentials()),
                rawData,
              };
            })()`,
            { timeoutMs: 20_000 },
          );

          expect(securityCheck.hasHc).toBe(true);
          expect(securityCheck.hasWeb).toBe(true);
          expect(securityCheck.rawData.length).toBeGreaterThan(0);
          for (const forbiddenKey of [
            'serviceToken',
            'ssecurity',
            'passToken',
            'i.mi.com_ph',
            '"cookie"',
          ]) {
            expect(securityCheck.rawData).not.toContain(forbiddenKey);
          }
        },
      );
    },
  );

  test(
    '双通道二维码弹窗真实拉取渲染取消与 WebCookie 粘贴弹窗校验',
    { timeout: 60_000 },
    async ({ obsidian }) => {
      const { dirPath, filePath: sandboxTarget } = makeSandboxPath(
        'auth-modals',
        'cookie-modal-sync.md',
      );

      await withIsolatedPluginSession(
        obsidian,
        {
          targetFilePath: sandboxTarget,
          sandboxDirToClean: dirPath,
        },
        async () => {
          await obsidian.dev.resetDiagnostics();

          try {
            // 1. Both providers QR modal real fetch, render & cancel
            for (const provider of [
              'hyperconnect',
              'webcookie',
            ] as ProviderType[]) {
              const qrResult = await obsidian.dev.evalJsonAsync<{
                imgSrc: string;
                statusText: string;
                closedAfterCancel: boolean;
              }>(
                `(async () => {
                  ${SNIPPET_CLOSE_MODALS}
                  const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
                  p.settings.provider = ${JSON.stringify(provider)};
                  app.commands.executeCommandById(${JSON.stringify(`${PLUGIN_ID}:qr-login`)});

                  const deadline = Date.now() + 20000;
                  let imgSrc = '';
                  let statusText = '';
                  while (Date.now() < deadline) {
                    const modal = document.querySelector('.just-mitodo-qr-modal');
                    const img = modal?.querySelector('.just-mitodo-qr-box img');
                    const status = modal?.querySelector('.just-mitodo-qr-status');
                    if (img instanceof HTMLImageElement && img.src) {
                      imgSrc = img.src;
                      statusText = status?.textContent?.trim() ?? '';
                      break;
                    }
                    await new Promise((r) => setTimeout(r, 50));
                  }
                  if (!imgSrc) throw new Error(${JSON.stringify(`${provider} 二维码渲染超时`)});

                  const buttons = Array.from(
                    document.querySelectorAll('.just-mitodo-qr-modal .just-mitodo-qr-actions button'),
                  );
                  const cancelBtn = buttons[buttons.length - 1];
                  if (cancelBtn instanceof HTMLButtonElement) cancelBtn.click();

                  const closeDeadline = Date.now() + 5000;
                  let closedAfterCancel = false;
                  while (Date.now() < closeDeadline) {
                    if (!document.querySelector('.just-mitodo-qr-modal')) {
                      closedAfterCancel = true;
                      break;
                    }
                    await new Promise((r) => setTimeout(r, 30));
                  }
                  return { imgSrc, statusText, closedAfterCancel };
                })()`,
                { timeoutMs: 25_000 },
              );

              expect(qrResult.imgSrc).toMatch(/^https?:\/\//);
              expect(qrResult.statusText.length).toBeGreaterThan(0);
              expect(qrResult.closedAfterCancel).toBe(true);
            }

            // 2. WebCookie manual paste modal: backup creds, reject invalid cookie & save valid cookie
            const modalResult = await obsidian.dev.evalJsonAsync<{
              errorVisible: boolean;
              modalStillOpenAfterInvalid: boolean;
              savedValid: boolean;
              modalClosedAfterValid: boolean;
            }>(
              `(async () => {
                const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
                const backup = p.credentialStore.getWebCookieCredentials();
                window.__mitodoE2eBackupWebCreds = backup;

                p.settings.provider = 'webcookie';
                p.openWebCookieModal();

                const openDeadline = Date.now() + 3000;
                let modal = null;
                let textarea = null;
                let saveBtn = null;
                while (Date.now() < openDeadline) {
                  modal = document.querySelector('.just-mitodo-cookie-modal');
                  textarea = modal?.querySelector('textarea.just-mitodo-cookie-input') ?? null;
                  saveBtn = modal?.querySelector('button.mod-cta') ?? null;
                  if (textarea instanceof HTMLTextAreaElement && saveBtn instanceof HTMLButtonElement) {
                    break;
                  }
                  await new Promise((r) => setTimeout(r, 30));
                }
                if (!(textarea instanceof HTMLTextAreaElement) || !(saveBtn instanceof HTMLButtonElement)) {
                  throw new Error('WebCookieModal elements missing');
                }

                textarea.value = 'foo=bar; userId=12345';
                saveBtn.click();
                const errEl = modal?.querySelector('.just-mitodo-qr-status.is-error');
                const errorVisible = Boolean(
                  errEl && !errEl.classList.contains('just-mitodo-hidden') && errEl.textContent?.trim(),
                );
                const modalStillOpenAfterInvalid = Boolean(
                  document.querySelector('.just-mitodo-cookie-modal'),
                );

                let savedValid = false;
                let modalClosedAfterValid = false;
                if (backup && backup.cookie) {
                  textarea.value = backup.cookie;
                  saveBtn.click();
                  savedValid = true;
                  const closeDeadline = Date.now() + 5000;
                  while (Date.now() < closeDeadline) {
                    if (!document.querySelector('.just-mitodo-cookie-modal')) {
                      modalClosedAfterValid = true;
                      break;
                    }
                    await new Promise((r) => setTimeout(r, 30));
                  }
                }

                await new Promise((r) => setTimeout(r, 30));
                ${snippetWaitSyncIdle(25_000)}

                return {
                  errorVisible,
                  modalStillOpenAfterInvalid,
                  savedValid,
                  modalClosedAfterValid,
                };
              })()`,
              { timeoutMs: 30_000 },
            );

            expect(modalResult.errorVisible).toBe(true);
            expect(modalResult.modalStillOpenAfterInvalid).toBe(true);
            expect(modalResult.savedValid).toBe(true);
            expect(modalResult.modalClosedAfterValid).toBe(true);
            expect(await obsidian.dev.runtimeErrors()).toEqual([]);
          } finally {
            await obsidian.dev
              .evalJsonAsync(
                `(async () => {
                  const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
                  if (p && window.__mitodoE2eBackupWebCreds) {
                    ${snippetWaitSyncIdle(15_000)}
                    p.credentialStore.saveWebCookieCredentials(window.__mitodoE2eBackupWebCreds);
                    delete window.__mitodoE2eBackupWebCreds;
                  }
                  return true;
                })()`,
              )
              .catch(() => undefined);
          }
        },
      );
    },
  );
});
