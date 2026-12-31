import * as obsidian from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractCookieValue,
  mergeCookieString,
  parseWebCookieCredentials,
} from '../../src/credentials';
import {
  buildFlatTodoRecordEnvelope,
  parseRemoteTodoRecord,
} from '../../src/providers/todo-record';
import { HyperConnectProvider } from '../../src/providers/hyperconnect';
import { WebCookieProvider } from '../../src/providers/webcookie';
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

describe('WebCookie credentials & native /todo/v1/user/records provider', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('parses raw Cookie header and merges refreshed Set-Cookie values', () => {
    const raw =
      'Cookie: userId=123456; serviceToken=tok_abc; i.mi.com_ph=ph_xyz';
    const creds = parseWebCookieCredentials(raw);
    expect(creds).not.toBeNull();
    expect(creds?.userId).toBe('123456');
    expect(creds?.serviceToken).toBe('tok_abc');
    expect(creds?.xsrfToken).toBe('ph_xyz');

    const { merged, updatedKeys } = mergeCookieString(creds!.cookie, {
      'i.mi.com_ph': 'ph_new',
      'i.mi.com_istrudev': 'true',
    });
    expect(updatedKeys).toEqual(['i.mi.com_ph', 'i.mi.com_istrudev']);
    expect(extractCookieValue(merged, 'i.mi.com_ph')).toBe('ph_new');
    expect(extractCookieValue(merged, 'i.mi.com_istrudev')).toBe('true');
  });

  it('rejects Cookie strings without serviceToken', () => {
    expect(parseWebCookieCredentials('userId=123; foo=bar')).toBeNull();
  });

  it('parses native todo record with JSON subTodoEntities, reminder, and recurrence', () => {
    const todo = parseRemoteTodoRecord({
      id: '14794080989544448',
      eTag: '14794081587298304',
      type: 'entity',
      status: 'normal',
      contentJson: {
        assets: [],
        entity: {
          content: JSON.stringify({
            title: '周末采购清单',
            isExpand: false,
            subTodoEntities: [
              { content: '买牛奶', isFinish: false },
              { content: '买鸡蛋', isFinish: true },
            ],
          }),
          plainText: '周末采购清单\n买牛奶\n买鸡蛋',
          isFinish: 0,
          remindType: 2,
          remindTime: 1798600000000,
          firstRemindTime: 1798600000000,
          remindRepeatType: 2,
          createTime: 1798596523102,
          lastModifiedTime: 1798596524000,
          audioFileSize: 0,
        },
      },
    });

    expect(todo).not.toBeNull();
    expect(todo?.id).toBe('14794080989544448');
    expect(todo?.tag).toBe('14794081587298304');
    expect(todo?.title).toBe('周末采购清单');
    expect(todo?.completed).toBe(false);
    expect(todo?.dueAt).toBe(1798600000000);
    expect(todo?.recurrence).toBe('weekly');
    expect(todo?.subtasks).toEqual([
      { id: undefined, title: '买牛奶', completed: false },
      { id: undefined, title: '买鸡蛋', completed: true },
    ]);
  });

  it('does not treat status=normal with localStatus=2 as deleted', () => {
    const todo = parseRemoteTodoRecord({
      id: '14794080989544449',
      eTag: '14794081587298305',
      type: 'entity',
      status: 'normal',
      contentJson: {
        assets: [],
        entity: {
          content: '手机端已同步待办',
          plainText: '手机端已同步待办',
          isFinish: 0,
          localStatus: 2,
          hideType: 0,
          createTime: 1798596523102,
          lastModifiedTime: 1798596524000,
        },
      },
    });
    expect(todo).not.toBeNull();
    expect(todo?.deleted).toBe(false);
    expect(todo?.title).toBe('手机端已同步待办');
  });

  it('skips folder metadata records (id=0 / type=folder)', () => {
    expect(
      parseRemoteTodoRecord({
        id: '0',
        eTag: '0',
        type: 'folder',
        status: 'normal',
        contentJson: { folder: { syncId: 0 } },
      }),
    ).toBeNull();
  });

  it('builds flat todo envelope with structured subTodoEntities when subtasks exist', () => {
    const envelope = buildFlatTodoRecordEnvelope({
      title: '出差准备',
      completed: false,
      dueAt: 1798600000000,
      recurrence: 'daily',
      subtasks: [
        { title: '身份证', completed: true },
        { title: '充电器', completed: false },
      ],
      notes: ['提前 1 小时出发'],
    });

    const contentJson = envelope.contentJson as Record<string, unknown>;
    expect(envelope.type).toBe('entity');
    expect(contentJson.listType).toBe(1);
    expect(contentJson.remindType).toBe(2);
    expect(contentJson.remindTime).toBe(1798600000000);
    expect(contentJson.remindRepeatType).toBe(1);

    const parsedContent = JSON.parse(String(contentJson.content)) as {
      title: string;
      subTodoEntities: Array<{ content: string; isFinish: boolean }>;
    };
    expect(parsedContent.title).toBe('出差准备\n提前 1 小时出发');
    expect(parsedContent.subTodoEntities).toEqual([
      { content: '身份证', isFinish: true },
      { content: '充电器', isFinish: false },
    ]);
  });

  it('calls native /todo/v1/user/records endpoints for fetch, create, update, and delete', async () => {
    const creds: WebCookieCredentials = {
      cookie: 'userId=10001; serviceToken=st_web; i.mi.com_ph=xsrf_web',
      userId: '10001',
      serviceToken: 'st_web',
      xsrfToken: 'xsrf_web',
    };

    const reqSpy = vi
      .spyOn(obsidian, 'requestUrl')
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: {
              hasMore: false,
              syncToken: { watermark: 'w1' },
              records: [
                {
                  id: '9001',
                  eTag: 'e1',
                  type: 'entity',
                  status: 'normal',
                  contentJson: {
                    assets: [],
                    entity: {
                      content: '原生待办条目',
                      plainText: '原生待办条目',
                      isFinish: 0,
                      createTime: 1700000000000,
                      lastModifiedTime: 1700000000000,
                    },
                  },
                },
              ],
            },
          }),
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: {
              record: {
                id: '9002',
                eTag: 'e2',
                type: 'entity',
                status: 'normal',
                contentJson: { assets: [], entity: { content: '新建' } },
              },
            },
          }),
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: { record: { id: '9002', eTag: 'e3', status: 'normal' } },
          }),
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: { record: { id: '9002', eTag: 'e4', status: 'deleted' } },
          }),
        ),
      );

    const provider = new WebCookieProvider(
      'i.mi.com',
      () => creds,
      () => {},
    );

    const fetched = await provider.fetchChanges();
    expect(fetched.items).toHaveLength(1);
    expect(fetched.items[0]?.title).toBe('原生待办条目');
    expect(fetched.nextSyncTag).toBe(JSON.stringify({ watermark: 'w1' }));

    const created = await provider.createTodo({
      title: '新建',
      completed: false,
      dueAt: null,
      recurrence: null,
      subtasks: [],
      notes: [],
    });
    expect(created.id).toBe('9002');
    expect(created.tag).toBe('e2');

    const updated = await provider.updateTodo({
      id: '9002',
      tag: 'e2',
      title: '已更新',
      completed: true,
      dueAt: null,
      recurrence: null,
      subtasks: [],
      notes: [],
    });
    expect(updated.tag).toBe('e3');

    await provider.deleteTodo('9002', 'e3');

    const urls = reqSpy.mock.calls.map((c) =>
      typeof c[0] === 'string' ? c[0] : c[0]?.url,
    );
    expect(urls[0]).toContain('https://i.mi.com/todo/v1/user/records?');
    expect(urls[1]).toBe('https://i.mi.com/todo/v1/user/records');
    expect(urls[2]).toBe('https://i.mi.com/todo/v1/user/records/9002/update');
    expect(urls[3]).toBe('https://i.mi.com/todo/v1/user/records/9002/delete');

    const updateReq = reqSpy.mock.calls[2]?.[0];
    const deleteReq = reqSpy.mock.calls[3]?.[0];
    const updateBody =
      typeof updateReq === 'object' && typeof updateReq.body === 'string'
        ? updateReq.body
        : '';
    const deleteBody =
      typeof deleteReq === 'object' && typeof deleteReq.body === 'string'
        ? deleteReq.body
        : '';
    expect(new URLSearchParams(updateBody).get('previousETag')).toBe('e2');
    expect(new URLSearchParams(deleteBody).get('prevETag')).toBe('e3');
  });

  it('preserves createdAt in buildFlatTodoRecordEnvelope and provider create/update responses', async () => {
    const historicalTs = 1736467200000;
    const entityTs = 1735689600000;

    // 1. buildFlatTodoRecordEnvelope priority: existingEntity.createTime > input.createdAt > now
    const envFromInput = buildFlatTodoRecordEnvelope({
      title: 'Keep input createdAt',
      completed: false,
      dueAt: null,
      recurrence: null,
      createdAt: historicalTs,
      subtasks: [],
      notes: [],
    });
    expect(
      (envFromInput.contentJson as Record<string, unknown>).createTime,
    ).toBe(historicalTs);

    const envFromEntity = buildFlatTodoRecordEnvelope(
      {
        title: 'Keep entity createTime',
        completed: false,
        dueAt: null,
        recurrence: null,
        createdAt: historicalTs,
        subtasks: [],
        notes: [],
      },
      { createTime: entityTs },
    );
    expect(
      (envFromEntity.contentJson as Record<string, unknown>).createTime,
    ).toBe(entityTs);

    const envZeroEntity = buildFlatTodoRecordEnvelope(
      {
        title: 'Fallback when entity createTime is 0',
        completed: false,
        dueAt: null,
        recurrence: null,
        createdAt: historicalTs,
        subtasks: [],
        notes: [],
      },
      { createTime: 0 },
    );
    expect(
      (envZeroEntity.contentJson as Record<string, unknown>).createTime,
    ).toBe(historicalTs);

    // 2. WebCookieProvider preserves createdAt in request payload & returned item
    const webCreds: WebCookieCredentials = {
      cookie: 'userId=10001; serviceToken=st_web; i.mi.com_ph=xsrf_web',
      userId: '10001',
      serviceToken: 'st_web',
      xsrfToken: 'xsrf_web',
    };
    const reqSpy = vi
      .spyOn(obsidian, 'requestUrl')
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: { record: { id: '9100', eTag: 'e1', status: 'normal' } },
          }),
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: { record: { id: '9100', eTag: 'e2', status: 'normal' } },
          }),
        ),
      );

    const webProvider = new WebCookieProvider(
      'i.mi.com',
      () => webCreds,
      () => {},
    );
    const webCreated = await webProvider.createTodo({
      title: 'Web created with date',
      completed: false,
      dueAt: null,
      recurrence: null,
      createdAt: historicalTs,
      subtasks: [],
      notes: [],
    });
    expect(webCreated.createdAt).toBe(historicalTs);

    const webUpdated = await webProvider.updateTodo({
      id: '9100',
      tag: 'e1',
      title: 'Web updated without rawEntity',
      completed: false,
      dueAt: null,
      recurrence: null,
      createdAt: historicalTs,
      subtasks: [],
      notes: [],
    });
    expect(webUpdated.createdAt).toBe(historicalTs);

    const updateReq = reqSpy.mock.calls[1]?.[0];
    const updateBody =
      typeof updateReq === 'object' && typeof updateReq.body === 'string'
        ? updateReq.body
        : '';
    const sentRecord = JSON.parse(
      new URLSearchParams(updateBody).get('record') ?? '{}',
    ) as { contentJson?: { createTime?: number } };
    expect(sentRecord.contentJson?.createTime).toBe(historicalTs);

    // 3. HyperConnectProvider preserves createdAt in create/update responses
    const hcCreds: HyperConnectCredentials = {
      userId: '10001',
      cUserId: 'c10001',
      serviceToken: 'st_hc',
      ssecurity: 'MDEyMzQ1Njc4OWFiY2RlZg==',
      deviceId: 'pc_test',
    };
    reqSpy
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:' +
            JSON.stringify({
              code: 0,
              data: { record: { id: '9200', eTag: 'hc1', status: 'normal' } },
            }),
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:' +
            JSON.stringify({
              code: 0,
              data: { record: { id: '9200', eTag: 'hc2', status: 'normal' } },
            }),
        ),
      );

    const hcProvider = new HyperConnectProvider(
      'noteapi.micloud.xiaomi.net',
      () => hcCreds,
    );
    const hcCreated = await hcProvider.createTodo({
      title: 'HC created with date',
      completed: false,
      dueAt: null,
      recurrence: null,
      createdAt: historicalTs,
      subtasks: [],
      notes: [],
    });
    expect(hcCreated.createdAt).toBe(historicalTs);

    const hcUpdated = await hcProvider.updateTodo({
      id: '9200',
      tag: 'hc1',
      title: 'HC updated without rawEntity',
      completed: false,
      dueAt: null,
      recurrence: null,
      createdAt: historicalTs,
      subtasks: [],
      notes: [],
    });
    expect(hcUpdated.createdAt).toBe(historicalTs);
  });

  it('reuses persisted creds.userAgent in WebCookieProvider and HyperConnectProvider business requests', async () => {
    const customWebUa = 'APP/Just MiTodo APPV/0.0.1-custom Chrome/144.0.7559.111';
    const customHcUa = 'APP/Just MiTodo APPV/0.0.2-custom Chrome/144.0.7559.111';

    const reqSpy = vi
      .spyOn(obsidian, 'requestUrl')
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({
            result: 'ok',
            code: 0,
            data: { records: [], hasMore: false },
          }),
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:' +
            JSON.stringify({
              code: 0,
              data: { records: [], hasMore: false },
            }),
        ),
      );

    const webProvider = new WebCookieProvider(
      'i.mi.com',
      () => ({
        cookie: 'userId=1; serviceToken=tok; i.mi.com_ph=ph1',
        userId: '1',
        serviceToken: 'tok',
        xsrfToken: 'ph1',
        userAgent: customWebUa,
      }),
      () => {},
    );
    await webProvider.fetchChanges();

    const hcProvider = new HyperConnectProvider(
      'noteapi.micloud.xiaomi.net',
      () => ({
        userId: '1',
        cUserId: 'c1',
        serviceToken: 'hc-tok',
        ssecurity: btoa('0123456789abcdef'),
        deviceId: 'pc_123',
        userAgent: customHcUa,
      }),
    );
    await hcProvider.fetchChanges();

    const webReq = reqSpy.mock.calls[0]?.[0];
    const hcReq = reqSpy.mock.calls[1]?.[0];
    expect(typeof webReq === 'object' ? webReq.headers?.['User-Agent'] : '').toBe(
      customWebUa,
    );
    expect(typeof hcReq === 'object' ? hcReq.headers?.['User-Agent'] : '').toBe(
      customHcUa,
    );
  });

  it('handles redirectHost persistence and eTag conflict retries in HyperConnectProvider', async () => {
    const redirectedHosts: string[] = [];
    const reqSpy = vi
      .spyOn(obsidian, 'requestUrl')
      // 1. fetchChanges -> redirectHost -> 2. redirected success
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:' +
            JSON.stringify({
              code: 0,
              data: { redirectHost: 'https://cn.noteapi.micloud.xiaomi.net' },
            }),
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:' +
            JSON.stringify({
              code: 0,
              data: { records: [], hasMore: false },
            }),
        ),
      )
      // 3. updateTodo -> eTag conflict -> 4. retry success
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:' +
            JSON.stringify({
              code: 0,
              data: {
                conflictType: 'eTag',
                conflictRecord: { id: '501', eTag: 'etag-latest' },
              },
            }),
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:' +
            JSON.stringify({
              code: 0,
              data: { record: { id: '501', eTag: 'etag-after-update' } },
            }),
        ),
      )
      // 5. deleteTodo -> eTag conflict -> 6. retry success
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '@json:' +
            JSON.stringify({
              code: 0,
              data: {
                conflictType: 'eTag',
                conflictRecord: { id: '501', eTag: 'etag-del-latest' },
              },
            }),
        ),
      )
      .mockResolvedValueOnce(
        makeResponse(200, '@json:' + JSON.stringify({ code: 0, data: {} })),
      );

    const hcProvider = new HyperConnectProvider(
      'noteapi.micloud.xiaomi.net',
      () => ({
        userId: '1',
        cUserId: 'c1',
        serviceToken: 'hc-tok',
        ssecurity: btoa('0123456789abcdef'),
        deviceId: 'pc_123',
      }),
      () => {},
      undefined,
      (newHost) => redirectedHosts.push(newHost),
    );

    await hcProvider.fetchChanges();
    expect(redirectedHosts).toEqual(['cn.noteapi.micloud.xiaomi.net']);
    const secondUrl =
      typeof reqSpy.mock.calls[1]?.[0] === 'object'
        ? reqSpy.mock.calls[1][0].url
        : '';
    expect(secondUrl).toContain('https://cn.noteapi.micloud.xiaomi.net/');

    const updated = await hcProvider.updateTodo({
      id: '501',
      tag: 'etag-stale',
      title: 'Retry update',
      completed: false,
      dueAt: null,
      recurrence: null,
      subtasks: [],
      notes: [],
    });
    expect(updated.tag).toBe('etag-after-update');

    await hcProvider.deleteTodo('501', 'etag-del-stale');
    expect(reqSpy).toHaveBeenCalledTimes(6);
  });
});
