import * as obsidian from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aesCbcDecryptBase64,
  aesCbcEncryptBase64,
  bytesToBase64,
} from '../../../src/providers/crypto';
import { HyperConnectProvider } from '../../../src/providers/hyperconnect';
import {
  AuthExpiredError,
  ProviderApiError,
} from '../../../src/providers/provider';
import type { HyperConnectCredentials } from '../../../src/types';

const SSECURITY = bytesToBase64(
  new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
);

function makeCreds(
  overrides: Partial<HyperConnectCredentials> = {},
): HyperConnectCredentials {
  return {
    userId: '20002',
    cUserId: 'c_20002',
    serviceToken: 'hc_tok_1',
    ssecurity: SSECURITY,
    deviceId: 'pc_0123456789abcdef0123456789abcdef',
    userAgent: 'APP/Just MiTodo APPV/0.2.0 Chrome/144.0.7559.111',
    ...overrides,
  };
}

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

describe('providers/hyperconnect', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('handles multi-hop redirectHost persistence, hex-framed encrypted responses, snowflake BigInts, and localStatus=2', async () => {
    const redirectedHosts: string[] = [];
    const encryptedPayload = await aesCbcEncryptBase64(
      '{"code":0,"data":{"syncToken":"st-2","hasMore":false,"records":[' +
        '{"id":6380123456789012345,"eTag":7777123456789012345,"status":"normal","type":"entity","contentJson":{"content":"有效大整数任务","localStatus":2,"isFinish":0,"createTime":1700000000000}},' +
        '{"id":6380123456789012346,"eTag":7777123456789012346,"status":"deleted","type":"entity","contentJson":{"content":"远端已删"}}' +
        ']}}',
      SSECURITY,
    );
    const split = Math.floor(encryptedPayload.length / 2);
    const c1 = encryptedPayload.slice(0, split);
    const c2 = encryptedPayload.slice(split);
    const framed = `${c1.length.toString(16)}\r\n${c1}\r\n${c2.length.toString(16)}\r\n${c2}\r\n0`;

    const reqSpy = vi
      .spyOn(obsidian, 'requestUrl')
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:{"code":0,"data":{"redirectHost":"https://cn.noteapi.micloud.xiaomi.net"}}',
        ),
      )
      .mockResolvedValueOnce(makeResponse(200, framed));

    const provider = new HyperConnectProvider(
      'noteapi.micloud.xiaomi.net',
      () => makeCreds(),
      () => {},
      undefined,
      (host) => redirectedHosts.push(host),
    );

    const res = await provider.fetchChanges();
    expect(redirectedHosts).toEqual(['cn.noteapi.micloud.xiaomi.net']);
    expect(res.nextSyncTag).toBe('st-2');
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.id).toBe('6380123456789012345');
    expect(res.items[0]?.tag).toBe('7777123456789012345');
    expect(res.items[0]?.title).toBe('有效大整数任务');
    expect(res.deletedIds).toEqual(['6380123456789012346']);

    const secondCall = reqSpy.mock.calls[1]?.[0];
    const secondUrl = typeof secondCall === 'string' ? secondCall : secondCall?.url;
    const secondHeaders =
      typeof secondCall === 'string' ? undefined : secondCall?.headers;
    expect(secondUrl).toContain('https://cn.noteapi.micloud.xiaomi.net/mic/todo/pc/v1/user/records');
    expect(secondHeaders?.['User-Agent']).toBe(
      'APP/Just MiTodo APPV/0.2.0 Chrome/144.0.7559.111',
    );
  });

  it('encrypts flat contentJson on createTodo, retries eTag conflict on updateTodo and deleteTodo', async () => {
    const reqSpy = vi
      .spyOn(obsidian, 'requestUrl')
      // 1. createTodo
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:{"code":0,"data":{"record":{"id":900000000000000001,"eTag":800000000000000001,"type":"entity"}}}',
        ),
      )
      // 2. updateTodo -> eTag conflict
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:{"code":0,"data":{"conflictType":"eTag","conflictRecord":{"id":900000000000000001,"eTag":"etag-latest"}}}',
        ),
      )
      // 3. updateTodo retry -> success
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:{"code":0,"data":{"record":{"id":900000000000000001,"eTag":"etag-final"}}}',
        ),
      )
      // 4. deleteTodo -> eTag conflict
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:{"code":0,"data":{"conflictType":"eTag","conflictRecord":{"id":900000000000000001,"eTag":"etag-del-latest"}}}',
        ),
      )
      // 5. deleteTodo retry -> success
      .mockResolvedValueOnce(makeResponse(200, '@json:{"code":0,"data":{}}'));

    const provider = new HyperConnectProvider(
      'noteapi.micloud.xiaomi.net',
      () => makeCreds(),
    );

    const created = await provider.createTodo({
      title: 'HyperConnect 新建',
      completed: false,
      dueAt: null,
      recurrence: 'daily',
      createdAt: 1_700_000_000_000,
      subtasks: [{ title: '子项', completed: false }],
      notes: [],
    });
    expect(created.id).toBe('900000000000000001');
    expect(created.tag).toBe('800000000000000001');
    expect(created.createdAt).toBe(1_700_000_000_000);

    // Decrypt the posted `record` parameter to confirm flat contentJson encryption
    const createCall = reqSpy.mock.calls[0]?.[0];
    const createBody =
      typeof createCall !== 'string' && typeof createCall?.body === 'string'
        ? createCall.body
        : '';
    const createParams = new URLSearchParams(createBody);
    const decryptedRecord = await aesCbcDecryptBase64(
      createParams.get('record') ?? '',
      SSECURITY,
    );
    const envelope = JSON.parse(decryptedRecord) as {
      type: string;
      contentJson: Record<string, unknown>;
    };
    expect(envelope.type).toBe('entity');
    expect(envelope.contentJson.remindRepeatType).toBe(1);
    expect(envelope.contentJson.listType).toBe(1);

    const updated = await provider.updateTodo({
      id: created.id,
      tag: 'stale-etag',
      title: 'HyperConnect 更新',
      completed: true,
      dueAt: null,
      recurrence: null,
      createdAt: 1_700_000_000_000,
      subtasks: [],
      notes: [],
    });
    expect(updated.tag).toBe('etag-final');

    await provider.deleteTodo(created.id, 'stale-del-etag');
    expect(reqSpy).toHaveBeenCalledTimes(5);
  });

  it('throws AuthExpiredError on API code 401/403 and ProviderApiError on non-zero business codes', async () => {
    vi.spyOn(obsidian, 'requestUrl')
      .mockResolvedValueOnce(
        makeResponse(200, '@json:{"code":401,"description":"expired"}'),
      )
      .mockResolvedValueOnce(
        makeResponse(200, '@json:{"code":50012,"reason":"quota exceeded"}'),
      );

    const provider = new HyperConnectProvider(
      'noteapi.micloud.xiaomi.net',
      () => makeCreds({ passToken: undefined }),
    );

    await expect(provider.fetchChanges()).rejects.toBeInstanceOf(
      AuthExpiredError,
    );
    await expect(provider.fetchChanges()).rejects.toBeInstanceOf(
      ProviderApiError,
    );
  });

  it('allows multi-level micloud.xiaomi.net redirectHost and rejects untrusted hosts', async () => {
    const redirected: string[] = [];
    const reqSpy = vi
      .spyOn(obsidian, 'requestUrl')
      .mockResolvedValueOnce(
        makeResponse(
          200,
          `@json:${JSON.stringify({
            code: 0,
            data: { redirectHost: 'https://g1.cn.noteapi.micloud.xiaomi.net/' },
          })}`,
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(
          200,
          `@json:${JSON.stringify({
            code: 0,
            data: { records: [], hasMore: false },
          })}`,
        ),
      );

    const provider = new HyperConnectProvider(
      'noteapi.micloud.xiaomi.net',
      () => makeCreds(),
      () => {},
      undefined,
      (h) => redirected.push(h),
    );
    await provider.fetchChanges();
    expect(redirected).toEqual(['g1.cn.noteapi.micloud.xiaomi.net']);

    for (const badHost of [
      'evil.example.com',
      'micloud.xiaomi.net.evil.com',
      'noteapi.micloud.xiaomi.net:8443',
      'user@noteapi.micloud.xiaomi.net',
      'noteapi.micloud.xiaomi.net/path',
    ]) {
      reqSpy.mockResolvedValueOnce(
        makeResponse(
          200,
          `@json:${JSON.stringify({
            code: 0,
            data: { redirectHost: badHost },
          })}`,
        ),
      );
      await expect(provider.fetchChanges()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ProviderApiError && err.retryable === false,
      );
    }
  });
});
