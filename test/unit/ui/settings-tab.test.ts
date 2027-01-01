import {
  TFile,
  type App,
  type Setting,
  type SettingDefinitionControl,
  type SettingDefinitionGroup,
  type SettingDefinitionRender,
  type SettingFileControl,
  type SettingNumberControl,
} from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import type JustMiTodoPlugin from '../../../src/main';
import {
  DEFAULT_SETTINGS,
  type CompletedSyncScope,
  type PluginSettings,
  type ProviderType,
} from '../../../src/types';
import {
  getTargetFileHeadingSuggestions,
  JustMiTodoSettingTab,
  validateDefaultTag,
  validateMinInteger,
} from '../../../src/ui/settings-tab';

function createMockPlugin(overrides: Partial<PluginSettings> = {}) {
  const settings: PluginSettings = { ...DEFAULT_SETTINGS, ...overrides };
  const plugin = {
    settings,
    credentialStore: {
      getHyperConnectCredentials: vi.fn(() => null),
      getWebCookieCredentials: vi.fn(() => null),
    },
    webCookieProvider: { setHost: vi.fn() },
    hyperConnectProvider: { setHost: vi.fn() },
    switchProvider: vi.fn(async (provider: ProviderType) => {
      settings.provider = provider;
    }),
    updateSyncTarget: vi.fn(async (filePath: string, heading: string) => {
      settings.targetFilePath = filePath.trim();
      settings.sectionHeading = heading.trim();
      return true;
    }),
    updateCompletedSyncScope: vi.fn(
      async (scope: CompletedSyncScope, sinceDate: string) => {
        settings.completedSyncScope = scope;
        settings.completedSinceDate = sinceDate.trim();
        return true;
      },
    ),
    savePluginData: vi.fn(async () => {}),
    refreshPeriodicTimer: vi.fn(),
    openQrLoginModal: vi.fn(),
    openWebCookieModal: vi.fn(),
    logout: vi.fn(),
  };
  return plugin;
}

function createMockFile(path: string, extension = 'md'): TFile {
  const file = new TFile();
  file.path = path;
  file.extension = extension;
  return file;
}

function createMockApp(
  headingsByPath: Record<string, Array<{ level: number; heading: string }>> = {},
) {
  const markdownFiles = Object.keys(headingsByPath).map((path) =>
    createMockFile(path, 'md'),
  );
  return {
    vault: {
      getFileByPath: vi.fn((path: string) =>
        path in headingsByPath ? createMockFile(path, 'md') : null,
      ),
      getMarkdownFiles: vi.fn(() => markdownFiles),
    },
    metadataCache: {
      getFileCache: vi.fn((file: TFile) =>
        file.path in headingsByPath
          ? { headings: headingsByPath[file.path] }
          : null,
      ),
    },
  } as unknown as App;
}

function findControlItem(
  tab: JustMiTodoSettingTab,
  key: keyof PluginSettings,
): SettingDefinitionControl {
  const groups = tab.getSettingDefinitions() as SettingDefinitionGroup[];
  for (const group of groups) {
    for (const item of group.items ?? []) {
      if ('control' in item && item.control && item.control.key === key) {
        return item;
      }
    }
  }
  throw new Error(`Setting control "${key}" not found`);
}

function findRenderItemByName(
  tab: JustMiTodoSettingTab,
  name: string,
): SettingDefinitionRender {
  const groups = tab.getSettingDefinitions() as SettingDefinitionGroup[];
  for (const group of groups) {
    for (const item of group.items ?? []) {
      if ('render' in item && item.name === name) {
        return item as SettingDefinitionRender;
      }
    }
  }
  throw new Error(`Render setting "${name}" not found`);
}

