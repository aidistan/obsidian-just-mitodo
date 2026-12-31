import {
  App,
  PluginSettingTab,
  type Setting,
  type SettingDefinitionItem,
} from 'obsidian';
import { t } from '../i18n';
import type JustMiTodoPlugin from '../main';
import { maskUserId } from '../obsidian/credentials';
import { detectTasksPluginFormat } from '../obsidian/tasks-format';
import type { CompletedSyncScope, PluginSettings, ProviderType } from '../types';

export class JustMiTodoSettingTab extends PluginSettingTab {
  private draftTargetFilePath = '';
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
      this.draftTargetFilePath,
      this.draftSectionHeading,
    );
    this.draftTargetFilePath = this.plugin.settings.targetFilePath;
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
    void this.commitTargetChanges();
    void this.commitCompletedScopeChanges();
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
      case 'writeCreatedDate':
        this.plugin.settings.writeCreatedDate = Boolean(value);
        await this.plugin.savePluginData();
        return;
      case 'defaultTag':
        this.plugin.settings.defaultTag =
          typeof value === 'string' ? value.trim() : '';
        await this.plugin.savePluginData();
        return;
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
        return;
      case 'startupDelaySeconds': {
        const parsed = Number(value);
        if (Number.isFinite(parsed) && parsed >= 0) {
          this.plugin.settings.startupDelaySeconds = Math.trunc(parsed);
          await this.plugin.savePluginData();
        }
        return;
      }
      case 'autoSyncEnabled':
        this.plugin.settings.autoSyncEnabled = Boolean(value);
        await this.plugin.savePluginData();
        this.plugin.refreshPeriodicTimer();
        return;
      case 'autoSyncIntervalMinutes': {
        const parsed = Number(value);
        if (Number.isFinite(parsed) && parsed >= 1) {
          this.plugin.settings.autoSyncIntervalMinutes = Math.trunc(parsed);
          await this.plugin.savePluginData();
          this.plugin.refreshPeriodicTimer();
        }
        return;
      }
      case 'debounceSyncEnabled':
        this.plugin.settings.debounceSyncEnabled = Boolean(value);
        await this.plugin.savePluginData();
        return;
      case 'debounceDelaySeconds': {
        const parsed = Number(value);
        if (Number.isFinite(parsed) && parsed >= 1) {
          this.plugin.settings.debounceDelaySeconds = Math.trunc(parsed);
          await this.plugin.savePluginData();
        }
        return;
      }
      case 'requestIntervalMs': {
        const parsed = Number(value);
        if (Number.isFinite(parsed) && parsed >= 0) {
          this.plugin.settings.requestIntervalMs = Math.trunc(parsed);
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
    this.draftTargetFilePath = this.plugin.settings.targetFilePath;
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
            render: (setting: Setting) => {
              setting.addText((text) => {
                text
                  .setPlaceholder('MiTodo.md')
                  .setValue(this.draftTargetFilePath)
                  .onChange((value) => {
                    this.draftTargetFilePath = value;
                  });
                text.inputEl.addEventListener('blur', () => {
                  void this.commitTargetChanges().then(() => {
                    text.setValue(this.plugin.settings.targetFilePath);
                  });
                });
                text.inputEl.addEventListener('keydown', (evt) => {
                  if (evt.key === 'Enter') {
                    text.inputEl.blur();
                  }
                });
              });
            },
          },
          {
            name: t('settingSectionHeadingName'),
            desc: t('settingSectionHeadingDesc'),
            render: (setting: Setting) => {
              setting.addText((text) => {
                text
                  .setPlaceholder(t('settingSectionHeadingPlaceholder'))
                  .setValue(this.draftSectionHeading)
                  .onChange((value) => {
                    this.draftSectionHeading = value;
                  });
                text.inputEl.addEventListener('blur', () => {
                  void this.commitTargetChanges().then(() => {
                    text.setValue(this.plugin.settings.sectionHeading);
                  });
                });
                text.inputEl.addEventListener('keydown', (evt) => {
                  if (evt.key === 'Enter') {
                    text.inputEl.blur();
                  }
                });
              });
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
                text
                  .setPlaceholder('2026-01-01')
                  .setValue(this.draftCompletedSinceDate)
                  .onChange((value) => {
                    this.draftCompletedSinceDate = value;
                  });
                text.inputEl.addEventListener('blur', () => {
                  void this.commitCompletedScopeChanges().then(() => {
                    text.setValue(this.plugin.settings.completedSinceDate);
                  });
                });
                text.inputEl.addEventListener('keydown', (evt) => {
                  if (evt.key === 'Enter') {
                    text.inputEl.blur();
                  }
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
            control: {
              type: 'number',
              key: 'startupDelaySeconds',
              min: 0,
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
            control: {
              type: 'number',
              key: 'autoSyncIntervalMinutes',
              min: 1,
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
            control: {
              type: 'number',
              key: 'debounceDelaySeconds',
              min: 1,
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
              min: 0,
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
