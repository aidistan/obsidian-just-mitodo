import {
  AbstractInputSuggest,
  App,
  normalizePath,
  PluginSettingTab,
  type Setting,
  type SettingDefinitionItem,
} from 'obsidian';
import { t } from '../i18n';
import type JustMiTodoPlugin from '../main';
import { maskUserId } from '../obsidian/credentials';
import { detectTasksPluginFormat } from '../obsidian/tasks-format';
import { normalizeTargetFilePath } from '../sync/policy';
import {
  DEFAULT_SETTINGS,
  type CompletedSyncScope,
  type PluginSettings,
  type ProviderType,
} from '../types';

export function validateMinInteger(
  value: number,
  min: number,
): string | undefined {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < min) {
    return t('validationMinInteger')(min);
  }
  return undefined;
}

export function validateDefaultTag(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/\s/.test(trimmed)) {
    return t('validationDefaultTag');
  }
  return undefined;
}

export function getTargetFileHeadingSuggestions(
  app: App,
  targetFilePath: string,
  query: string,
): string[] {
  const normalizedTarget = normalizeTargetFilePath(targetFilePath);
  if (!normalizedTarget) return [];
  const resolvedPath = normalizePath(normalizedTarget);
  const file = app.vault.getFileByPath(resolvedPath);
  if (!file) return [];

  const headings = app.metadataCache.getFileCache(file)?.headings ?? [];
  const seen = new Set<string>();
  const normalizedQuery = query.trim().toLowerCase();
  const suggestions: string[] = [];

  for (const h of headings) {
    const level = Math.max(1, Math.min(6, h.level));
    const formatted = `${'#'.repeat(level)} ${h.heading.trim()}`;
    if (seen.has(formatted)) continue;
    seen.add(formatted);
    if (!normalizedQuery || formatted.toLowerCase().includes(normalizedQuery)) {
      suggestions.push(formatted);
    }
  }

  return suggestions;
}

class SectionHeadingSuggest extends AbstractInputSuggest<string> {
  constructor(
    app: App,
    inputEl: HTMLInputElement,
    private readonly getTargetFilePath: () => string,
    private readonly onChoose: (heading: string) => void,
  ) {
    super(app, inputEl);
  }

  protected override getSuggestions(query: string): string[] {
    return getTargetFileHeadingSuggestions(
      this.app,
      this.getTargetFilePath(),
      query,
    );
  }

  override renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }

  override selectSuggestion(value: string): void {
    this.setValue(value);
    this.onChoose(value);
    this.close();
  }
}

export class JustMiTodoSettingTab extends PluginSettingTab {
  private draftSectionHeading = '';
  private draftCompletedSinceDate = '';

  constructor(
    app: App,
    private readonly plugin: JustMiTodoPlugin,
  ) {
    super(app, plugin);
  }

  private async commitTargetChanges(): Promise<void> {
    await this.plugin.updateSyncTarget(
      this.plugin.settings.targetFilePath,
      this.draftSectionHeading,
    );
    this.draftSectionHeading = this.plugin.settings.sectionHeading;
  }

  private async commitCompletedScopeChanges(
    scope: CompletedSyncScope = this.plugin.settings.completedSyncScope,
  ): Promise<void> {
    await this.plugin.updateCompletedSyncScope(
      scope,
      this.draftCompletedSinceDate,
    );
    this.draftCompletedSinceDate = this.plugin.settings.completedSinceDate;
  }

  hide(): void {
    void (async () => {
      await this.commitTargetChanges();
      await this.commitCompletedScopeChanges();
    })();
  }