describe('JustMiTodoSettingTab', () => {
  it('uses native Obsidian file control for targetFilePath and links sectionHeading visibility', async () => {
    const plugin = createMockPlugin();
    const tab = new JustMiTodoSettingTab(
      createMockApp(),
      plugin as unknown as JustMiTodoPlugin,
    );
    const refreshSpy = vi.spyOn(tab, 'refreshDomState');

    expect(DEFAULT_SETTINGS.targetFilePath).toBe('');
    const def = findControlItem(tab, 'targetFilePath');
    expect(def.control.type).toBe('file');
    const fileControl = def.control as SettingFileControl;
    expect(fileControl.filter?.(createMockFile('MiTodo.md', 'md'))).toBe(true);
    expect(fileControl.filter?.(createMockFile('image.png', 'png'))).toBe(
      false,
    );

    const sectionItem = findRenderItemByName(
      tab,
      'Sync section heading (optional)',
    );
    expect((sectionItem.visible as () => boolean)()).toBe(false);

    await tab.setControlValue('targetFilePath', 'Tasks/ExistingTodo.md');
    expect(plugin.updateSyncTarget).toHaveBeenCalledWith(
      'Tasks/ExistingTodo.md',
      '',
    );
    expect(plugin.settings.targetFilePath).toBe('Tasks/ExistingTodo.md');
    expect((sectionItem.visible as () => boolean)()).toBe(true);
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    await tab.setControlValue('targetFilePath', '');
    expect(plugin.settings.targetFilePath).toBe('');
    expect((sectionItem.visible as () => boolean)()).toBe(false);
    expect(refreshSpy).toHaveBeenCalledTimes(2);
  });

  it('suggests deduplicated Markdown headings from the current target file', () => {
    const app = createMockApp({
      'Tasks/MiTodo.md': [
        { level: 1, heading: 'Inbox' },
        { level: 2, heading: 'Xiaomi Todo' },
        { level: 2, heading: 'Xiaomi Todo' },
        { level: 3, heading: 'Archive' },
      ],
    });

    expect(getTargetFileHeadingSuggestions(app, '', '')).toEqual([]);

    expect(
      getTargetFileHeadingSuggestions(app, 'Tasks/MiTodo.md', ''),
    ).toEqual(['# Inbox', '## Xiaomi Todo', '### Archive']);

    expect(
      getTargetFileHeadingSuggestions(app, 'Tasks/MiTodo.md', 'xiaomi'),
    ).toEqual(['## Xiaomi Todo']);

    expect(
      getTargetFileHeadingSuggestions(app, 'Missing/Note.md', ''),
    ).toEqual([]);
  });

  it('links auto-sync child settings visibility to their parent toggles', async () => {
    const plugin = createMockPlugin({
      syncOnStartup: true,
      autoSyncEnabled: true,
      debounceSyncEnabled: true,
    });
    const tab = new JustMiTodoSettingTab(
      createMockApp(),
      plugin as unknown as JustMiTodoPlugin,
    );
    const refreshSpy = vi.spyOn(tab, 'refreshDomState');

    const startupDelay = findControlItem(tab, 'startupDelaySeconds');
    const autoInterval = findControlItem(tab, 'autoSyncIntervalMinutes');
    const debounceDelay = findControlItem(tab, 'debounceDelaySeconds');

    expect((startupDelay.visible as () => boolean)()).toBe(true);
    expect((autoInterval.visible as () => boolean)()).toBe(true);
    expect((debounceDelay.visible as () => boolean)()).toBe(true);

    await tab.setControlValue('syncOnStartup', false);
    expect((startupDelay.visible as () => boolean)()).toBe(false);

    await tab.setControlValue('autoSyncEnabled', false);
    expect((autoInterval.visible as () => boolean)()).toBe(false);
    expect(plugin.refreshPeriodicTimer).toHaveBeenCalledTimes(1);

    await tab.setControlValue('debounceSyncEnabled', false);
    expect((debounceDelay.visible as () => boolean)()).toBe(false);

    expect(refreshSpy).toHaveBeenCalledTimes(3);
  });

  it('validates numeric settings with integer bounds, step=1, and defaultValue', () => {
    const plugin = createMockPlugin();
    const tab = new JustMiTodoSettingTab(
      createMockApp(),
      plugin as unknown as JustMiTodoPlugin,
    );

    const specs: Array<{
      key: keyof PluginSettings;
      min: number;
      defaultValue: number;
    }> = [
      {
        key: 'startupDelaySeconds',
        min: 0,
        defaultValue: DEFAULT_SETTINGS.startupDelaySeconds,
      },
      {
        key: 'autoSyncIntervalMinutes',
        min: 1,
        defaultValue: DEFAULT_SETTINGS.autoSyncIntervalMinutes,
      },
      {
        key: 'debounceDelaySeconds',
        min: 1,
        defaultValue: DEFAULT_SETTINGS.debounceDelaySeconds,
      },
      {
        key: 'requestIntervalMs',
        min: 0,
        defaultValue: DEFAULT_SETTINGS.requestIntervalMs,
      },
    ];

    for (const spec of specs) {
      const control = findControlItem(tab, spec.key)
        .control as SettingNumberControl;
      expect(control.type).toBe('number');
      expect(control.min).toBe(spec.min);
      expect(control.step).toBe(1);
      expect(control.defaultValue).toBe(spec.defaultValue);
      expect(control.validate?.(spec.min)).toBeUndefined();
      expect(control.validate?.(spec.min - 1)).toBeTruthy();
      expect(control.validate?.(spec.min + 0.5)).toBeTruthy();
      expect(control.validate?.(Number.NaN)).toBeTruthy();
    }

    expect(validateMinInteger(5, 1)).toBeUndefined();
    expect(validateMinInteger(0, 1)).toBeTruthy();
  });

  it('renders native date input for completedSinceDate and commits on change', async () => {
    const plugin = createMockPlugin({
      completedSyncScope: 'since-date',
      completedSinceDate: '2026-01-01',
    });
    const tab = new JustMiTodoSettingTab(
      createMockApp(),
      plugin as unknown as JustMiTodoPlugin,
    );

    const def = findRenderItemByName(tab, 'Completed tasks start date');
    const listeners: Record<string, () => void> = {};
    const inputEl = {
      type: 'text',
      addEventListener: vi.fn((event: string, cb: () => void) => {
        listeners[event] = cb;
      }),
    };
    let onChangeCb: ((value: string) => void) | undefined;
    const textComponent = {
      inputEl,
      setValue: vi.fn().mockReturnThis(),
      onChange: vi.fn((cb: (value: string) => void) => {
        onChangeCb = cb;
        return textComponent;
      }),
    };
    const fakeSetting = {
      addText: vi.fn((cb: (text: typeof textComponent) => void) => {
        cb(textComponent);
        return fakeSetting;
      }),
    } as unknown as Setting;

    def.render(fakeSetting, {} as never);

    expect(inputEl.type).toBe('date');
    expect(textComponent.setValue).toHaveBeenCalledWith('2026-01-01');

    onChangeCb?.('2026-03-15');
    listeners['change']?.();
    await Promise.resolve();

    expect(plugin.updateCompletedSyncScope).toHaveBeenCalledWith(
      'since-date',
      '2026-03-15',
    );
  });

  it('validates defaultTag as a single tag without internal whitespace', async () => {
    const plugin = createMockPlugin({ defaultTag: '' });
    const tab = new JustMiTodoSettingTab(
      createMockApp(),
      plugin as unknown as JustMiTodoPlugin,
    );

    expect(validateDefaultTag('')).toBeUndefined();
    expect(validateDefaultTag('#inbox')).toBeUndefined();
    expect(validateDefaultTag('工作/待办')).toBeUndefined();
    expect(validateDefaultTag('#work #todo')).toBeTruthy();

    await tab.setControlValue('defaultTag', '#work #todo');
    expect(plugin.settings.defaultTag).toBe('');
    expect(plugin.savePluginData).not.toHaveBeenCalled();

    await tab.setControlValue('defaultTag', ' #inbox ');
    expect(plugin.settings.defaultTag).toBe('#inbox');
    expect(plugin.savePluginData).toHaveBeenCalledTimes(1);
  });

  it('serializes target and completed scope commits in hide()', async () => {
    const order: string[] = [];
    let releaseTarget!: () => void;
    const plugin = createMockPlugin();
    plugin.updateSyncTarget = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          order.push('target-start');
          releaseTarget = () => {
            order.push('target-end');
            resolve(true);
          };
        }),
    );
    plugin.updateCompletedSyncScope = vi.fn(async () => {
      order.push('scope-start');
      return true;
    });

    const tab = new JustMiTodoSettingTab(
      createMockApp(),
      plugin as unknown as JustMiTodoPlugin,
    );

    tab.hide();
    await Promise.resolve();
    expect(order).toEqual(['target-start']);

    releaseTarget();
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(['target-start', 'target-end', 'scope-start']);
  });
});
