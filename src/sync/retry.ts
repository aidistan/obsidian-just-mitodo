import { AuthExpiredError, ProviderApiError } from '../providers/provider';

export function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function isRetryableError(err: unknown): boolean {
  if (err instanceof AuthExpiredError) return false;
  if (err instanceof ProviderApiError) {
    if (err.retryable !== undefined) return err.retryable;
    if (err.httpStatus === 429) return true;
    if (err.httpStatus !== undefined && err.httpStatus >= 500) return true;
    return false;
  }
  if (
    err instanceof SyntaxError ||
    err instanceof RangeError ||
    err instanceof ReferenceError
  ) {
    return false;
  }
  return true;
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 2,
  baseDelayMs = 400,
  sleepFn: (ms: number) => Promise<void> = sleep,
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !isRetryableError(err)) {
        throw err;
      }
      attempt += 1;
      await sleepFn(baseDelayMs * Math.pow(2, attempt - 1));
    }
  }
}
