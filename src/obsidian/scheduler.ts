import type { PluginSettings } from '../types';

export interface SchedulerTimers {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
}

const DEFAULT_TIMERS: SchedulerTimers = {
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id),
  setInterval: (fn, ms) => window.setInterval(fn, ms),
  clearInterval: (id) => window.clearInterval(id),
};

export type SyncTriggerReason = 'startup' | 'periodic' | 'debounce';

export class SyncScheduler {
  private periodicTimerId: number | null = null;
  private debounceTimerId: number | null = null;
  private startupTimerId: number | null = null;
  private authPaused = false;

  constructor(
    private readonly getSettings: () => PluginSettings,
    private readonly isAuthenticated: () => boolean,
    private readonly onTriggerSync: (reason: SyncTriggerReason) => void,
    private readonly timers: SchedulerTimers = DEFAULT_TIMERS,
  ) {}

  isAuthPaused(): boolean {
    return this.authPaused;
  }

  pauseForAuthExpired(): void {
    this.authPaused = true;
    this.cancelDebounce();
  }

  resumeAuth(): void {
    this.authPaused = false;
  }

  scheduleStartup(): void {
    this.cancelStartup();
    const settings = this.getSettings();
    if (!settings.syncOnStartup || !this.isAuthenticated()) {
      return;
    }
    const delayMs = Math.max(0, settings.startupDelaySeconds) * 1000;
    this.startupTimerId = this.timers.setTimeout(() => {
      this.startupTimerId = null;
      if (!this.authPaused && this.isAuthenticated()) {
        this.onTriggerSync('startup');
      }
    }, delayMs);
  }

  refreshPeriodic(): void {
    if (this.periodicTimerId !== null) {
      this.timers.clearInterval(this.periodicTimerId);
      this.periodicTimerId = null;
    }
    const settings = this.getSettings();
    if (!settings.autoSyncEnabled) return;
    const intervalMs = Math.max(1, settings.autoSyncIntervalMinutes) * 60_000;
    this.periodicTimerId = this.timers.setInterval(() => {
      if (!this.authPaused && this.isAuthenticated()) {
        this.onTriggerSync('periodic');
      }
    }, intervalMs);
  }

  scheduleDebounce(): void {
    const settings = this.getSettings();
    if (!settings.debounceSyncEnabled || this.authPaused) return;
    if (!this.isAuthenticated()) return;

    this.cancelDebounce();
    const delayMs = Math.max(1, settings.debounceDelaySeconds) * 1000;
    this.debounceTimerId = this.timers.setTimeout(() => {
      this.debounceTimerId = null;
      if (!this.authPaused && this.isAuthenticated()) {
        this.onTriggerSync('debounce');
      }
    }, delayMs);
  }

  cancelStartup(): void {
    if (this.startupTimerId !== null) {
      this.timers.clearTimeout(this.startupTimerId);
      this.startupTimerId = null;
    }
  }

  cancelDebounce(): void {
    if (this.debounceTimerId !== null) {
      this.timers.clearTimeout(this.debounceTimerId);
      this.debounceTimerId = null;
    }
  }

  clearPendingTimers(): void {
    this.cancelStartup();
    this.cancelDebounce();
  }

  dispose(): void {
    if (this.periodicTimerId !== null) {
      this.timers.clearInterval(this.periodicTimerId);
      this.periodicTimerId = null;
    }
    this.clearPendingTimers();
  }
}
