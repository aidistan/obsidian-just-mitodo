import { App, PluginSettingTab, Setting } from 'obsidian';
import { maskUserId } from './credentials';
import { t } from './i18n';
import type JustMiTodoPlugin from './main';
import { detectTasksPluginFormat } from './parser/tasks-format';
import type { CompletedSyncScope, ProviderType } from './types';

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

  display(): void {
    const { containerEl } = this;
    const prevScrollTop = containerEl.scrollTop;
    containerEl.empty();
    this.draftTargetFilePath = this.plugin.settings.targetFilePath;
    this.draftSectionHeading = this.plugin.settings.sectionHeading;
    this.draftCompletedSinceDate = this.plugin.settings.completedSinceDate;

    // 1. Account & provider
    new Setting(containerEl).setName(t('secAccount')).setHeading();

    new Setting(containerEl)
      .setName(t('settingProviderName'))
      .setDesc(t('settingProviderDesc'))
      .addDropdown((dropdown) =>
        dropdown
          .addOption('hyperconnect', t('providerHyperConnect'))
          .addOption('webcookie', t('providerWebCookie'))
          .setValue(this.plugin.settings.provider)
          .onChange(async (value) => {
            await this.plugin.switchProvider(value as ProviderType);
            this.display();
          }),
      );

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

    const accountSetting = new Setting(containerEl)
      .setName(t('settingAccountStatusName'))
      .setDesc(statusDesc);

    accountSetting.addButton((btn) =>
      btn
        .setButtonText(t('btnQrLogin'))
        .setCta()
        .onClick(() => {
          this.plugin.openQrLoginModal(() => {
            this.display();
          });
        }),
    );

    if (isWebProvider) {
      accountSetting.addButton((btn) =>
        btn.setButtonText(t('btnPasteCookie')).onClick(() => {
          this.plugin.openWebCookieModal(() => {
            this.display();
          });
        }),
      );
    }

    if (activeLoggedIn) {
      accountSetting.addButton((btn) =>
        btn
          .setButtonText(t('btnLogout'))
          .setWarning()
          .onClick(() => {
            this.plugin.logout();
            this.display();
          }),
      );
    }

    if (isWebProvider) {
      new Setting(containerEl)
        .setName(t('settingWebHostName'))
        .setDesc(t('settingWebHostDesc'))
        .addDropdown((dropdown) =>
          dropdown
            .addOption('i.mi.com', t('webRegionDefault'))
            .addOption('us.i.mi.com', t('webRegionUs'))
            .setValue(this.plugin.settings.webCloudHost)
            .onChange(async (value) => {
              this.plugin.settings.webCloudHost = value;
              this.plugin.webCookieProvider.setHost(value);
              await this.plugin.savePluginData();
            }),
        );
    } else {
      new Setting(containerEl)
        .setName(t('settingCloudHostName'))
        .setDesc(t('settingCloudHostDesc'))
        .addDropdown((dropdown) =>
          dropdown
            .addOption('noteapi.micloud.xiaomi.net', t('regionDefault'))
            .addOption('cn.noteapi.micloud.xiaomi.net', t('regionCn'))
            .addOption('eu.noteapi.micloud.xiaomi.net', t('regionEu'))
            .addOption('us.noteapi.micloud.xiaomi.net', t('regionUs'))
            .setValue(this.plugin.settings.cloudHost)
            .onChange(async (value) => {
              this.plugin.settings.cloudHost = value;
              this.plugin.hyperConnectProvider.setHost(value);
              await this.plugin.savePluginData();
            }),
        );
    }

    // 2. File & format
    new Setting(containerEl).setName(t('secFileFormat')).setHeading();

    new Setting(containerEl)
      .setName(t('settingTargetFileName'))
      .setDesc(t('settingTargetFileDesc'))
      .addText((text) => {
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

    new Setting(containerEl)
      .setName(t('settingSectionHeadingName'))
      .setDesc(t('settingSectionHeadingDesc'))
      .addText((text) => {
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

    const taskFormatSetting = new Setting(containerEl)
      .setName(t('settingTaskFormatName'))
      .setDesc(t('settingTaskFormatDesc'));

    const taskFormatValueEl = taskFormatSetting.controlEl.createSpan({
      cls: 'just-mitodo-setting-value',
    });

    void detectTasksPluginFormat(this.app).then(({ format, detected }) => {
      if (!taskFormatSetting.settingEl.isConnected) return;
      const formatLabel =
        format === 'dataview'
          ? t('tasksFormatDataview')
          : t('tasksFormatEmoji');
      taskFormatValueEl.setText(
        detected
          ? t('tasksFormatDetected')(formatLabel)
          : t('tasksFormatFallback')(formatLabel),
      );
    });

    new Setting(containerEl)
      .setName(t('settingWriteCreatedName'))
      .setDesc(t('settingWriteCreatedDesc'))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.writeCreatedDate)
          .onChange(async (value) => {
            this.plugin.settings.writeCreatedDate = value;
            await this.plugin.savePluginData();
          }),
      );

    new Setting(containerEl)
      .setName(t('settingDefaultTagName'))
      .setDesc(t('settingDefaultTagDesc'))
      .addText((text) =>
        text
          .setPlaceholder('#inbox')
          .setValue(this.plugin.settings.defaultTag)
          .onChange(async (value) => {
            this.plugin.settings.defaultTag = value.trim();
            await this.plugin.savePluginData();
          }),
      );

    // 3. Sync scope
    new Setting(containerEl).setName(t('secSyncScope')).setHeading();

    let completedSinceSetting: Setting | null = null;
    const completedScopeSetting = new Setting(containerEl)
      .setName(t('settingCompletedScopeName'))
      .setDesc(t('settingCompletedScopeDesc'));

    const syncCompletedSinceSetting = (): void => {
      const shouldShow =
        this.plugin.settings.completedSyncScope === 'since-date';
      if (shouldShow && !completedSinceSetting) {
        completedSinceSetting = new Setting(containerEl)
          .setName(t('settingCompletedSinceName'))
          .setDesc(t('settingCompletedSinceDesc'))
          .addText((text) => {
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
        completedScopeSetting.settingEl.insertAdjacentElement(
          'afterend',
          completedSinceSetting.settingEl,
        );
      } else if (!shouldShow && completedSinceSetting) {
        completedSinceSetting.settingEl.remove();
        completedSinceSetting = null;
      }
    };

    completedScopeSetting.addDropdown((dropdown) =>
      dropdown
        .addOption('incomplete-only', t('scopeIncompleteOnly'))
        .addOption('since-date', t('scopeSinceDate'))
        .addOption('all', t('scopeAll'))
        .setValue(this.plugin.settings.completedSyncScope)
        .onChange(async (value) => {
          await this.commitCompletedScopeChanges(value as CompletedSyncScope);
          syncCompletedSinceSetting();
        }),
    );

    syncCompletedSinceSetting();

    new Setting(containerEl)
      .setName(t('settingDeleteCompletedName'))
      .setDesc(t('settingDeleteCompletedDesc'))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.deleteRemoteCompleted)
          .onChange(async (value) => {
            this.plugin.settings.deleteRemoteCompleted = value;
            await this.plugin.savePluginData();
          }),
      );

    // 4. Automatic sync
    new Setting(containerEl).setName(t('secAutoSync')).setHeading();

    new Setting(containerEl)
      .setName(t('settingStartupSyncName'))
      .setDesc(t('settingStartupSyncDesc'))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.syncOnStartup)
          .onChange(async (value) => {
            this.plugin.settings.syncOnStartup = value;
            await this.plugin.savePluginData();
          }),
      );

    new Setting(containerEl)
      .setName(t('settingStartupDelayName'))
      .setDesc(t('settingStartupDelayDesc'))
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.startupDelaySeconds))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 0) {
              this.plugin.settings.startupDelaySeconds = parsed;
              await this.plugin.savePluginData();
            }
          }),
      );

    new Setting(containerEl)
      .setName(t('settingAutoSyncName'))
      .setDesc(t('settingAutoSyncDesc'))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoSyncEnabled)
          .onChange(async (value) => {
            this.plugin.settings.autoSyncEnabled = value;
            await this.plugin.savePluginData();
            this.plugin.refreshPeriodicTimer();
          }),
      );

    new Setting(containerEl)
      .setName(t('settingAutoSyncIntervalName'))
      .setDesc(t('settingAutoSyncIntervalDesc'))
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.autoSyncIntervalMinutes))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 1) {
              this.plugin.settings.autoSyncIntervalMinutes = parsed;
              await this.plugin.savePluginData();
              this.plugin.refreshPeriodicTimer();
            }
          }),
      );

    new Setting(containerEl)
      .setName(t('settingDebounceSyncName'))
      .setDesc(t('settingDebounceSyncDesc'))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.debounceSyncEnabled)
          .onChange(async (value) => {
            this.plugin.settings.debounceSyncEnabled = value;
            await this.plugin.savePluginData();
          }),
      );

    new Setting(containerEl)
      .setName(t('settingDebounceDelayName'))
      .setDesc(t('settingDebounceDelayDesc'))
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.debounceDelaySeconds))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 1) {
              this.plugin.settings.debounceDelaySeconds = parsed;
              await this.plugin.savePluginData();
            }
          }),
      );

    // 5. Advanced & debug
    new Setting(containerEl).setName(t('secAdvanced')).setHeading();

    new Setting(containerEl)
      .setName(t('settingRequestIntervalName'))
      .setDesc(t('settingRequestIntervalDesc'))
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.requestIntervalMs))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 0) {
              this.plugin.settings.requestIntervalMs = parsed;
              await this.plugin.savePluginData();
            }
          }),
      );

    new Setting(containerEl)
      .setName(t('settingDebugLogName'))
      .setDesc(t('settingDebugLogDesc'))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.debugLogging)
          .onChange(async (value) => {
            this.plugin.settings.debugLogging = value;
            await this.plugin.savePluginData();
          }),
      );

    containerEl.scrollTop = prevScrollTop;
  }
}
