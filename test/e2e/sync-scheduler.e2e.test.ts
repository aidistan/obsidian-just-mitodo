import { describe, expect } from 'vitest';
import {
  ensureProviderAuthenticated,
  extractMiIdByTitle,
  makeE2ePrefix,
  makeSandboxPath,
  PLUGIN_ID_LITERAL,
  waitForVaultTaskAnchored,
  withIsolatedPluginSession,
  writeAndSync,
} from './helpers/mitodo';
import { test } from './helpers/obsidian';

describe('E2E 编辑防抖与自写入防回环', () => {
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
      const taskSnippet = `${prefix} 防抖自动推送`;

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

          const beforeSyncAt = await obsidian.dev.evalJsonAsync<number>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              const target = ${JSON.stringify(targetPath)};
              const snippet = ${JSON.stringify(taskSnippet)};
              const file = app.vault.getAbstractFileByPath(target);
              if (!file || !('stat' in file)) throw new Error('Target file missing');
              const baseline = await app.vault.read(file);
              const before = p.syncState.lastSyncAt;
              await app.vault.modify(file, baseline.trimEnd() + '\\n- [ ] ' + snippet + '\\n');
              return before;
            })()`,
            { timeoutMs: 15_000 },
          );

          const synced = await waitForVaultTaskAnchored(
            obsidian,
            targetPath,
            taskSnippet,
            { afterLastSyncAt: beforeSyncAt + 1 },
          );

          const settledSyncAt = await obsidian.dev.evalJsonAsync<number>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              await new Promise((r) => setTimeout(r, 1500));
              return p.syncState.lastSyncAt;
            })()`,
            { timeoutMs: 10_000 },
          );

          expect(extractMiIdByTitle(synced.content, taskSnippet)).toBeTruthy();
          expect(settledSyncAt).toBe(synced.lastSyncAt);
          expect(await obsidian.dev.runtimeErrors()).toEqual([]);
        },
      );
    },
    60_000,
  );
});
