import { describe, expect, it, vi } from 'vitest';
import { ProviderApiError } from '../../../src/providers/provider';
import {
  createSingleFlightRefresh,
  executeDeleteWithETagRetry,
  executeUpdateWithETagRetry,
  mergeCreateTodoResult,
  paginateTodoChanges,
} from '../../../src/providers/shared';

describe('providers/shared', () => {
  it('throws non-retryable ProviderApiError when pagination hits maxPages with hasMore=true', async () => {
    const fetchPage = vi.fn(async (_token: string | undefined, page: number) => ({
      data: {
        records: [
          {
            id: String(1000 + page),
            eTag: String(2000 + page),
            type: 'entity',
            contentJson: { entity: { content: `Task ${page}`, isFinish: 0 } },
          },
        ],
        syncToken: `tok-${page + 1}`,
        hasMore: true,
      },
    }));

    await expect(
      paginateTodoChanges({
        providerLabel: 'TestProvider',
        pageSize: 100,
        maxPages: 3,
        fetchPage,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ProviderApiError && err.retryable === false,
    );
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it('merges createTodo result with input fields when response omits contentJson', () => {
    const created = mergeCreateTodoResult(
      {
        title: 'Local title',
        completed: true,
        dueAt: 1700000000000,
        recurrence: 'daily',
        createdAt: 1699999999000,
        subtasks: [{ title: 'Sub 1', completed: false }],
        notes: ['Note 1'],
      },
      {
        data: {
          record: {
            id: '123456789012345678',
            eTag: '987654321098765432',
            type: 'entity',
          },
        },
      },
      'TestProvider',
    );

    expect(created.id).toBe('123456789012345678');
    expect(created.tag).toBe('987654321098765432');
    expect(created.title).toBe('Local title');
    expect(created.completed).toBe(true);
    expect(created.createdAt).toBe(1699999999000);
    expect(created.subtasks).toEqual([{ title: 'Sub 1', completed: false }]);
    expect(created.notes).toEqual(['Note 1']);
  });

  it('merges conflictRecord.contentJson on eTag conflict retry and fails on persistent conflict', async () => {
    const sentRecords: string[] = [];
    const sendUpdate = vi
      .fn<(eTag: string, record: string) => Promise<Record<string, unknown>>>()
      .mockImplementationOnce(async (_eTag, record) => {
        sentRecords.push(record);
        return {
          data: {
            conflictType: 'eTag',
            conflictRecord: {
              id: '101',
              eTag: 'etag-2',
              contentJson: {
                entity: {
                  folderId: '999',
                  colorLabel: 3,
                  customSortId: 2048,
                },
              },
            },
          },
        };
      })
      .mockImplementationOnce(async (_eTag, record) => {
        sentRecords.push(record);
        return {
          data: {
            record: {
              id: '101',
              eTag: 'etag-3',
            },
          },
        };
      });

    const updated = await executeUpdateWithETagRetry({
      providerLabel: 'TestProvider',
      input: {
        id: '101',
        tag: 'etag-1',
        title: 'Updated title',
        completed: false,
        dueAt: null,
        recurrence: null,
        subtasks: [],
        notes: [],
      },
      sendUpdate,
    });

    expect(updated.tag).toBe('etag-3');
    expect(sendUpdate).toHaveBeenCalledTimes(2);
    const retryPayload = JSON.parse(sentRecords[1]!) as {
      contentJson: Record<string, unknown>;
    };
    expect(retryPayload.contentJson.folderId).toBe('999');
    expect(retryPayload.contentJson.colorLabel).toBe(3);
    expect(retryPayload.contentJson.customSortId).toBe(2048);

    const persistentConflict = vi
      .fn<(eTag: string, record: string) => Promise<Record<string, unknown>>>()
      .mockResolvedValueOnce({
        data: {
          conflictType: 'eTag',
          conflictRecord: { id: '101', eTag: 'etag-2' },
        },
      })
      .mockResolvedValueOnce({
        data: {
          conflictType: 'eTag',
          conflictRecord: { id: '101', eTag: 'etag-3' },
        },
      });

    await expect(
      executeUpdateWithETagRetry({
        providerLabel: 'TestProvider',
        input: {
          id: '101',
          tag: 'etag-1',
          title: 'Updated title',
          completed: false,
          dueAt: null,
          recurrence: null,
          subtasks: [],
          notes: [],
        },
        sendUpdate: persistentConflict,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ProviderApiError && err.retryable === false,
    );
  });

  it('rejects delete eTag conflict without newer eTag or when conflict persists', async () => {
    await expect(
      executeDeleteWithETagRetry({
        providerLabel: 'TestProvider',
        id: '101',
        tag: 'etag-1',
        sendDelete: async () => ({
          data: {
            conflictType: 'eTag',
            conflictRecord: { id: '101', eTag: 'etag-1' },
          },
        }),
      }),
    ).rejects.toBeInstanceOf(ProviderApiError);

    const sendDelete = vi
      .fn<(eTag: string) => Promise<Record<string, unknown>>>()
      .mockResolvedValueOnce({
        data: {
          conflictType: 'eTag',
          conflictRecord: { id: '101', eTag: 'etag-2' },
        },
      })
      .mockResolvedValueOnce({
        data: {
          conflictType: 'eTag',
          conflictRecord: { id: '101', eTag: 'etag-3' },
        },
      });

    await expect(
      executeDeleteWithETagRetry({
        providerLabel: 'TestProvider',
        id: '101',
        tag: 'etag-1',
        sendDelete,
      }),
    ).rejects.toBeInstanceOf(ProviderApiError);
  });

  it('deduplicates concurrent refresh calls with createSingleFlightRefresh', async () => {
    const singleFlight = createSingleFlightRefresh<string>();
    let runs = 0;
    const runner = async () => {
      runs += 1;
      await Promise.resolve();
      return `token-${runs}`;
    };

    const [a, b] = await Promise.all([
      singleFlight(runner),
      singleFlight(runner),
    ]);
    expect(a).toBe('token-1');
    expect(b).toBe('token-1');
    expect(runs).toBe(1);

    const c = await singleFlight(runner);
    expect(c).toBe('token-2');
    expect(runs).toBe(2);
  });
});
