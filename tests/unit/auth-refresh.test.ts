import * as obsidian from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import pkg from '../../package.json';
import { HyperConnectProvider } from '../../src/providers/hyperconnect';
import { AuthExpiredError } from '../../src/providers/provider';
import { WebCookieProvider } from '../../src/providers/webcookie';
import { parseSetCookieHeaders } from '../../src/providers/xiaomi-auth';
import type {
  HyperConnectCredentials,
  WebCookieCredentials,
} from '../../src/types';

function makeResponse(
  status: number,
  text: string,
  headers: Record<string, string> = {},
): obsidian.RequestUrlResponse {
  return {
    status,
    text,
    headers,
    arrayBuffer: new ArrayBuffer(0),
    json: {},
  };
}

describe('QR login & isolated silent token refresh', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('parseSetCookieHeaders handles both string[] and combined string headers', () => {
    const fromArray = parseSetCookieHeaders({
      'Set-Cookie': [
        'serviceToken=tok_1; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/',
        'i.mi.com_ph=xsrf_1; Path=/; Secure',
      ],
    });
    expect(fromArray).toEqual({
      serviceToken: 'tok_1',
      'i.mi.com_ph': 'xsrf_1',
    });

    const fromString = parseSetCookieHeaders({
      'set-cookie':
        'userId=10001; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/, serviceToken=tok_2; Path=/',
    });
    expect(fromString).toEqual({
      userId: '10001',
      serviceToken: 'tok_2',
    });
  });

  it('WebCookieProvider performs isolated sid=i.mi.com QR login with clientSign', async () => {
    const reqSpy = vi
      .spyOn(obsidian, 'requestUrl')
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '&&&START&&&{"qr":"https://account.xiaomi.com/qr.png","loginUrl":"https://account.xiaomi.com/login","lp":"https://lp.account.xiaomi.com/poll"}',
          { 'set-cookie': 'deviceId=wb_server_device_123456; Path=/' },
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '&&&START&&&{"userId":"10001","cUserId":"c_10001","passToken":"pt_web_1","ssecurity":"AAAAAAAAAAAAAAAAAAAAAA==","nonce":123456789012345678,"location":"https://i.mi.com/sts?d=1"}',
          {},
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(200, 'ok', {
          'set-cookie':
            'serviceToken=st_web_1; Path=/, userId=10001; Path=/, i.mi.com_ph=xsrf_web_1; Path=/, i.mi.com_slh=slh_1; Path=/',
        }),
      );

    const session = await WebCookieProvider.initQrLogin(undefined, 'i.mi.com');
    expect(session.sid).toBe('i.mi.com');
    expect(session.deviceId).toBe('wb_server_device_123456');

    const creds = await WebCookieProvider.pollQrLogin(session);
    expect(creds.serviceToken).toBe('st_web_1');
    expect(creds.xsrfToken).toBe('xsrf_web_1');
    expect(creds.userId).toBe('10001');
    expect(creds.deviceId).toBe('wb_server_device_123456');
    expect(creds.passToken).toBe('pt_web_1');
    expect(creds.cookie).toContain('serviceToken=st_web_1');
    expect(creds.cookie).toContain('i.mi.com_ph=xsrf_web_1');

    // Verify clientSign was appended to i.mi.com/sts callback URL
    const stsCall = reqSpy.mock.calls[2]?.[0];
    const stsUrl = typeof stsCall === 'string' ? stsCall : stsCall?.url;
    expect(stsUrl).toContain('https://i.mi.com/sts?d=1&clientSign=');

    // Verify User-Agent uses package.json version in APP/Just MiTodo format
    const initCall = reqSpy.mock.calls[0]?.[0];
    const initHeaders =
      typeof initCall === 'string' ? undefined : initCall?.headers;
    expect(initHeaders?.['User-Agent']).toBe(
      `APP/Just MiTodo APPV/${pkg.version} Chrome/144.0.7559.111`,
    );
  });

  it('WebCookieProvider silently refreshes on HTTP 401 and reuses stored login userAgent', async () => {
    const pinnedUa = 'APP/Just MiTodo APPV/0.0.9 Chrome/144.0.7559.111';
    let storedCreds: WebCookieCredentials = {
      cookie: 'userId=10001; serviceToken=expired_tok; i.mi.com_ph=old_xsrf',
      userId: '10001',
      serviceToken: 'expired_tok',
      xsrfToken: 'old_xsrf',
      deviceId: 'wb_0123456789abcdef0123456789abcdef',
      passToken: 'pt_web_1',
      userAgent: pinnedUa,
    };

    const reqSpy = vi
      .spyOn(obsidian, 'requestUrl')
      // 1. Initial API call returns 401
      .mockResolvedValueOnce(makeResponse(401, '{"code":401}'))
      // 2. serviceLogin (Phase 1) for sid=i.mi.com
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '&&&START&&&{"code":0,"ssecurity":"AAAAAAAAAAAAAAAAAAAAAA==","nonce":987654321098765432,"location":"https://i.mi.com/sts?a=1"}',
          { 'set-cookie': 'passToken=pt_web_2; Path=/' },
        ),
      )
      // 3. sts callback (Phase 2) returns fresh cookies
      .mockResolvedValueOnce(
        makeResponse(200, 'ok', {
          'set-cookie':
            'serviceToken=fresh_web_tok; Path=/, i.mi.com_ph=fresh_xsrf; Path=/',
        }),
      )
      // 4. Retried API call succeeds
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: { records: [], hasMore: false },
          }),
        ),
      );

    const provider = new WebCookieProvider(
      'i.mi.com',
      () => storedCreds,
      (next) => {
        storedCreds = next;
      },
    );

    const result = await provider.fetchChanges();
    expect(result.items).toEqual([]);
    expect(storedCreds.serviceToken).toBe('fresh_web_tok');
    expect(storedCreds.xsrfToken).toBe('fresh_xsrf');
    expect(storedCreds.passToken).toBe('pt_web_2');
    expect(storedCreds.deviceId).toBe('wb_0123456789abcdef0123456789abcdef');
    expect(storedCreds.userAgent).toBe(pinnedUa);
    expect(reqSpy).toHaveBeenCalledTimes(4);

    // Ensure silent refresh reused the pinned login userAgent
    const p1Call = reqSpy.mock.calls[1]?.[0];
    const p1Headers = typeof p1Call === 'string' ? undefined : p1Call?.headers;
    expect(p1Headers?.['User-Agent']).toBe(pinnedUa);
  });

  it('WebCookieProvider throws AuthExpiredError on 401 when no passToken exists', async () => {
    const storedCreds: WebCookieCredentials = {
      cookie: 'userId=10001; serviceToken=manual_tok; i.mi.com_ph=manual_xsrf',
      userId: '10001',
      serviceToken: 'manual_tok',
      xsrfToken: 'manual_xsrf',
    };

    vi.spyOn(obsidian, 'requestUrl').mockResolvedValueOnce(
      makeResponse(401, '{"code":401}'),
    );

    const provider = new WebCookieProvider(
      'i.mi.com',
      () => storedCreds,
      () => {},
    );

    await expect(provider.fetchChanges()).rejects.toBeInstanceOf(
      AuthExpiredError,
    );
  });

  it('HyperConnectProvider silently refreshes on HTTP 401 using isolated sid=micloud', async () => {
    let storedCreds: HyperConnectCredentials = {
      userId: '20002',
      cUserId: 'c_20002',
      serviceToken: 'expired_hc_tok',
      ssecurity: 'AAAAAAAAAAAAAAAAAAAAAA==',
      deviceId: 'pc_0123456789abcdef0123456789abcdef',
      passToken: 'pt_hc_1',
    };

    const reqSpy = vi
      .spyOn(obsidian, 'requestUrl')
      // 1. Initial HyperConnect API call returns 401
      .mockResolvedValueOnce(makeResponse(401, ''))
      // 2. serviceLogin (Phase 1) for sid=micloud
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '&&&START&&&{"code":0,"ssecurity":"BBBBBBBBBBBBBBBBBBBBBA==","nonce":111222333444555666,"location":"https://noteapi.micloud.xiaomi.net/sts?k=1"}',
          { 'set-cookie': 'passToken=pt_hc_2; Path=/' },
        ),
      )
      // 3. sts callback (Phase 2) returns fresh micloud serviceToken
      .mockResolvedValueOnce(
        makeResponse(200, 'ok', {
          'set-cookie': 'serviceToken=fresh_hc_tok; Path=/',
        }),
      )
      // 4. Retried HyperConnect API call returns @json payload
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:{"code":0,"data":{"records":[],"hasMore":false}}',
        ),
      );

    const provider = new HyperConnectProvider(
      'noteapi.micloud.xiaomi.net',
      () => storedCreds,
      () => {},
      (next) => {
        storedCreds = next;
      },
    );

    const result = await provider.fetchChanges();
    expect(result.items).toEqual([]);
    expect(storedCreds.serviceToken).toBe('fresh_hc_tok');
    expect(storedCreds.ssecurity).toBe('BBBBBBBBBBBBBBBBBBBBBA==');
    expect(storedCreds.passToken).toBe('pt_hc_2');
    expect(reqSpy).toHaveBeenCalledTimes(4);

    // Ensure phase 1 used sid=micloud
    const p1Call = reqSpy.mock.calls[1]?.[0];
    const p1Url = typeof p1Call === 'string' ? p1Call : p1Call?.url;
    expect(p1Url).toContain('sid=micloud');
  });
});
