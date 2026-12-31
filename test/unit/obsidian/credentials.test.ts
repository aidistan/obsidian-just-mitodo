import type { App } from 'obsidian';
import { describe, expect, it } from 'vitest';
import {
  CredentialStore,
  extractCookieValue,
  maskUserId,
  mergeCookieString,
  parseWebCookieCredentials,
} from '../../../src/obsidian/credentials';
import type {
  HyperConnectCredentials,
  WebCookieCredentials,
} from '../../../src/types';

function createMockApp(): { app: App; secrets: Map<string, string> } {
  const secrets = new Map<string, string>();
  const app = {
    secretStorage: {
      getSecret: (id: string) => secrets.get(id) ?? null,
      setSecret: (id: string, secret: string) => {
        if (!secret) secrets.delete(id);
        else secrets.set(id, secret);
      },
      listSecrets: () => Array.from(secrets.keys()),
    },
  } as unknown as App;
  return { app, secrets };
}

describe('obsidian/credentials', () => {
  it('saves, reads, and clears HyperConnect credentials via app.secretStorage', () => {
    const { app, secrets } = createMockApp();
    const store = new CredentialStore(app);

    const creds: HyperConnectCredentials = {
      userId: '10001',
      cUserId: 'c_10001',
      serviceToken: 'hc-service-token',
      ssecurity: 'MDEyMzQ1Njc4OWFiY2RlZg==',
      deviceId: 'pc_test_device_id',
      passToken: 'hc-pass-token',
    };

    expect(store.getHyperConnectCredentials()).toBeNull();
    store.saveHyperConnectCredentials(creds);
    expect(secrets.size).toBe(1);
    expect(store.getHyperConnectCredentials()).toEqual(creds);
    expect(store.getWebCookieCredentials()).toBeNull();

    store.clearHyperConnectCredentials();
    expect(store.getHyperConnectCredentials()).toBeNull();
  });

  it('saves, reads, and clears WebCookie credentials via app.secretStorage', () => {
    const { app } = createMockApp();
    const store = new CredentialStore(app);

    const creds: WebCookieCredentials = {
      cookie: 'userId=10001; serviceToken=web-token; i.mi.com_ph=xsrf-123',
      userId: '10001',
      serviceToken: 'web-token',
      xsrfToken: 'xsrf-123',
      deviceId: 'wb_test_device_id',
      passToken: 'web-pass-token',
    };

    store.saveWebCookieCredentials(creds);
    expect(store.getWebCookieCredentials()).toEqual(creds);
    expect(store.getHyperConnectCredentials()).toBeNull();

    store.clearWebCookieCredentials();
    expect(store.getWebCookieCredentials()).toBeNull();
  });

  it('parses raw Cookie header, merges updates, and masks userId', () => {
    const parsed = parseWebCookieCredentials(
      'Cookie: userId=123456; serviceToken=abc==; i.mi.com_ph=xsrf999',
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.userId).toBe('123456');
    expect(parsed?.serviceToken).toBe('abc==');
    expect(parsed?.xsrfToken).toBe('xsrf999');

    expect(parseWebCookieCredentials('userId=123; foo=bar')).toBeNull();

    const { merged, updatedKeys } = mergeCookieString(parsed!.cookie, {
      serviceToken: 'newToken==',
      'i.mi.com_ph': 'xsrf999',
    });
    expect(updatedKeys).toEqual(['serviceToken']);
    expect(extractCookieValue(merged, 'serviceToken')).toBe('newToken==');

    expect(maskUserId('')).toBe('***');
    expect(maskUserId('1234')).toBe('****');
    expect(maskUserId('12345678')).toBe('12***78');
  });
});
