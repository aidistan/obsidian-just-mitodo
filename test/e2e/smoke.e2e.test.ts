import { describe, expect } from 'vitest';
import manifest from '../../manifest.json';
import type { SyncState } from '../../src/types';
import { test } from './helpers/obsidian';

describe(`E2E 冒烟测试 (${manifest.name})`, () => {
  test('插件正常加载、重载零运行时报错且核心命令已注册', async ({
    obsidian,
  }) => {
    const plugin = obsidian.plugin(manifest.id);
    await obsidian.dev.resetDiagnostics();
    if (!(await plugin.isEnabled())) {
      await plugin.enable();
    } else {
      await plugin.reload();
    }

    expect(await plugin.isEnabled()).toBe(true);
    expect(await obsidian.dev.runtimeErrors()).toEqual([]);

    await expect(obsidian).toHaveCommand(`${manifest.id}:sync-now`);
    await expect(obsidian).toHaveCommand(`${manifest.id}:dry-run-preview`);
    await expect(obsidian).toHaveCommand(`${manifest.id}:qr-login`);
    await expect(obsidian).toHaveCommand(`${manifest.id}:reset-sync-state`);
  });

  test('reset-sync-state 命令可清空同步状态基线且无报错', async ({
    obsidian,
  }) => {
    const pluginIdLiteral = JSON.stringify(manifest.id);
    await obsidian.dev.resetDiagnostics();

    // Single IPC: snapshot -> seed -> run reset-sync-state -> verify -> restore
    const updatedState = await obsidian.dev.evalJsonAsync<SyncState>(
      `(async () => {
        const p = app.plugins.plugins[${pluginIdLiteral}];
        const original = JSON.parse(JSON.stringify(p.syncState));
        try {
          p.syncState = { syncTag: 'e2e-smoke-tag', lastSyncAt: 1, records: {} };
          await p.savePluginData();
          app.commands.executeCommandById(${JSON.stringify(`${manifest.id}:reset-sync-state`)});
          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            if (p.syncState.syncTag === null) {
              return JSON.parse(JSON.stringify(p.syncState));
            }
            await new Promise((r) => setTimeout(r, 30));
          }
          return JSON.parse(JSON.stringify(p.syncState));
        } finally {
          p.syncState = original;
          await p.savePluginData();
        }
      })()`,
    );

    expect(updatedState.syncTag).toBeNull();
    expect(updatedState.records).toEqual({});
    expect(await obsidian.dev.runtimeErrors()).toEqual([]);
  });
});
