import { describe, expect, it, vi } from 'vitest';
import {
  AuthExpiredError,
  ProviderApiError,
} from '../../../src/providers/provider';
import { isRetryableError, withRetry } from '../../../src/sync/retry';

describe('sync/retry', () => {
  it('classifies retryable vs non-retryable errors accurately', () => {
    expect(isRetryableError(new AuthExpiredError('401'))).toBe(false);
    expect(isRetryableError(new ProviderApiError('bad request', 400))).toBe(
      false,
    );
    expect(isRetryableError(new ProviderApiError('rate limit', 429))).toBe(
      true,
    );
    expect(isRetryableError(new ProviderApiError('server error', 503))).toBe(
      true,
    );
    expect(isRetryableError(new ProviderApiError('protocol error'))).toBe(
      false,
    );
    expect(
      isRetryableError(
        new ProviderApiError('explicit retryable', undefined, undefined, true),
      ),
    ).toBe(true);
    expect(
      isRetryableError(
        new ProviderApiError('explicit non-retryable', 503, undefined, false),
      ),
    ).toBe(false);
    expect(isRetryableError(new SyntaxError('Unexpected token'))).toBe(false);
    expect(isRetryableError(new RangeError('Invalid range'))).toBe(false);
    expect(isRetryableError(new Error('ECONNRESET'))).toBe(true);
  });

  it('retries transient failures with exponential backoff and stops immediately on AuthExpiredError', async () => {
    const delays: number[] = [];
    const sleepFn = (ms: number) => {
      delays.push(ms);
      return Promise.resolve();
    };

    const flaky = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new ProviderApiError('502', 502))
      .mockRejectedValueOnce(new ProviderApiError('429', 429))
      .mockResolvedValueOnce('ok');

    await expect(withRetry(flaky, 2, 100, sleepFn)).resolves.toBe('ok');
    expect(flaky).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([100, 200]);

    const authFail = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(new AuthExpiredError('expired'));
    await expect(withRetry(authFail, 2, 100, sleepFn)).rejects.toBeInstanceOf(
      AuthExpiredError,
    );
    expect(authFail).toHaveBeenCalledTimes(1);
  });
});
