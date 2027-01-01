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
} from './record-codec';
import {
  createSingleFlightRefresh,
  executeDeleteWithETagRetry,
  executeUpdateWithETagRetry,
  mergeCreateTodoResult,
  paginateTodoChanges,
} from './shared';

const TODO_WEB_PATH = '/todo/v1/user/records';

function buildCookieStringFromMap(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export class WebCookieProvider implements TodoProvider {
  readonly id = 'webcookie';
  private readonly singleFlightRefresh =
    createSingleFlightRefresh<WebCookieCredentials | null>();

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

    return this.singleFlightRefresh(async () => {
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
      }
    });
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

    const latestCreds = this.captureRefreshedCookies(creds, res.headers);
    this.debugLog(
      `[WebCookie] ${method} ${pathWithQuery} -> HTTP ${res.status}`,
    );

    if (res.status === 401 || res.status === 403 || res.status === 302) {
      if (allowRefresh) {
        const refreshed = await this.trySilentRefresh(latestCreds);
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
        const refreshed = await this.trySilentRefresh(latestCreds);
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
    return paginateTodoChanges({
      providerLabel: 'WebCookie',
      pageSize: 200,
      syncTag,
      debugLog: this.debugLog,
      logSkipped: true,
      fetchPage: (token) => {
        const qs = new URLSearchParams({
          ts: String(Date.now()),
          limit: '200',
        });
        if (token) {
          qs.set('syncToken', token);
        }
        return this.request('GET', `${TODO_WEB_PATH}?${qs.toString()}`);
      },
    });
  }

  async createTodo(input: CreateTodoInput): Promise<RemoteTodoItem> {
    const envelope = buildFlatTodoRecordEnvelope(input);
    const data = await this.request('POST', TODO_WEB_PATH, {
      record: JSON.stringify(envelope),
    });
    return mergeCreateTodoResult(input, data, 'WebCookie');
  }

  async updateTodo(input: UpdateTodoInput): Promise<RemoteTodoItem> {
    const updatePath = `${TODO_WEB_PATH}/${encodeURIComponent(input.id)}/update`;
    return executeUpdateWithETagRetry({
      providerLabel: 'WebCookie',
      input,
      debugLog: this.debugLog,
      sendUpdate: (eTag, serializedRecord) =>
        this.request('POST', updatePath, {
          previousETag: eTag,
          record: serializedRecord,
        }),
    });
  }

  async deleteTodo(id: string, tag: string): Promise<void> {
    const deletePath = `${TODO_WEB_PATH}/${encodeURIComponent(id)}/delete`;
    return executeDeleteWithETagRetry({
      providerLabel: 'WebCookie',
      id,
      tag,
      debugLog: this.debugLog,
      sendDelete: (eTag) =>
        this.request('POST', deletePath, { prevETag: eTag }),
    });
  }
}
