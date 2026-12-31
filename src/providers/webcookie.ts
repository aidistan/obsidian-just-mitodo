import { requestUrl, type RequestUrlResponse } from 'obsidian';
import { extractCookieValue, mergeCookieString } from '../obsidian/credentials';
import type {
  CreateTodoInput,
  FetchChangesResult,
  RemoteTodoItem,
  UpdateTodoInput,
  WebCookieCredentials,
} from '../types';
import {
  exchangeXiaomiServiceToken,
  initXiaomiQrLogin,
  parseSetCookieHeaders,
  pollXiaomiQrLogin,
  WEB_UA,
  type QrLoginSession,
} from './auth';
import { safeJsonParsePreserveBigInts } from './framing';
import {
  AuthExpiredError,
  ProviderApiError,
  type TodoProvider,
} from './provider';
import {
  asNumber,
  asString,
  buildFlatTodoRecordEnvelope,
  parseRemoteTodoRecord,
  resolvePreservedCreateTime,
  type RawTodoEnvelope,
} from './record-codec';

const TODO_WEB_PATH = '/todo/v1/user/records';

function buildCookieStringFromMap(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export class WebCookieProvider implements TodoProvider {
  readonly id = 'webcookie';
  private refreshPromise: Promise<WebCookieCredentials | null> | null = null;

  constructor(
    private host: string,
    private readonly getCredentials: () => WebCookieCredentials | null,
    private readonly saveCredentials: (creds: WebCookieCredentials) => void,
    private readonly debugLog: (msg: string) => void = () => {},
  ) {}

  setHost(host: string): void {
    this.host = host.trim() || 'i.mi.com';
  }

  isAuthenticated(): boolean {
    return this.getCredentials() !== null;
  }

  /**
   * Step 1 of Web Cookie QR login (isolated sid=i.mi.com).
   */
  static async initQrLogin(
    existingDeviceId?: string,
    host = 'i.mi.com',
  ): Promise<QrLoginSession> {
    const cleanHost = host.trim() || 'i.mi.com';
    return initXiaomiQrLogin({
      sid: 'i.mi.com',
      ua: WEB_UA,
      existingDeviceId,
      devicePrefix: 'wb_',
      callback: `https://${cleanHost}/sts`,
    });
  }

  /**
   * Step 2 of Web Cookie QR login: long-poll and exchange i.mi.com cookies + XSRF token.
   */
  static async pollQrLogin(
    session: QrLoginSession,
  ): Promise<WebCookieCredentials> {
    const auth = await pollXiaomiQrLogin({
      session,
      ua: WEB_UA,
      requireXsrf: true,
    });

    const cookie = buildCookieStringFromMap(auth.cookies);
    const xsrfToken =
      auth.cookies['i.mi.com_ph'] || extractCookieValue(cookie, 'i.mi.com_ph');

    return {
      cookie,
      userId: auth.userId || auth.cUserId,
      serviceToken: auth.serviceToken,
      xsrfToken,
      deviceId: auth.deviceId,
      passToken: auth.passToken,
      userAgent: WEB_UA,
    };
  }

  private async trySilentRefresh(
    creds: WebCookieCredentials,
  ): Promise<WebCookieCredentials | null> {
    if (!creds.passToken || !creds.userId || !creds.deviceId) {
      return null;
    }
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    const run = (async (): Promise<WebCookieCredentials | null> => {
      try {
        this.debugLog(
          '[WebCookie] Attempting silent token refresh via passToken',
        );
        const cUserId = extractCookieValue(creds.cookie, 'cUserId');
        const refreshUa = creds.userAgent || WEB_UA;
        const refreshed = await exchangeXiaomiServiceToken({
          passToken: creds.passToken!,
          userId: creds.userId,
          cUserId: cUserId || undefined,
          deviceId: creds.deviceId!,
          sid: 'i.mi.com',
          ua: refreshUa,
        });

        const { merged } = mergeCookieString(creds.cookie, refreshed.cookies);
        const nextCreds: WebCookieCredentials = {
          cookie: merged || buildCookieStringFromMap(refreshed.cookies),
          userId: refreshed.userId || creds.userId,
          serviceToken: refreshed.serviceToken,
          xsrfToken:
            refreshed.cookies['i.mi.com_ph'] ||
            extractCookieValue(merged, 'i.mi.com_ph') ||
            creds.xsrfToken,
          deviceId: refreshed.deviceId,
          passToken: refreshed.passToken || creds.passToken,
          userAgent: refreshUa,
        };
        this.saveCredentials(nextCreds);
        this.debugLog('[WebCookie] Silent token refresh succeeded');
        return nextCreds;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.debugLog(`[WebCookie] Silent token refresh failed: ${msg}`);
        return null;
      } finally {
        this.refreshPromise = null;
      }
    })();

    this.refreshPromise = run;
    return run;
  }

  private captureRefreshedCookies(
    creds: WebCookieCredentials,
    headers: Record<string, string>,
  ): WebCookieCredentials {
    const setCookies = parseSetCookieHeaders(headers);
    if (Object.keys(setCookies).length === 0) return creds;

    const { merged, updatedKeys } = mergeCookieString(creds.cookie, setCookies);
    if (updatedKeys.length === 0) return creds;

    const nextCreds: WebCookieCredentials = {
      cookie: merged,
      userId:
        extractCookieValue(merged, 'userId') ||
        extractCookieValue(merged, 'cUserId') ||
        creds.userId,
      serviceToken:
        extractCookieValue(merged, 'serviceToken') || creds.serviceToken,
      xsrfToken: extractCookieValue(merged, 'i.mi.com_ph') || creds.xsrfToken,
      deviceId: creds.deviceId,
      passToken: creds.passToken,
      userAgent: creds.userAgent,
    };
    this.saveCredentials(nextCreds);
    this.debugLog(
      `[WebCookie] Captured refreshed Set-Cookie keys: ${updatedKeys.join(', ')}`,
    );
    return nextCreds;
  }

  private async request(
    method: 'GET' | 'POST',
    pathWithQuery: string,
    formParams?: Record<string, string>,
    allowRefresh = true,
  ): Promise<Record<string, unknown>> {
    const creds = this.getCredentials();
    if (!creds) {
      throw new AuthExpiredError('Missing Web Cookie credentials');
    }

    const origin = `https://${this.host}`;
    const headers: Record<string, string> = {
      Cookie: creds.cookie,
      Referer: `${origin}/note`,
      'User-Agent': creds.userAgent || WEB_UA,
      Accept: 'application/json, text/plain, */*',
    };

    let body: string | undefined;
    if (method === 'POST') {
      headers.Origin = origin;
      headers['Content-Type'] =
        'application/x-www-form-urlencoded; charset=UTF-8';
      if (creds.xsrfToken) {
        headers['X-XSRF-TOKEN'] = creds.xsrfToken;
      }
      const params = new URLSearchParams({
        ...(formParams ?? {}),
        serviceToken: creds.serviceToken,
      });
      body = params.toString();
    }

    const res: RequestUrlResponse = await requestUrl({
      url: `${origin}${pathWithQuery}`,
      method,
      headers,
      body,
      throw: false,
    });

    this.captureRefreshedCookies(creds, res.headers);
    this.debugLog(
      `[WebCookie] ${method} ${pathWithQuery} -> HTTP ${res.status}`,
    );

    if (res.status === 401 || res.status === 403 || res.status === 302) {
      if (allowRefresh) {
        const refreshed = await this.trySilentRefresh(creds);
        if (refreshed) {
          return this.request(method, pathWithQuery, formParams, false);
        }
      }
      throw new AuthExpiredError(`WebCookie HTTP ${res.status}`);
    }

    if (res.status < 200 || res.status >= 300) {
      throw new ProviderApiError(`WebCookie HTTP ${res.status}`, res.status);
    }

    const data = safeJsonParsePreserveBigInts(res.text);
    const code = asNumber(data.code, -1);
    const resultOk = asString(data.result).toLowerCase() === 'ok';
    if (code === 401 || code === 403) {
      if (allowRefresh) {
        const refreshed = await this.trySilentRefresh(creds);
        if (refreshed) {
          return this.request(method, pathWithQuery, formParams, false);
        }
      }
      throw new AuthExpiredError(`WebCookie API code ${code}`);
    }
    if (code !== 0 && !resultOk) {
      const desc = asString(data.description || data.reason || 'Unknown error');
      this.debugLog(
        `[WebCookie] ${method} ${pathWithQuery} -> API error code=${code} result=${asString(data.result)} desc=${desc}`,
      );
      throw new ProviderApiError(
        `WebCookie API error ${code}: ${desc}`,
        res.status,
        code,
      );
    }

    return data;
  }

  async fetchChanges(syncTag?: string | null): Promise<FetchChangesResult> {
    const items: RemoteTodoItem[] = [];
    const deletedIds: string[] = [];
    let currentToken = syncTag || '';
    const isFullSync = !currentToken;
    let nextSyncTag: string | null = syncTag ?? null;

    for (let page = 0; page < 20; page++) {
      const qs = new URLSearchParams({
        ts: String(Date.now()),
        limit: '200',
      });
      if (currentToken) {
        qs.set('syncToken', currentToken);
      }

      const data = await this.request('GET', `${TODO_WEB_PATH}?${qs.toString()}`);
      const payload =
        data.data && typeof data.data === 'object'
          ? (data.data as Record<string, unknown>)
          : {};
      const records = Array.isArray(payload.records)
        ? (payload.records as RawTodoEnvelope[])
        : [];

      let skippedCount = 0;
      for (const raw of records) {
        const parsed = parseRemoteTodoRecord(raw);
        if (!parsed) {
          skippedCount += 1;
          this.debugLog(
            `[WebCookie] Skipped record id=${String(raw.id ?? '')} type=${String(raw.type ?? '')} status=${String(raw.status ?? '')}`,
          );
          continue;
        }
        if (parsed.deleted) {
          deletedIds.push(parsed.id);
        } else {
          items.push(parsed);
        }
      }

      this.debugLog(
        `[WebCookie] fetchChanges page=${page} isFullSync=${String(isFullSync)} raw=${records.length} active=${items.length} deleted=${deletedIds.length} skipped=${skippedCount} hasMore=${String(payload.hasMore)}`,
      );

      const rawNextToken = payload.syncToken;
      const serializedToken =
        rawNextToken === undefined || rawNextToken === null
          ? null
          : typeof rawNextToken === 'string'
            ? rawNextToken
            : JSON.stringify(rawNextToken);

      if (serializedToken) {
        nextSyncTag = serializedToken;
      }

      const hasMore =
        payload.hasMore === true ||
        (records.length >= 200 &&
          serializedToken !== null &&
          serializedToken !== currentToken);

      if (!hasMore || !serializedToken) {
        break;
      }
      currentToken = serializedToken;
    }

    return {
      items,
      deletedIds,
      nextSyncTag,
      isFullSync,
    };
  }

  async createTodo(input: CreateTodoInput): Promise<RemoteTodoItem> {
    const envelope = buildFlatTodoRecordEnvelope(input);
    const data = await this.request('POST', TODO_WEB_PATH, {
      record: JSON.stringify(envelope),
    });

    const payload =
      data.data && typeof data.data === 'object'
        ? (data.data as Record<string, unknown>)
        : {};
    const rec = payload.record as RawTodoEnvelope | undefined;
    if (!rec) {
      throw new ProviderApiError('WebCookie create todo returned empty record');
    }

    const parsed = parseRemoteTodoRecord(rec);
    if (!parsed) {
      throw new ProviderApiError(
        'WebCookie create todo returned record without id',
      );
    }

    return {
      ...parsed,
      title: parsed.title || input.title,
      completed: input.completed,
      dueAt: input.dueAt,
      recurrence: input.recurrence,
      createdAt: resolvePreservedCreateTime(
        rec,
        undefined,
        input.createdAt,
        parsed.createdAt,
      ),
      subtasks: input.subtasks,
      notes: input.notes,
    };
  }

  async updateTodo(input: UpdateTodoInput): Promise<RemoteTodoItem> {
    const envelope = buildFlatTodoRecordEnvelope(input, input.rawEntity);
    const updatePath = `${TODO_WEB_PATH}/${encodeURIComponent(input.id)}/update`;
    const serializedRecord = JSON.stringify(envelope);

    let data = await this.request('POST', updatePath, {
      previousETag: input.tag,
      record: serializedRecord,
    });

    let payload =
      data.data && typeof data.data === 'object'
        ? (data.data as Record<string, unknown>)
        : {};

    if (payload.conflictType === 'eTag') {
      const conflictRec = payload.conflictRecord as RawTodoEnvelope | undefined;
      const latestETag = conflictRec?.eTag
        ? String(conflictRec.eTag)
        : conflictRec?.tag
          ? String(conflictRec.tag)
          : '';
      if (latestETag && latestETag !== input.tag) {
        this.debugLog(
          `[WebCookie] eTag conflict on update id=${input.id}; retrying with latest eTag`,
        );
        data = await this.request('POST', updatePath, {
          previousETag: latestETag,
          record: serializedRecord,
        });
        payload =
          data.data && typeof data.data === 'object'
            ? (data.data as Record<string, unknown>)
            : {};
      }
    }

    const rec = payload.record as RawTodoEnvelope | undefined;
    const nextTag = rec?.eTag
      ? String(rec.eTag)
      : rec?.tag
        ? String(rec.tag)
        : input.tag;

    return {
      id: input.id,
      tag: nextTag,
      title: input.title,
      completed: input.completed,
      completedAt: input.completed ? Date.now() : null,
      dueAt: input.dueAt,
      firstRemindAt: input.dueAt,
      recurrence: input.recurrence,
      createdAt: resolvePreservedCreateTime(
        rec,
        input.rawEntity,
        input.createdAt,
      ),
      updatedAt: Date.now(),
      subtasks: input.subtasks,
      notes: input.notes,
      rawEntity: input.rawEntity,
    };
  }

  async deleteTodo(id: string, tag: string): Promise<void> {
    const deletePath = `${TODO_WEB_PATH}/${encodeURIComponent(id)}/delete`;
    const data = await this.request('POST', deletePath, { prevETag: tag });
    const payload =
      data.data && typeof data.data === 'object'
        ? (data.data as Record<string, unknown>)
        : {};
    if (payload.conflictType === 'eTag') {
      const conflictRec = payload.conflictRecord as RawTodoEnvelope | undefined;
      const latestETag = conflictRec?.eTag
        ? String(conflictRec.eTag)
        : conflictRec?.tag
          ? String(conflictRec.tag)
          : '';
      if (latestETag && latestETag !== tag) {
        this.debugLog(
          `[WebCookie] eTag conflict on delete id=${id}; retrying with latest eTag`,
        );
        await this.request('POST', deletePath, { prevETag: latestETag });
      }
    }
  }
}
