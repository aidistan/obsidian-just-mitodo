import { describe, expect } from 'vitest';
import type { ProviderType } from '../../src/types';
import {
  ensureProviderAuthenticated,
  extractMiIdByTitle,
  fetchRemoteTodosByPrefix,
  makeE2ePrefix,
  makeSandboxPath,
  PLUGIN_ID_LITERAL,
  removeLinesContaining,
  replaceLineContaining,
  syncAndRead,
  updateRemoteTodoDirect,
  withIsolatedPluginSession,
  writeAndSync,
} from './helpers/mitodo';
import { test } from './helpers/obsidian';

describe('E2E 双通道核心双向同步与跨通道互通', () => {
  for (const provider of ['hyperconnect', 'webcookie'] as ProviderType[]) {
    test(
      `${provider} 通道完整双向 CRUD 闭环（新建 → 本地改 → 远端改 → 本地删）`,
      async ({ obsidian }) => {
        await ensureProviderAuthenticated(obsidian, provider, {
          forceLogin: false,
        });

        const prefix = makeE2ePrefix(provider);
        const { dirPath, filePath: targetPath } = makeSandboxPath(
          provider,
          `${provider}-crud.md`,
        );

        await withIsolatedPluginSession(
          obsidian,
          {
            provider,
            targetFilePath: targetPath,
            sandboxDirToClean: dirPath,
            settingsOverrides: {
              completedSyncScope: 'incomplete-only',
              deleteRemoteCompleted: true,
            },
            cleanupPrefixes: [prefix],
            cleanupProviders: [provider],
          },
          async (session) => {
            await obsidian.dev.resetDiagnostics();

            // 1. Local create -> sync -> verify ^mi-ID and remote creation
            const afterCreateContent = await writeAndSync(
              obsidian,
              targetPath,
              `- [ ] ${prefix} 初始标题\n`,
            );
            const miId = extractMiIdByTitle(
              afterCreateContent,
              `${prefix} 初始标题`,
            );
            expect(miId).toBeTruthy();

            const remoteAfterCreate = await fetchRemoteTodosByPrefix(
              obsidian,
              provider,
              prefix,
            );
            const createdRemote = remoteAfterCreate.find((t) => t.id === miId);
            expect(createdRemote).toBeDefined();
            expect(createdRemote?.completed).toBe(false);

            // 2. Local edit (title + completed) -> sync -> verify remote updated
            const editedContent = replaceLineContaining(
              afterCreateContent,
              `^mi-${miId}`,
              `- [x] ${prefix} 本地已修改 ^mi-${miId}`,
            );
            await writeAndSync(obsidian, targetPath, editedContent);

            const remoteAfterLocalEdit = await fetchRemoteTodosByPrefix(
              obsidian,
              provider,
              prefix,
            );
            const editedRemote = remoteAfterLocalEdit.find(
              (t) => t.id === miId,
            );
            expect(editedRemote).toBeDefined();
            expect(editedRemote?.title).toContain('本地已修改');
            expect(editedRemote?.completed).toBe(true);

            // 3. Remote edit (title + reopen) -> sync -> verify local updated
            await updateRemoteTodoDirect(obsidian, provider, {
              id: editedRemote!.id,
              tag: editedRemote!.tag,
              title: `${prefix} 远端已修改`,
              completed: false,
              rawEntity: editedRemote!.rawEntity,
            });
            const afterRemoteEditContent = await syncAndRead(
              obsidian,
              targetPath,
            );
            const updatedLine = afterRemoteEditContent
              .split(/\r?\n/)
              .find((line) => line.includes(`^mi-${miId}`));
            expect(updatedLine).toBeDefined();
            expect(updatedLine).toMatch(/^- \[ \] /);
            expect(updatedLine).toContain(`${prefix} 远端已修改`);

            // 4. Local delete -> sync -> verify remote deleted
            const afterDeleteLocalContent = removeLinesContaining(
              afterRemoteEditContent,
              `^mi-${miId}`,
            );
            await writeAndSync(obsidian, targetPath, afterDeleteLocalContent);

            const remoteAfterDelete = await fetchRemoteTodosByPrefix(
              obsidian,
              provider,
              prefix,
            );
            expect(
              remoteAfterDelete.find((t) => t.id === miId),
            ).toBeUndefined();
            session.markRemoteCleaned();
            expect(await obsidian.dev.runtimeErrors()).toEqual([]);
          },
        );
      },
      60_000,
    );
  }

  test(
    '跨通道互通：HyperConnect 创建 → 切换 WebCookie 自动清 syncTag 并更新 → 双端一致',
    async ({ obsidian }) => {
      await ensureProviderAuthenticated(obsidian, 'hyperconnect', {
        forceLogin: false,
      });
      await ensureProviderAuthenticated(obsidian, 'webcookie', {
        forceLogin: false,
      });

      const prefix = makeE2ePrefix('cross');
      const { dirPath, filePath: targetPath } = makeSandboxPath(
        'cross',
        'cross-provider.md',
      );

      await withIsolatedPluginSession(
        obsidian,
        {
          provider: 'hyperconnect',
          targetFilePath: targetPath,
          sandboxDirToClean: dirPath,
          cleanupPrefixes: [prefix],
          cleanupProviders: ['hyperconnect', 'webcookie'],
        },
        async (session) => {
          await obsidian.dev.resetDiagnostics();

          // 1. Create via HyperConnect
          const afterHcContent = await writeAndSync(
            obsidian,
            targetPath,
            `- [ ] ${prefix} 跨通道初始\n`,
          );
          const miId = extractMiIdByTitle(afterHcContent, `${prefix} 跨通道初始`);
          expect(miId).toBeTruthy();

          // 2. Switch to WebCookie and verify syncTag reset to null
          const switchResult = await obsidian.dev.evalJsonAsync<{
            provider: ProviderType;
            syncTag: string | null;
          }>(
            `(async () => {
              const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
              await p.switchProvider('webcookie');
              return {
                provider: p.settings.provider,
                syncTag: p.syncState.syncTag,
              };
            })()`,
          );
          expect(switchResult.provider).toBe('webcookie');
          expect(switchResult.syncTag).toBeNull();

          // 3. Edit locally and sync via WebCookie
          const editedContent = replaceLineContaining(
            afterHcContent,
            `^mi-${miId}`,
            `- [ ] ${prefix} Web通道已更新 ^mi-${miId}`,
          );
          const afterWebEdit = await writeAndSync(
            obsidian,
            targetPath,
            editedContent,
          );

          // 4. Verify HyperConnect sees the update from WebCookie
          const hcItems = await fetchRemoteTodosByPrefix(
            obsidian,
            'hyperconnect',
            prefix,
          );
          const matched = hcItems.find((item) => item.id === miId);
          expect(matched).toBeDefined();
          expect(matched?.title).toContain('Web通道已更新');

          // 5. Delete via WebCookie and verify removed
          const removedContent = removeLinesContaining(
            afterWebEdit,
            `^mi-${miId}`,
          );
          await writeAndSync(obsidian, targetPath, removedContent);

          const hcAfterDelete = await fetchRemoteTodosByPrefix(
            obsidian,
            'hyperconnect',
            prefix,
          );
          expect(hcAfterDelete.find((item) => item.id === miId)).toBeUndefined();
          session.markRemoteCleaned();
          expect(await obsidian.dev.runtimeErrors()).toEqual([]);
        },
      );
    },
    60_000,
  );
});
