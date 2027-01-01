import { describe, expect, it, vi } from 'vitest';
import {
  SyncScheduler,
  type SchedulerTimers,
} from '../../../src/obsidian/scheduler';
import { makeSettings } from '../helpers/fixtures';

function createFakeTimers() {
  let now = 0;
  let nextId = 1;
  const entries = new Map<
    number,
    { fn: () => void; dueAt: number; intervalMs?: number }
  >();

  const timers: SchedulerTimers = {
    setTimeout(fn, ms) {
      const id = nextId++;
      entries.set(id, { fn, dueAt: now + ms });
      return id;
    },
    clearTimeout(id) {
      entries.delete(id);
    },
    setInterval(fn, ms) {
      const id = nextId++;
      entries.set(id, { fn, dueAt: now + ms, intervalMs: ms });
      return id;
    },
    clearInterval(id) {
      entries.delete(id);
    },
  };

  function advanceBy(ms: number): void {
    const target = now + ms;
    for (;;) {
      let earliestId: number | null = null;
      let earliestDue = Infinity;
      for (const [id, entry] of entries) {
        if (entry.dueAt <= target && entry.dueAt < earliestDue) {
          earliestDue = entry.dueAt;
          earliestId = id;
        }
      }
      if (earliestId === null) break;
      const entry = entries.get(earliestId)!;
      now = entry.dueAt;
      if (entry.intervalMs !== undefined) {
        entry.dueAt = now + entry.intervalMs;
      } else {
        entries.delete(earliestId);
      }
      entry.fn();
    }
    now = target;
  }

  return { timers, advanceBy };
}

describe('obsidian/scheduler', () => {
  it('schedules startup sync after configured delay when authenticated', () => {
    const { timers, advanceBy } = createFakeTimers();
    const settings = makeSettings({
      syncOnStartup: true,
      startupDelaySeconds: 10,
    });
    const onTrigger = vi.fn();
    const scheduler = new SyncScheduler(
      () => settings,
      () => true,
      onTrigger,
      timers,
    );

    scheduler.scheduleStartup();
    advanceBy(9_999);
    expect(onTrigger).not.toHaveBeenCalled();

    advanceBy(1);
    expect(onTrigger).toHaveBeenCalledTimes(1);
    expect(onTrigger).toHaveBeenLastCalledWith('startup');
    scheduler.dispose();
  });

  it('refreshes periodic interval and stops when autoSyncEnabled is false', () => {
    const { timers, advanceBy } = createFakeTimers();
    const settings = makeSettings({
      autoSyncEnabled: true,
      autoSyncIntervalMinutes: 5,
    });
    const onTrigger = vi.fn();
    const scheduler = new SyncScheduler(
      () => settings,
      () => true,
      onTrigger,
      timers,
    );

    scheduler.refreshPeriodic();
    advanceBy(5 * 60_000);
    expect(onTrigger).toHaveBeenCalledTimes(1);
    expect(onTrigger).toHaveBeenLastCalledWith('periodic');

    settings.autoSyncEnabled = false;
    scheduler.refreshPeriodic();
    advanceBy(15 * 60_000);
    expect(onTrigger).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it('coalesces debounce triggers and pauses all background triggers on auth expiration', () => {
    const { timers, advanceBy } = createFakeTimers();
    const settings = makeSettings({
      debounceSyncEnabled: true,
      debounceDelaySeconds: 5,
      autoSyncEnabled: true,
      autoSyncIntervalMinutes: 1,
    });
    const onTrigger = vi.fn();
    const scheduler = new SyncScheduler(
      () => settings,
      () => true,
      onTrigger,
      timers,
    );

    scheduler.scheduleDebounce();
    advanceBy(3_000);
    scheduler.scheduleDebounce();
    advanceBy(3_000);
    expect(onTrigger).not.toHaveBeenCalled();

    advanceBy(2_000);
    expect(onTrigger).toHaveBeenCalledTimes(1);
    expect(onTrigger).toHaveBeenLastCalledWith('debounce');

    scheduler.refreshPeriodic();
    scheduler.scheduleDebounce();
    scheduler.pauseForAuthExpired();
    expect(scheduler.isAuthPaused()).toBe(true);

    advanceBy(120_000);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    scheduler.resumeAuth();
    advanceBy(60_000);
    expect(onTrigger).toHaveBeenCalledTimes(2);

    scheduler.dispose();
    advanceBy(120_000);
    expect(onTrigger).toHaveBeenCalledTimes(2);
  });
});
