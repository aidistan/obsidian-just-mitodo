import { normalizePath, Notice, Plugin, TFile } from 'obsidian';
import { t } from './i18n';
import { CredentialStore } from './obsidian/credentials';
import { SyncScheduler } from './obsidian/scheduler';
import { detectTasksPluginFormat } from './obsidian/tasks-format';
import { ObsidianVaultFileAdapter } from './obsidian/vault-adapter';
import { HyperConnectProvider } from './providers/hyperconnect';
import { AuthExpiredError, type TodoProvider } from './providers/provider';
import { WebCookieProvider } from './providers/webcookie';
import { SYNC_STALE_ABORTED, ThreeWaySyncEngine } from './sync/engine';
import {
  isCompletedScopeWidened,
  normalizeCompletedSinceDate,
  normalizeSectionHeading,
  normalizeTargetFilePath,
} from './sync/policy';
import {
  DEFAULT_SETTINGS,
  DEFAULT_SYNC_STATE,
  type CompletedSyncScope,
  type PluginPersistedData,
  type PluginSettings,
  type ProviderType,
  type SyncState,
  type SyncSummary,
} from './types';
import { DryRunModal } from './ui/dry-run-modal';
import { QrLoginModal } from './ui/qr-login-modal';
import { JustMiTodoSettingTab } from './ui/settings-tab';
import { WebCookieModal } from './ui/web-cookie-modal';

