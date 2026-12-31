import type { App } from 'obsidian';
import { describe, expect, it } from 'vitest';
import { detectTasksPluginFormat } from '../../../src/obsidian/tasks-format';

const TEST_CONFIG_DIR = '.vault-config';

function createMockApp(files: Record<string, string>): App {
  return {
    vault: {
      configDir: TEST_CONFIG_DIR,
      adapter: {
        exists: (path: string) => Promise.resolve(path in files),
        read: (path: string) => {
          if (!(path in files)) {
            return Promise.reject(new Error(`ENOENT: ${path}`));
          }
          return Promise.resolve(files[path]!);
        },
      },
    },
  } as unknown as App;
}

describe('obsidian/tasks-format', () => {
  const configPath = `${TEST_CONFIG_DIR}/plugins/obsidian-tasks-plugin/data.json`;

  it('detects Dataview format when configured in Tasks plugin', async () => {
    const app = createMockApp({
      [configPath]: JSON.stringify({ taskFormat: 'dataview' }),
    });
    await expect(detectTasksPluginFormat(app)).resolves.toEqual({
      format: 'dataview',
      detected: true,
    });
  });

  it('detects Emoji format when tasksPluginEmoji or unknown value is configured', async () => {
    const emojiApp = createMockApp({
      [configPath]: JSON.stringify({ taskFormat: 'tasksPluginEmoji' }),
    });
    await expect(detectTasksPluginFormat(emojiApp)).resolves.toEqual({
      format: 'emoji',
      detected: true,
    });

    const unknownApp = createMockApp({
      [configPath]: JSON.stringify({ taskFormat: 'futureFormat' }),
    });
    await expect(detectTasksPluginFormat(unknownApp)).resolves.toEqual({
      format: 'emoji',
      detected: true,
    });
  });

  it('falls back to Emoji with detected=false when Tasks plugin is missing or config is invalid JSON', async () => {
    await expect(detectTasksPluginFormat(createMockApp({}))).resolves.toEqual({
      format: 'emoji',
      detected: false,
    });

    const brokenApp = createMockApp({
      [configPath]: '{broken-json',
    });
    await expect(detectTasksPluginFormat(brokenApp)).resolves.toEqual({
      format: 'emoji',
      detected: false,
    });
  });
});
