import * as obsidian from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WebCookieProvider } from '../../../src/providers/webcookie';
import type { WebCookieCredentials } from '../../../src/types';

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

function makeWebCreds(
  overrides: Partial<WebCookieCredentials> = {},
): WebCookieCredentials {
  return {
    cookie: 'userId=10001; serviceToken=tok123; i.mi.com_ph=xsrf456',
    userId: '10001',
    serviceToken: 'tok123',
    xsrfToken: 'xsrf456',
    userAgent: 'APP/Just MiTodo APPV/0.2.0 Chrome/144.0.7559.111',
    ...overrides,
  };
}

describe('providers/webcookie', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('calls native /todo/v1/user/records endpoints for fetch, create, update (with eTag retry), and delete', async () => {
    let creds = makeWebCreds();
    const reqSpy = vi
      .spyOn(obsidian, 'requestUrl')
      // 1. fetchChanges (also returns Set-Cookie to verify refresh capture)
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: {
              syncToken: 'web-sync-1',
              hasMore: false,
              records: [
                {
                  id: '7001',
                  eTag: 'etag-1',
                  status: 'normal',
                  type: 'entity',
                  contentJson: {
                    content: '网页端待办',
                    isFinish: 0,
                    createTime: 1_700_000_000_000,
                    lastModifiedTime: 1_700_000_001_000,
                  },
                },
                {
                  id: '7002',
                  status: 'deleted',
                  type: 'entity',
                },
              ],
            },
          }),
          { 'set-cookie': 'i.mi.com_ph=xsrf-refreshed; Path=/' },
        ),
      )
      // 2. createTodo
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: {
              record: { id: '7003', eTag: 'etag-new', type: 'entity' },
            },
          }),
        ),
      )
      // 3. updateTodo -> eTag conflict
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: {
              conflictType: 'eTag',
              conflictRecord: { id: '7003', eTag: 'etag-server-latest' },
            },
          }),
        ),
      )
      // 4. updateTodo retry -> ok
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: {
              record: { id: '7003', eTag: 'etag-final' },
            },
          }),
        ),
      )
      // 5. deleteTodo -> eTag conflict
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: {
              conflictType: 'eTag',
              conflictRecord: { id: '7003', eTag: 'etag-del-latest' },
            },
          }),
        ),
      )
      // 6. deleteTodo retry -> ok
      .mockResolvedValueOnce(
        makeResponse(200, JSON.stringify({ result: 'ok', code: 0, data: {} })),
      );

    const provider = new WebCookieProvider(
      'i.mi.com',
      () => creds,
      (next) => {
        creds = next;
      },
    );

    const fetched = await provider.fetchChanges();
    expect(fetched.nextSyncTag).toBe('web-sync-1');
    expect(fetched.items).toHaveLength(1);
    expect(fetched.items[0]?.id).toBe('7001');
    expect(fetched.deletedIds).toEqual(['7002']);
    expect(creds.xsrfToken).toBe('xsrf-refreshed');

    const created = await provider.createTodo({
      title: '网页端新建',
      completed: false,
      dueAt: null,
      recurrence: 'weekly',
      createdAt: 1_700_000_000_000,
      subtasks: [],
      notes: ['备注'],
    });
    expect(created.id).toBe('7003');
    expect(created.tag).toBe('etag-new');
    expect(created.createdAt).toBe(1_700_000_000_000);

    const updated = await provider.updateTodo({
      id: '7003',
      tag: 'stale-etag',
      title: '网页端更新',
      completed: true,
      dueAt: null,
      recurrence: null,
      createdAt: 1_700_000_000_000,
      subtasks: [],
      notes: [],
    });
    expect(updated.tag).toBe('etag-final');
    expect(updated.createdAt).toBe(1_700_000_000_000);

    // Verify retry sent previousETag=etag-server-latest
    const retryUpdateCall = reqSpy.mock.calls[3]?.[0];
    const retryUpdateBody =
      typeof retryUpdateCall !== 'string' &&
      typeof retryUpdateCall?.body === 'string'
        ? retryUpdateCall.body
        : '';
    expect(new URLSearchParams(retryUpdateBody).get('previousETag')).toBe(
      'etag-server-latest',
    );

    await provider.deleteTodo('7003', 'stale-del');
    const retryDelCall = reqSpy.mock.calls[5]?.[0];
    const retryDelBody =
      typeof retryDelCall !== 'string' && typeof retryDelCall?.body === 'string'
        ? retryDelCall.body
        : '';
    expect(new URLSearchParams(retryDelBody).get('prevETag')).toBe(
      'etag-del-latest',
    );

    // Verify persisted UA was reused
    const firstCall = reqSpy.mock.calls[0]?.[0];
    const firstHeaders =
      typeof firstCall === 'string' ? undefined : firstCall?.headers;
    expect(firstHeaders?.['User-Agent']).toBe(
      'APP/Just MiTodo APPV/0.2.0 Chrome/144.0.7559.111',
    );
  });

  it('passes refreshed Set-Cookie credentials into same-response 401 silent refresh', async () => {
    let storedCreds: WebCookieCredentials = makeWebCreds({
      cookie: 'userId=12345; serviceToken=oldTok; i.mi.com_ph=oldPh',
      passToken: 'pt-123',
      deviceId: 'wb_deadbeef',
    });

    vi.spyOn(obsidian, 'requestUrl')
      // 1. Initial GET returns 401 with rotated Set-Cookie (new cUserId)
      .mockResolvedValueOnce(
        makeResponse(401, '', {
          'set-cookie': 'cUserId=freshCUser; Path=/',
        }),
      )
      // 2. serviceLogin silent refresh request
      .mockResolvedValueOnce(
        makeResponse(
          200,
          `&&&START&&&${JSON.stringify({
            code: 0,
            userId: '12345',
            cUserId: 'freshCUser',
            ssecurity: 'c2VjcmV0MTIzNDU2Nzg5MA==',
            nonce: '123456789012345678',
            location: 'https://i.mi.com/sts?ticket=ok',
          })}`,
        ),
      )
      // 3. sts callback
      .mockResolvedValueOnce(
        makeResponse(200, '', {
          'set-cookie': [
            'serviceToken=newTok; Path=/',
            'i.mi.com_ph=newPh; Path=/',
          ] as unknown as string,
        }),
      )
      // 4. Retried GET succeeds
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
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

    const res = await provider.fetchChanges();
    expect(res.items).toEqual([]);
    expect(storedCreds.cookie).toContain('cUserId=freshCUser');
    expect(storedCreds.serviceToken).toBe('newTok');
  });
});