export default class JustMiTodoPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  syncState: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };
  credentialStore!: CredentialStore;
  hyperConnectProvider!: HyperConnectProvider;
  webCookieProvider!: WebCookieProvider;
  private syncEngine!: ThreeWaySyncEngine;
  private scheduler!: SyncScheduler;
  private configGeneration = 0;

  async onload(): Promise<void> {
    await this.loadPluginData();

    this.credentialStore = new CredentialStore(this.app);
    this.hyperConnectProvider = new HyperConnectProvider(
      this.settings.cloudHost,
      () => this.credentialStore.getHyperConnectCredentials(),
      (msg) => this.debugLog(msg),
      (creds) => this.credentialStore.saveHyperConnectCredentials(creds),
      (newHost) => {
        if (this.settings.cloudHost !== newHost) {
          this.settings.cloudHost = newHost;
          void this.savePluginData();
        }
      },
    );
    this.webCookieProvider = new WebCookieProvider(
      this.settings.webCloudHost,
      () => this.credentialStore.getWebCookieCredentials(),
      (creds) => this.credentialStore.saveWebCookieCredentials(creds),
      (msg) => this.debugLog(msg),
    );

    const fileAdapter = new ObsidianVaultFileAdapter(
      this.app,
      () => this.settings.targetFilePath,
    );

    this.syncEngine = new ThreeWaySyncEngine(
      fileAdapter,
      () => this.getActiveProvider(),
      () => this.settings,
      () => this.syncState,
      async (nextState) => {
        this.syncState = nextState;
        await this.savePluginData();
      },
      (msg) => this.debugLog(msg),
      async () => (await detectTasksPluginFormat(this.app)).format,
      400,
      () => this.configGeneration,
    );

    this.scheduler = new SyncScheduler(
      () => this.settings,
      () => this.getActiveProvider().isAuthenticated(),
      (reason) => {
        void this.runSync(false, {
          notifyMissingTarget: reason === 'startup',
        });
      },
    );

    // Commands
    this.addCommand({
      id: 'sync-now',
      name: t('cmdSyncNow'),
      callback: () => {
        void this.runSync(true);
      },
    });

    this.addCommand({
      id: 'dry-run-preview',
      name: t('cmdDryRun'),
      callback: () => {
        this.openDryRunModal();
      },
    });

    this.addCommand({
      id: 'qr-login',
      name: t('cmdQrLogin'),
      callback: () => {
        this.openQrLoginModal();
      },
    });

    this.addCommand({
      id: 'reset-sync-state',
      name: t('cmdResetState'),
      callback: () => {
        void this.resetSyncState();
      },
    });

    // Settings tab
    this.addSettingTab(new JustMiTodoSettingTab(this.app, this));

    // Edit debounce listener
    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        if (!this.settings.debounceSyncEnabled || this.scheduler.isAuthPaused())
          return;
        if (!(file instanceof TFile)) return;
        const normalizedTarget = normalizeTargetFilePath(
          this.settings.targetFilePath,
        );
        if (!normalizedTarget) return;
        const targetPath = normalizePath(normalizedTarget);
        if (file.path !== targetPath) return;

        void this.handleTargetFileModified(file);
      }),
    );

    // Track target file rename/move without resetting sync baseline
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        if (!(file instanceof TFile)) return;
        const normalizedTarget = normalizeTargetFilePath(
          this.settings.targetFilePath,
        );
        if (!normalizedTarget) return;
        const currentTarget = normalizePath(normalizedTarget);
        if (normalizePath(oldPath) !== currentTarget) return;

        const nextPath = normalizePath(file.path);
        this.settings.targetFilePath = nextPath;
        if (this.syncState.syncedTargetFilePath !== undefined) {
          this.syncState.syncedTargetFilePath = nextPath;
        }
        this.debugLog(
          `[Vault] Target file renamed/moved: ${oldPath} -> ${nextPath}`,
        );
        void this.savePluginData();
      }),
    );

    // Startup sync & periodic timer
    this.app.workspace.onLayoutReady(() => {
      this.scheduler.refreshPeriodic();
      this.scheduler.scheduleStartup();
    });
  }

  onunload(): void {
    this.scheduler?.dispose();
  }

  refreshPeriodicTimer(): void {
    this.scheduler?.refreshPeriodic();
  }

  clearPendingTimers(): void {
    this.scheduler?.clearPendingTimers();
  }

  getActiveProvider(): TodoProvider {
    return this.settings.provider === 'webcookie'
      ? this.webCookieProvider
      : this.hyperConnectProvider;
  }

  async switchProvider(provider: ProviderType): Promise<void> {
    if (this.settings.provider === provider) return;
    this.configGeneration += 1;
    this.scheduler.cancelDebounce();
    this.settings.provider = provider;
    this.syncState.syncTag = null;
    this.scheduler.resumeAuth();
    await this.savePluginData();
  }

  async updateSyncTarget(
    rawFilePath: string,
    rawSectionHeading: string,
  ): Promise<boolean> {
    const prevFilePath = normalizeTargetFilePath(this.settings.targetFilePath);
    const prevSectionHeading = normalizeSectionHeading(
      this.settings.sectionHeading,
    );
    const nextFilePath = normalizeTargetFilePath(rawFilePath);
    const nextSectionHeading = normalizeSectionHeading(rawSectionHeading);

    if (
      prevFilePath === nextFilePath &&
      prevSectionHeading === nextSectionHeading
    ) {
      return false;
    }

    this.configGeneration += 1;
    this.settings.targetFilePath = nextFilePath;
    this.settings.sectionHeading = nextSectionHeading;
    this.scheduler.cancelDebounce();

    const hadBaseline =
      this.syncState.syncTag !== null ||
      Object.keys(this.syncState.records).length > 0;
    this.syncState = { ...DEFAULT_SYNC_STATE, records: {} };
    await this.savePluginData();

    if (hadBaseline) {
      new Notice(t('syncTargetChangedReset'));
    }
    return true;
  }

  async updateCompletedSyncScope(
    nextScope: CompletedSyncScope,
    rawSinceDate: string,
  ): Promise<boolean> {
    const prevScope = this.settings.completedSyncScope;
    const prevSinceDate = normalizeCompletedSinceDate(
      this.settings.completedSinceDate,
    );
    const nextSinceDate = normalizeCompletedSinceDate(rawSinceDate);

    if (prevScope === nextScope && prevSinceDate === nextSinceDate) {
      return false;
    }

    const widenedFromSettings = isCompletedScopeWidened(
      prevScope,
      prevSinceDate,
      nextScope,
      nextSinceDate,
    );
    const widenedFromBaseline =
      this.syncState.syncTag !== null &&
      isCompletedScopeWidened(
        this.syncState.syncedCompletedScope,
        this.syncState.syncedCompletedSinceDate,
        nextScope,
        nextSinceDate,
      );

    this.configGeneration += 1;
    this.scheduler.cancelDebounce();
    this.settings.completedSyncScope = nextScope;
    this.settings.completedSinceDate = nextSinceDate;

    if (
      (widenedFromSettings || widenedFromBaseline) &&
      this.syncState.syncTag !== null
    ) {
      this.syncState.syncTag = null;
      this.debugLog(
        `[Settings] Completed sync scope widened (${prevScope}/${prevSinceDate} -> ${nextScope}/${nextSinceDate}); cleared syncTag for full backfill`,
      );
    }

    await this.savePluginData();
    return true;
  }

  private async handleTargetFileModified(file: TFile): Promise<void> {
    if (!this.getActiveProvider().isAuthenticated()) return;
    const content = await this.app.vault.read(file);
    if (this.syncEngine.isSelfWrite(content)) {
      this.debugLog('[Debounce] Ignored self-written modify event');
      return;
    }
    this.scheduler.scheduleDebounce();
  }

  openQrLoginModal(onComplete?: () => void): void {
    if (this.settings.provider === 'webcookie') {
      const existing = this.credentialStore.getWebCookieCredentials();
      new QrLoginModal(this.app, {
        init: () =>
          WebCookieProvider.initQrLogin(
            existing?.deviceId,
            this.settings.webCloudHost,
          ),
        poll: (session) => WebCookieProvider.pollQrLogin(session),
        onSuccess: (creds) => {
          this.credentialStore.saveWebCookieCredentials(creds);
          this.scheduler.resumeAuth();
          this.refreshPeriodicTimer();
          onComplete?.();
          void this.runSync(true);
        },
      }).open();
      return;
    }

    const existing = this.credentialStore.getHyperConnectCredentials();
    new QrLoginModal(this.app, {
      init: () => HyperConnectProvider.initQrLogin(existing?.deviceId),
      poll: (session) => HyperConnectProvider.pollQrLogin(session),
      onSuccess: (creds) => {
        this.credentialStore.saveHyperConnectCredentials(creds);
        this.scheduler.resumeAuth();
        this.refreshPeriodicTimer();
        onComplete?.();
        void this.runSync(true);
      },
    }).open();
  }

  openWebCookieModal(onComplete?: () => void): void {
    new WebCookieModal(this.app, (creds) => {
      this.credentialStore.saveWebCookieCredentials(creds);
      this.scheduler.resumeAuth();
      this.refreshPeriodicTimer();
      onComplete?.();
      void this.runSync(true);
    }).open();
  }

  openDryRunModal(): void {
    if (!this.getActiveProvider().isAuthenticated()) {
      new Notice(t('syncNotLoggedIn'));
      return;
    }
    if (!normalizeTargetFilePath(this.settings.targetFilePath)) {
      new Notice(t('syncTargetFileNotConfigured'));
      return;
    }
    new DryRunModal(
      this.app,
      () => this.syncEngine.dryRun(),
      () => {
        void this.runSync(true);
      },
    ).open();
  }

  logout(): void {
    this.configGeneration += 1;
    this.scheduler.cancelDebounce();
    if (this.settings.provider === 'webcookie') {
      this.credentialStore.clearWebCookieCredentials();
    } else {
      this.credentialStore.clearHyperConnectCredentials();
    }
    this.scheduler.pauseForAuthExpired();
    new Notice(t('loggedOutSuccess'));
  }

  async resetSyncState(): Promise<void> {
    this.configGeneration += 1;
    this.scheduler.cancelDebounce();
    this.syncState = { ...DEFAULT_SYNC_STATE, records: {} };
    await this.savePluginData();
    new Notice(t('stateResetSuccess'));
  }

  async runSync(
    manual: boolean,
    options?: { notifyMissingTarget?: boolean },
  ): Promise<void> {
    if (!this.getActiveProvider().isAuthenticated()) {
      if (manual) new Notice(t('syncNotLoggedIn'));
      return;
    }

    if (!normalizeTargetFilePath(this.settings.targetFilePath)) {
      if (manual || options?.notifyMissingTarget) {
        new Notice(t('syncTargetFileNotConfigured'));
      }
      return;
    }

    if (this.syncEngine.isSyncing()) {
      if (manual) new Notice(t('syncAlreadyRunning'));
      return;
    }

    if (manual) {
      new Notice(t('syncStarted'));
    }

    try {
      const summary = await this.syncEngine.sync();
      this.scheduler.resumeAuth();

      if (summary.conflictsResolved > 0) {
        new Notice(t('syncConflictNotice')(summary.conflictsResolved));
      }

      const summaryText = this.formatSummary(summary);
      if (manual) {
        if (summary.errors.length > 0) {
          new Notice(
            t('syncFailed')(summary.errors[0] ?? t('syncUnknownError')),
          );
        } else if (summaryText) {
          new Notice(t('syncSuccess')(summaryText));
        } else {
          new Notice(t('syncNoChanges'));
        }
      } else if (summary.errors.length > 0) {
        new Notice(t('syncFailed')(summary.errors[0] ?? t('syncUnknownError')));
      }
    } catch (err) {
      if (err instanceof AuthExpiredError) {
        this.scheduler.pauseForAuthExpired();
        new Notice(t('syncAuthExpired'));
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'SYNC_IN_PROGRESS') {
        if (manual) new Notice(t('syncAlreadyRunning'));
        return;
      }
      if (msg === SYNC_STALE_ABORTED) {
        if (manual) new Notice(t('syncCancelledConfigChanged'));
        return;
      }
      new Notice(t('syncFailed')(msg));
      this.debugLog(`[SyncError] ${msg}`);
    }
  }

  private formatSummary(s: SyncSummary): string {
    const parts: string[] = [];
    if (s.createdLocal > 0) {
      parts.push(t('syncSummaryCreatedLocal')(s.createdLocal));
    }
    if (s.updatedLocal > 0) {
      parts.push(t('syncSummaryUpdatedLocal')(s.updatedLocal));
    }
    if (s.deletedLocal > 0) {
      parts.push(t('syncSummaryDeletedLocal')(s.deletedLocal));
    }
    if (s.createdRemote > 0) {
      parts.push(t('syncSummaryCreatedRemote')(s.createdRemote));
    }
    if (s.updatedRemote > 0) {
      parts.push(t('syncSummaryUpdatedRemote')(s.updatedRemote));
    }
    if (s.deletedRemote > 0) {
      parts.push(t('syncSummaryDeletedRemote')(s.deletedRemote));
    }
    if (s.errors.length > 0) {
      parts.push(t('syncSummaryErrors')(s.errors.length));
    }
    return parts.join(t('syncSummarySeparator'));
  }

  private debugLog(msg: string): void {
    if (this.settings.debugLogging) {
      console.warn(`[just-mitodo] ${msg}`);
    }
  }

  async loadPluginData(): Promise<void> {
    const raw = (await this.loadData()) as Partial<PluginPersistedData> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(raw?.settings ?? {}),
    };
    this.syncState = {
      ...DEFAULT_SYNC_STATE,
      ...(raw?.syncState ?? {}),
      records: { ...(raw?.syncState?.records ?? {}) },
    };
  }

  async savePluginData(): Promise<void> {
    const data: PluginPersistedData = {
      settings: this.settings,
      syncState: this.syncState,
    };
    await this.saveData(data);
  }
}
