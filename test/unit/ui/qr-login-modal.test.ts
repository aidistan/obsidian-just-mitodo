import type { App } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockDomElement } from '../../mocks/obsidian';
import type { QrLoginSession } from '../../../src/providers/auth';
import { QrLoginModal } from '../../../src/ui/qr-login-modal';

function makeSession(seq: number): QrLoginSession {
  return {
    qrImgUrl: `https://example.com/qr-${seq}.png`,
    lpUrl: `https://example.com/lp-${seq}`,
    loginUrl: `https://example.com/login-${seq}`,
    deviceId: `pc_dev_${seq}`,
    sid: 'micloud',
  };
}

describe('ui/qr-login-modal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', {
      setTimeout,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('initializes QR image, discards stale poll after refresh, and completes on latest poll', async () => {
    let initCalls = 0;
    const pollResolvers: Array<(creds: { token: string }) => void> = [];
    const onSuccess = vi.fn();

    const modal = new QrLoginModal<{ token: string }>({} as App, {
      init: async () => {
        initCalls += 1;
        return makeSession(initCalls);
      },
      poll: () =>
        new Promise<{ token: string }>((resolve) => {
          pollResolvers.push(resolve);
        }),
      onSuccess,
    });

    modal.open();
    await Promise.resolve();
    await Promise.resolve();

    const el = modal.contentEl as unknown as MockDomElement;
    const firstImg = el.findAll((n) => n.tagName === 'img')[0];
    expect(firstImg?.attrs.src).toBe('https://example.com/qr-1.png');

    // Click Refresh QR code to increment flowSeq
    const refreshBtn = el.findAll(
      (n) => n.tagName === 'button' && n.textContent.includes('Refresh'),
    )[0];
    expect(refreshBtn).toBeDefined();
    refreshBtn!.trigger('click');
    await Promise.resolve();
    await Promise.resolve();

    const secondImg = el.findAll((n) => n.tagName === 'img')[0];
    expect(secondImg?.attrs.src).toBe('https://example.com/qr-2.png');

    // First (stale) poll resolves -> must be ignored
    pollResolvers[0]?.({ token: 'stale-token' });
    await Promise.resolve();
    expect(onSuccess).not.toHaveBeenCalled();

    // Second (active) poll resolves -> succeeds and auto-closes after 800ms
    pollResolvers[1]?.({ token: 'fresh-token' });
    await Promise.resolve();
    expect(onSuccess).toHaveBeenCalledWith({ token: 'fresh-token' });

    vi.advanceTimersByTime(800);
    expect((modal as unknown as { isOpen: boolean }).isOpen).toBe(false);
  });

  it('aborts active poll when modal is closed before login completes', async () => {
    let resolvePoll!: (creds: { token: string }) => void;
    const onSuccess = vi.fn();

    const modal = new QrLoginModal<{ token: string }>({} as App, {
      init: async () => makeSession(1),
      poll: () =>
        new Promise<{ token: string }>((resolve) => {
          resolvePoll = resolve;
        }),
      onSuccess,
    });

    modal.open();
    await Promise.resolve();
    await Promise.resolve();

    modal.close();
    resolvePoll({ token: 'after-close' });
    await Promise.resolve();

    expect(onSuccess).not.toHaveBeenCalled();
  });
});
