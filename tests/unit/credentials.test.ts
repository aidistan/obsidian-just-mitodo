import type { App, SecretStorage } from 'obsidian';
import { describe, expect, it } from 'vitest';
import { CredentialStore } from '../../src/credentials';

function createMockApp(): App {
  const secrets = new Map<string, string>();
  const secretStorage = {
    getSecret: (id: string) => secrets.get(id) ?? null,
    setSecret: (id: string, value: string) => {
      secrets.set(id, value);
    },
    listSecrets: () => Array.from(secrets.keys()),
  } as unknown as SecretStorage;
  return { secretStorage } as App;
}

describe('CredentialStore', () => {
  it('saves, reads, and clears HyperConnect credentials via app.secretStorage', () => {
    const store = new CredentialStore(createMockApp());
    expect(store.getHyperConnectCredentials()).toBeNull();

    store.saveHyperConnectCredentials({
      userId: '123456',
      cUserId: 'c123',
      serviceToken: 'tok-hc',
      ssecurity: 'sec-hc',
      deviceId: 'dev-1',
    });

    expect(store.getHyperConnectCredentials()).toEqual({
      userId: '123456',
      cUserId: 'c123',
      serviceToken: 'tok-hc',
      ssecurity: 'sec-hc',
      deviceId: 'dev-1',
      passToken: undefined,
      userAgent: undefined,
    });

    store.clearHyperConnectCredentials();
    expect(store.getHyperConnectCredentials()).toBeNull();
  });

  it('saves, reads, and clears WebCookie credentials via app.secretStorage', () => {
    const store = new CredentialStore(createMockApp());
    expect(store.getWebCookieCredentials()).toBeNull();

    store.saveWebCookieCredentials({
      cookie: 'userId=123456; serviceToken=tok-web; i.mi.com_ph=xsrf-1',
      userId: '123456',
      serviceToken: 'tok-web',
      xsrfToken: 'xsrf-1',
    });

    expect(store.getWebCookieCredentials()).toEqual({
      cookie: 'userId=123456; serviceToken=tok-web; i.mi.com_ph=xsrf-1',
      userId: '123456',
      serviceToken: 'tok-web',
      xsrfToken: 'xsrf-1',
      deviceId: undefined,
      passToken: undefined,
      userAgent: undefined,
    });

    store.clearWebCookieCredentials();
    expect(store.getWebCookieCredentials()).toBeNull();
  });
});