  getControlValue(key: string): unknown {
    return this.plugin.settings[key as keyof PluginSettings];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    switch (key as keyof PluginSettings) {
      case 'provider':
        await this.plugin.switchProvider(value as ProviderType);
        this.update();
        return;
      case 'webCloudHost': {
        const host =
          (typeof value === 'string' ? value.trim() : '') || 'i.mi.com';
        this.plugin.settings.webCloudHost = host;
        this.plugin.webCookieProvider.setHost(host);
        await this.plugin.savePluginData();
        return;
      }
      case 'cloudHost': {
        const host =
          (typeof value === 'string' ? value.trim() : '') ||
          'noteapi.micloud.xiaomi.net';
        this.plugin.settings.cloudHost = host;
        this.plugin.hyperConnectProvider.setHost(host);
        await this.plugin.savePluginData();
        return;
      }
      case 'targetFilePath': {
        const rawPath = typeof value === 'string' ? value : '';
        await this.plugin.updateSyncTarget(rawPath, this.draftSectionHeading);
        this.draftSectionHeading = this.plugin.settings.sectionHeading;
        this.refreshDomState();
        return;
      }
      case 'writeCreatedDate':
        this.plugin.settings.writeCreatedDate = Boolean(value);
        await this.plugin.savePluginData();
        return;
      case 'defaultTag': {
        const trimmed = typeof value === 'string' ? value.trim() : '';
        if (validateDefaultTag(trimmed) !== undefined) {
          return;
        }
        this.plugin.settings.defaultTag = trimmed;
        await this.plugin.savePluginData();
        return;
      }
      case 'completedSyncScope':
        await this.commitCompletedScopeChanges(value as CompletedSyncScope);
        this.refreshDomState();
        return;
      case 'deleteRemoteCompleted':
        this.plugin.settings.deleteRemoteCompleted = Boolean(value);
        await this.plugin.savePluginData();
        return;
      case 'syncOnStartup':
        this.plugin.settings.syncOnStartup = Boolean(value);
        await this.plugin.savePluginData();
        this.refreshDomState();
        return;
      case 'startupDelaySeconds': {
        const parsed = Number(value);
        if (Number.isInteger(parsed) && parsed >= 0) {
          this.plugin.settings.startupDelaySeconds = parsed;
          await this.plugin.savePluginData();
        }
        return;
      }
      case 'autoSyncEnabled':
        this.plugin.settings.autoSyncEnabled = Boolean(value);
        await this.plugin.savePluginData();
        this.plugin.refreshPeriodicTimer();
        this.refreshDomState();
        return;
      case 'autoSyncIntervalMinutes': {
        const parsed = Number(value);
        if (Number.isInteger(parsed) && parsed >= 1) {
          this.plugin.settings.autoSyncIntervalMinutes = parsed;
          await this.plugin.savePluginData();
          this.plugin.refreshPeriodicTimer();
        }
        return;
      }
      case 'debounceSyncEnabled':
        this.plugin.settings.debounceSyncEnabled = Boolean(value);
        await this.plugin.savePluginData();
        this.refreshDomState();
        return;
      case 'debounceDelaySeconds': {
        const parsed = Number(value);
        if (Number.isInteger(parsed) && parsed >= 1) {
          this.plugin.settings.debounceDelaySeconds = parsed;
          await this.plugin.savePluginData();
        }
        return;
      }
      case 'requestIntervalMs': {
        const parsed = Number(value);
        if (Number.isInteger(parsed) && parsed >= 0) {
          this.plugin.settings.requestIntervalMs = parsed;
          await this.plugin.savePluginData();
        }
        return;
      }
      case 'debugLogging':
        this.plugin.settings.debugLogging = Boolean(value);
        await this.plugin.savePluginData();
        return;
      default:
        return;
    }
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    this.draftSectionHeading = this.plugin.settings.sectionHeading;
    this.draftCompletedSinceDate = this.plugin.settings.completedSinceDate;

    const isWebProvider = this.plugin.settings.provider === 'webcookie';
    const hcCreds = this.plugin.credentialStore.getHyperConnectCredentials();
    const webCreds = this.plugin.credentialStore.getWebCookieCredentials();
    const activeLoggedIn = isWebProvider ? Boolean(webCreds) : Boolean(hcCreds);
    const activeUid = isWebProvider
      ? (webCreds?.userId ?? '')
      : (hcCreds?.userId || hcCreds?.cUserId || '');

    const statusDesc = activeLoggedIn
      ? t('accountLoggedIn')(maskUserId(activeUid))
      : t('accountNotLoggedIn');

    const cloudHostOptions: Record<string, string> = {
      'noteapi.micloud.xiaomi.net': t('regionDefault'),
      'cn.noteapi.micloud.xiaomi.net': t('regionCn'),
      'eu.noteapi.micloud.xiaomi.net': t('regionEu'),
      'us.noteapi.micloud.xiaomi.net': t('regionUs'),
    };
    const currentCloudHost = this.plugin.settings.cloudHost.trim();
    if (currentCloudHost && !(currentCloudHost in cloudHostOptions)) {
      cloudHostOptions[currentCloudHost] = currentCloudHost;
    }

    return [
      // 1. Account & provider
      {
        type: 'group',
        heading: t('secAccount'),
        items: [
          {
            name: t('settingProviderName'),
            desc: t('settingProviderDesc'),
            control: {
              type: 'dropdown',
              key: 'provider',
              options: {
                hyperconnect: t('providerHyperConnect'),
                webcookie: t('providerWebCookie'),
              },
            },
          },
          {
            name: t('settingAccountStatusName'),
            desc: statusDesc,
            render: (setting: Setting) => {
              setting.addButton((btn) =>
                btn
                  .setButtonText(t('btnQrLogin'))
                  .setCta()
                  .onClick(() => {
                    this.plugin.openQrLoginModal(() => {
                      this.update();
                    });
                  }),
              );

              if (isWebProvider) {
                setting.addButton((btn) =>
                  btn.setButtonText(t('btnPasteCookie')).onClick(() => {
                    this.plugin.openWebCookieModal(() => {
                      this.update();
                    });
                  }),
                );
              }

              if (activeLoggedIn) {
                setting.addButton((btn) =>
                  btn
                    .setButtonText(t('btnLogout'))
                    .setDestructive()
                    .onClick(() => {
                      this.plugin.logout();
                      this.update();
                    }),
                );
              }
            },
          },
          {
            name: t('settingWebHostName'),
            desc: t('settingWebHostDesc'),
            visible: () => this.plugin.settings.provider === 'webcookie',
            control: {
              type: 'dropdown',
              key: 'webCloudHost',
              options: {
                'i.mi.com': t('webRegionDefault'),
                'us.i.mi.com': t('webRegionUs'),
              },
            },
          },
          {
            name: t('settingCloudHostName'),
            desc: t('settingCloudHostDesc'),
            visible: () => this.plugin.settings.provider !== 'webcookie',
            control: {
              type: 'dropdown',
              key: 'cloudHost',
              options: cloudHostOptions,
            },
          },
        ],
      },

      // 2. File & format
      {
        type: 'group',
        heading: t('secFileFormat'),
        items: [
          {
            name: t('settingTargetFileName'),
            desc: t('settingTargetFileDesc'),
            control: {
              type: 'file',
              key: 'targetFilePath',
              placeholder: t('settingTargetFilePlaceholder'),
              filter: (file) => file.extension === 'md',
            },
          },
          {
            name: t('settingSectionHeadingName'),
            desc: t('settingSectionHeadingDesc'),
            visible: () =>
              Boolean(
                normalizeTargetFilePath(this.plugin.settings.targetFilePath),
              ),
            render: (setting: Setting) => {
              let suggest: SectionHeadingSuggest | null = null;
              setting.addText((text) => {
                text
                  .setPlaceholder(t('settingSectionHeadingPlaceholder'))
                  .setValue(this.draftSectionHeading)
                  .onChange((value) => {
                    this.draftSectionHeading = value;
                  });
                suggest = new SectionHeadingSuggest(
                  this.app,
                  text.inputEl,
                  () => this.plugin.settings.targetFilePath,
                  (heading) => {
                    this.draftSectionHeading = heading;
                    void this.commitTargetChanges().then(() => {
                      text.setValue(this.plugin.settings.sectionHeading);
                    });
                  },
                );
                text.inputEl.addEventListener('blur', () => {
                  this.draftSectionHeading = text.getValue();
                  void this.commitTargetChanges().then(() => {
                    text.setValue(this.plugin.settings.sectionHeading);
                  });
                });
                text.inputEl.addEventListener('keydown', (evt) => {
                  if (evt.key === 'Enter') {
                    this.draftSectionHeading = text.getValue();
                    void this.commitTargetChanges().then(() => {
                      text.setValue(this.plugin.settings.sectionHeading);
                    });
                    text.inputEl.blur();
                  }
                });
              });
              return () => {
                suggest?.close();
              };
            },
          },
          {
            name: t('settingTaskFormatName'),
            desc: t('settingTaskFormatDesc'),
            render: (setting: Setting) => {
              const taskFormatValueEl = setting.controlEl.createSpan({
                cls: 'just-mitodo-setting-value',
              });
              void detectTasksPluginFormat(this.app).then(
                ({ format, detected }) => {
                  if (!setting.settingEl.isConnected) return;
                  const formatLabel =
                    format === 'dataview'
                      ? t('tasksFormatDataview')
                      : t('tasksFormatEmoji');
                  taskFormatValueEl.setText(
                    detected
                      ? t('tasksFormatDetected')(formatLabel)
                      : t('tasksFormatFallback')(formatLabel),
                  );
                },
              );
            },
          },
          {
            name: t('settingWriteCreatedName'),
            desc: t('settingWriteCreatedDesc'),
            control: {
              type: 'toggle',
              key: 'writeCreatedDate',
            },
          },
          {
            name: t('settingDefaultTagName'),
            desc: t('settingDefaultTagDesc'),
            control: {
              type: 'text',
              key: 'defaultTag',
              placeholder: t('settingDefaultTagPlaceholder'),
              validate: (value) => validateDefaultTag(value),
            },
          },
        ],
      },

      // 3. Sync scope
      {
        type: 'group',
        heading: t('secSyncScope'),
        items: [
          {
            name: t('settingCompletedScopeName'),
            desc: t('settingCompletedScopeDesc'),
            control: {
              type: 'dropdown',
              key: 'completedSyncScope',
              options: {
                'incomplete-only': t('scopeIncompleteOnly'),
                'since-date': t('scopeSinceDate'),
                all: t('scopeAll'),
              },
            },
          },
          {
            name: t('settingCompletedSinceName'),
            desc: t('settingCompletedSinceDesc'),
            visible: () =>
              this.plugin.settings.completedSyncScope === 'since-date',
            render: (setting: Setting) => {
              setting.addText((text) => {
                text.inputEl.type = 'date';
                text
                  .setValue(this.draftCompletedSinceDate)
                  .onChange((value) => {
                    this.draftCompletedSinceDate = value;
                  });
                text.inputEl.addEventListener('change', () => {
                  void this.commitCompletedScopeChanges().then(() => {
                    text.setValue(this.plugin.settings.completedSinceDate);
                  });
                });
              });
            },
          },
          {
            name: t('settingDeleteCompletedName'),
            desc: t('settingDeleteCompletedDesc'),
            control: {
              type: 'toggle',
              key: 'deleteRemoteCompleted',
            },
          },
        ],
      },

      // 4. Automatic sync
      {
        type: 'group',
        heading: t('secAutoSync'),
        items: [
          {
            name: t('settingStartupSyncName'),
            desc: t('settingStartupSyncDesc'),
            control: {
              type: 'toggle',
              key: 'syncOnStartup',
            },
          },
          {
            name: t('settingStartupDelayName'),
            desc: t('settingStartupDelayDesc'),
            visible: () => this.plugin.settings.syncOnStartup,
            control: {
              type: 'number',
              key: 'startupDelaySeconds',
              defaultValue: DEFAULT_SETTINGS.startupDelaySeconds,
              min: 0,
              step: 1,
              validate: (value) => validateMinInteger(value, 0),
            },
          },
          {
            name: t('settingAutoSyncName'),
            desc: t('settingAutoSyncDesc'),
            control: {
              type: 'toggle',
              key: 'autoSyncEnabled',
            },
          },
          {
            name: t('settingAutoSyncIntervalName'),
            desc: t('settingAutoSyncIntervalDesc'),
            visible: () => this.plugin.settings.autoSyncEnabled,
            control: {
              type: 'number',
              key: 'autoSyncIntervalMinutes',
              defaultValue: DEFAULT_SETTINGS.autoSyncIntervalMinutes,
              min: 1,
              step: 1,
              validate: (value) => validateMinInteger(value, 1),
            },
          },
          {
            name: t('settingDebounceSyncName'),
            desc: t('settingDebounceSyncDesc'),
            control: {
              type: 'toggle',
              key: 'debounceSyncEnabled',
            },
          },
          {
            name: t('settingDebounceDelayName'),
            desc: t('settingDebounceDelayDesc'),
            visible: () => this.plugin.settings.debounceSyncEnabled,
            control: {
              type: 'number',
              key: 'debounceDelaySeconds',
              defaultValue: DEFAULT_SETTINGS.debounceDelaySeconds,
              min: 1,
              step: 1,
              validate: (value) => validateMinInteger(value, 1),
            },
          },
        ],
      },

      // 5. Advanced & debug
      {
        type: 'group',
        heading: t('secAdvanced'),
        items: [
          {
            name: t('settingRequestIntervalName'),
            desc: t('settingRequestIntervalDesc'),
            control: {
              type: 'number',
              key: 'requestIntervalMs',
              defaultValue: DEFAULT_SETTINGS.requestIntervalMs,
              min: 0,
              step: 1,
              validate: (value) => validateMinInteger(value, 0),
            },
          },
          {
            name: t('settingDebugLogName'),
            desc: t('settingDebugLogDesc'),
            control: {
              type: 'toggle',
              key: 'debugLogging',
            },
          },
        ],
      },
    ];
  }
}
