import { normalizePath, Notice, Plugin, TFile } from 'obsidian';
import { CredentialStore } from './credentials';
import { t } from './i18n';
import { detectTasksPluginFormat } from './parser/tasks-format';
import { HyperConnectProvider } from './providers/hyperconnect';
import { AuthExpiredError, type TodoProvider } from './providers/provider';
import { WebCookieProvider } from './providers/webcookie';
import { JustMiTodoSettingTab } from './settings';
import { ThreeWaySyncEngine, type TargetFileAdapter } from './sync/engine';
import {
  DEFAULT_SETTINGS,
  DEFAULT_SYNC_STATE,
  isCompletedScopeWidened,
  normalizeCompletedSinceDate,
  normalizeSectionHeading,
  normalizeTargetFilePath,
  type CompletedSyncScope,
  type PluginPersistedData,
  type PluginSettings,
  type ProviderType,
  type SyncState,
  type SyncSummary,
} from './types';
import { DryRunModal } from './ui/dry-run-modal';
import { QrLoginModal } from './ui/qr-login-modal';
import { WebCookieModal } from './ui/web-cookie-modal';

export default class JustMiTodoPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  syncState: SyncState = { ...DEFAULT_SYNC_STATE, records: {} };
  credentialStore!: CredentialStore;
  hyperConnectProvider!: HyperConnectProvider;
  webCookieProvider!: WebCookieProvider;
  private syncEngine!: ThreeWaySyncEngine;

  private periodicTimerId: number | null = null;
  private debounceTimerId: number | null = null;
  private startupTimerId: number | null = null;
  private authPaused = false;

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

    const fileAdapter: TargetFileAdapter = {
      read: async () => {
        const path = normalizePath(this.settings.targetFilePath || 'MiTodo.md');
        const abstractFile = this.app.vault.getAbstractFileByPath(path);
        if (abstractFile instanceof TFile) {
          const content = await this.app.vault.read(abstractFile);
          return {
            content,
            mtime: abstractFile.stat.mtime,
            exists: true,
          };
        }
        return { content: '', mtime: Date.now(), exists: false };
      },
      write: async (content: string) => {
        const path = normalizePath(this.settings.targetFilePath || 'MiTodo.md');
        const existing = this.app.vault.getAbstractFileByPath(path);
        if (existing instanceof TFile) {
          await this.app.vault.modify(existing, content);
          return;
        }
        const slashIdx = path.lastIndexOf('/');
        if (slashIdx > 0) {
          const folderPath = path.slice(0, slashIdx);
          if (!this.app.vault.getAbstractFileByPath(folderPath)) {
            await this.app.vault.createFolder(folderPath);
          }
        }
        await this.app.vault.create(path, content);
      },
    };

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
        if (!this.settings.debounceSyncEnabled || this.authPaused) return;
        if (!(file instanceof TFile)) return;
        const targetPath = normalizePath(
          this.settings.targetFilePath || 'MiTodo.md',
        );
        if (file.path !== targetPath) return;

        void this.handleTargetFileModified(file);
      }),
    );

    // Startup sync & periodic timer
    this.app.workspace.onLayoutReady(() => {
      this.refreshPeriodicTimer();

      if (
        this.settings.syncOnStartup &&
        this.getActiveProvider().isAuthenticated()
      ) {
        const delayMs = Math.max(0, this.settings.startupDelaySeconds) * 1000;
        this.startupTimerId = window.setTimeout(() => {
          this.startupTimerId = null;
          void this.runSync(false);
        }, delayMs);
      }
    });
  }

  onunload(): void {
    if (this.periodicTimerId !== null) {
      window.clearInterval(this.periodicTimerId);
      this.periodicTimerId = null;
    }
    if (this.debounceTimerId !== null) {
      window.clearTimeout(this.debounceTimerId);
      this.debounceTimerId = null;
    }
    if (this.startupTimerId !== null) {
      window.clearTimeout(this.startupTimerId);
      this.startupTimerId = null;
    }
  }

  refreshPeriodicTimer(): void {
    if (this.periodicTimerId !== null) {
      window.clearInterval(this.periodicTimerId);
      this.periodicTimerId = null;
    }
    if (!this.settings.autoSyncEnabled) return;
    const intervalMs =
      Math.max(1, this.settings.autoSyncIntervalMinutes) * 60_000;
    this.periodicTimerId = window.setInterval(() => {
      if (!this.authPaused && this.getActiveProvider().isAuthenticated()) {
        void this.runSync(false);
      }
    }, intervalMs);
  }

  getActiveProvider(): TodoProvider {
    return this.settings.provider === 'webcookie'
      ? this.webCookieProvider
      : this.hyperConnectProvider;
  }

  async switchProvider(provider: ProviderType): Promise<void> {
    if (this.settings.provider === provider) return;
    this.settings.provider = provider;
    this.syncState.syncTag = null;
    this.authPaused = false;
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

    this.settings.targetFilePath = nextFilePath;
    this.settings.sectionHeading = nextSectionHeading;

    if (this.debounceTimerId !== null) {
      window.clearTimeout(this.debounceTimerId);
      this.debounceTimerId = null;
    }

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

    if (this.debounceTimerId !== null) {
      window.clearTimeout(this.debounceTimerId);
    }
    const delayMs = Math.max(1, this.settings.debounceDelaySeconds) * 1000;
    this.debounceTimerId = window.setTimeout(() => {
      this.debounceTimerId = null;
      void this.runSync(false);
    }, delayMs);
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
          this.authPaused = false;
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
        this.authPaused = false;
        this.refreshPeriodicTimer();
        onComplete?.();
        void this.runSync(true);
      },
    }).open();
  }

  openWebCookieModal(onComplete?: () => void): void {
    new WebCookieModal(this.app, (creds) => {
      this.credentialStore.saveWebCookieCredentials(creds);
      this.authPaused = false;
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
    new DryRunModal(
      this.app,
      () => this.syncEngine.dryRun(),
      () => {
        void this.runSync(true);
      },
    ).open();
  }

  logout(): void {
    if (this.settings.provider === 'webcookie') {
      this.credentialStore.clearWebCookieCredentials();
    } else {
      this.credentialStore.clearHyperConnectCredentials();
    }
    this.authPaused = true;
    new Notice(t('loggedOutSuccess'));
  }

  async resetSyncState(): Promise<void> {
    this.syncState = { ...DEFAULT_SYNC_STATE, records: {} };
    await this.savePluginData();
    new Notice(t('stateResetSuccess'));
  }

  async runSync(manual: boolean): Promise<void> {
    if (!this.getActiveProvider().isAuthenticated()) {
      if (manual) new Notice(t('syncNotLoggedIn'));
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
      this.authPaused = false;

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
        this.authPaused = true;
        new Notice(t('syncAuthExpired'));
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'SYNC_IN_PROGRESS') {
        if (manual) new Notice(t('syncAlreadyRunning'));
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
