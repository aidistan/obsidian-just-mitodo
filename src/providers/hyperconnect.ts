import { requestUrl, type RequestUrlResponse } from 'obsidian';
import type {
  CreateTodoInput,
  FetchChangesResult,
  HyperConnectCredentials,
  RemoteTodoItem,
  UpdateTodoInput,
} from '../types';
import {
  exchangeXiaomiServiceToken,
  HYPERCONNECT_UA,
  initXiaomiQrLogin,
  pollXiaomiQrLogin,
  type QrLoginSession,
} from './auth';
import { aesCbcEncryptBase64, signHyperConnect } from './crypto';
import { decodeHyperConnectBody } from './framing';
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

export type { QrLoginSession };

const TODO_PC_PATH = '/mic/todo/pc/v1/user/records';
const ALLOWED_REDIRECT_HOST_RE = /^(?:[a-z0-9-]+\.)+micloud\.xiaomi\.net$/i;

function validateRedirectHost(rawHost: string): string {
  const nextHost = rawHost.replace(/^https?:\/\//i, '').replace(/\/+$/, '').trim();
  if (
    !nextHost ||
    /[/:@]/.test(nextHost) ||
    !ALLOWED_REDIRECT_HOST_RE.test(nextHost)
  ) {
    throw new ProviderApiError(
      `Rejected untrusted HyperConnect redirectHost: ${rawHost}`,
      undefined,
      undefined,
      false,
    );
  }
  return nextHost;
}

export class HyperConnectProvider implements TodoProvider {
  readonly id = 'hyperconnect';
  private requestCount = 0;
  private readonly singleFlightRefresh =
    createSingleFlightRefresh<HyperConnectCredentials | null>();

  constructor(
    private host: string,
    private getCredentials: () => HyperConnectCredentials | null,
    private debugLog: (msg: string) => void = () => {},
    private saveCredentials?: (creds: HyperConnectCredentials) => void,
    private onHostRedirect?: (newHost: string) => void,
  ) {}

  setHost(host: string): void {
    this.host = host.trim() || 'noteapi.micloud.xiaomi.net';
  }

  isAuthenticated(): boolean {
    return this.getCredentials() !== null;
  }

  private buildCookieHeader(creds: HyperConnectCredentials): string {
    const parts = [`serviceToken=${creds.serviceToken}`];
    if (creds.cUserId) parts.push(`cUserId=${creds.cUserId}`);
    if (creds.userId) parts.push(`userId=${creds.userId}`);
    return parts.join('; ');
  }

  private async trySilentRefresh(
    creds: HyperConnectCredentials,
  ): Promise<HyperConnectCredentials | null> {
    if (!creds.passToken || !creds.userId || !creds.deviceId) {
      return null;
    }

    return this.singleFlightRefresh(async () => {
      try {
        this.debugLog(
          '[HyperConnect] Attempting silent token refresh via passToken',
        );
        const refreshUa = creds.userAgent || HYPERCONNECT_UA;
        const refreshed = await exchangeXiaomiServiceToken({
          passToken: creds.passToken!,
          userId: creds.userId,
          cUserId: creds.cUserId,
          deviceId: creds.deviceId,
          sid: 'micloud',
          ua: refreshUa,
          passUa: 'pc',
        });
        const nextCreds: HyperConnectCredentials = {
          userId: refreshed.userId || creds.userId,
          cUserId: refreshed.cUserId || creds.cUserId,
          serviceToken: refreshed.serviceToken,
          ssecurity: refreshed.ssecurity || creds.ssecurity,
          deviceId: refreshed.deviceId,
          passToken: refreshed.passToken || creds.passToken,
          userAgent: refreshUa,
        };
        this.saveCredentials?.(nextCreds);
        this.debugLog('[HyperConnect] Silent token refresh succeeded');
        return nextCreds;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.debugLog(`[HyperConnect] Silent token refresh failed: ${msg}`);
        return null;
      }
    });
  }

  private async request(
    method: 'GET' | 'POST',
    reqPath: string,
    params: Record<string, string | undefined> = {},
    allowRefresh = true,
  ): Promise<Record<string, unknown>> {
    const creds = this.getCredentials();
    if (!creds) {
      throw new AuthExpiredError('Missing HyperConnect credentials');
    }

    let currentHost = this.host;
    for (let hop = 0; hop < 5; hop++) {
      this.requestCount += 1;
      const signedParams: Record<string, string> = {
        _apkversion: '4.3.5',
        _apkversioncode: '43005',
        _backend: 'false',
        _delta: '0',
        _count: String(this.requestCount),
      };

      for (const [k, v] of Object.entries(params)) {
        if (v === undefined || v === '') continue;
        signedParams[k] = k.startsWith('_')
          ? v
          : await aesCbcEncryptBase64(v, creds.ssecurity);
      }

      signedParams.signature = await signHyperConnect(
        method,
        reqPath,
        signedParams,
        creds.ssecurity,
      );

      const encoded = Object.entries(signedParams)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join('&');

      const headers: Record<string, string> = {
        Cookie: this.buildCookieHeader(creds),
        'User-Agent': creds.userAgent || HYPERCONNECT_UA,
        'X-XIAOMI-SUPPORT-REDIRECT': 'true',
        Accept: '*/*',
      };

      const url =
        method === 'GET'
          ? `https://${currentHost}${reqPath}?${encoded}`
          : `https://${currentHost}${reqPath}`;

      if (method === 'POST') {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }

      const res: RequestUrlResponse = await requestUrl({
        url,
        method,
        headers,
        body: method === 'POST' ? encoded : undefined,
        throw: false,
      });

      this.debugLog(
        `[HyperConnect] ${method} ${reqPath} (host=${currentHost}) -> HTTP ${res.status}`,
      );

      if (res.status === 401 || res.status === 403) {
        if (allowRefresh) {
          const refreshed = await this.trySilentRefresh(creds);
          if (refreshed) {
            return this.request(method, reqPath, params, false);
          }
        }
        throw new AuthExpiredError(`HTTP ${res.status}`);
      }

      if (res.status < 200 || res.status >= 300) {
        throw new ProviderApiError(
          `HyperConnect HTTP ${res.status}`,
          res.status,
        );
      }

      const data = await decodeHyperConnectBody(res.text, creds.ssecurity);
      const innerData =
        data.data && typeof data.data === 'object'
          ? (data.data as Record<string, unknown>)
          : undefined;
      const redirectHost =
        (typeof innerData?.redirectHost === 'string'
          ? innerData.redirectHost
          : '') ||
        (typeof data.redirectHost === 'string' ? data.redirectHost : '');

      if (redirectHost) {
        const nextHost = validateRedirectHost(redirectHost);
        currentHost = nextHost;
        if (this.host !== nextHost) {
          this.host = nextHost;
          this.onHostRedirect?.(nextHost);
        }
        continue;
      }

      const code = asNumber(data.code, -1);
      if (code === 401 || code === 403) {
        if (allowRefresh) {
          const refreshed = await this.trySilentRefresh(creds);
          if (refreshed) {
            return this.request(method, reqPath, params, false);
          }
        }
        throw new AuthExpiredError(`API code ${code}`);
      }
      if (code !== 0) {
        const reason = asString(data.reason || data.description || 'Unknown error');
        this.debugLog(
          `[HyperConnect] ${method} ${reqPath} -> API error code=${code} reason=${reason}`,
        );
        throw new ProviderApiError(
          `HyperConnect API error ${code}: ${reason}`,
          res.status,
          code,
        );
      }

      return data;
    }

    throw new ProviderApiError(
      'Too many redirectHost hops',
      undefined,
      undefined,
      false,
    );
  }

  async fetchChanges(syncTag?: string | null): Promise<FetchChangesResult> {
    return paginateTodoChanges({
      providerLabel: 'HyperConnect',
      pageSize: 100,
      syncTag,
      debugLog: this.debugLog,
      fetchPage: (token) =>
        this.request('GET', TODO_PC_PATH, {
          limit: '100',
          syncToken: token,
        }),
    });
  }

  async createTodo(input: CreateTodoInput): Promise<RemoteTodoItem> {
    const envelope = buildFlatTodoRecordEnvelope(input);
    const data = await this.request('POST', TODO_PC_PATH, {
      record: JSON.stringify(envelope),
    });
    return mergeCreateTodoResult(input, data, 'HyperConnect');
  }

  async updateTodo(input: UpdateTodoInput): Promise<RemoteTodoItem> {
    const updatePath = `${TODO_PC_PATH}/${encodeURIComponent(input.id)}/update`;
    return executeUpdateWithETagRetry({
      providerLabel: 'HyperConnect',
      input,
      debugLog: this.debugLog,
      sendUpdate: (eTag, serializedRecord) =>
        this.request('POST', updatePath, {
          eTag,
          record: serializedRecord,
        }),
    });
  }

  async deleteTodo(id: string, tag: string): Promise<void> {
    const deletePath = `${TODO_PC_PATH}/${encodeURIComponent(id)}/delete`;
    return executeDeleteWithETagRetry({
      providerLabel: 'HyperConnect',
      id,
      tag,
      debugLog: this.debugLog,
      sendDelete: (eTag) => this.request('POST', deletePath, { eTag }),
    });
  }

  /**
   * Step 1 of QR login: request QR image URL and long-polling URL.
   */
  static async initQrLogin(existingDeviceId?: string): Promise<QrLoginSession> {
    return initXiaomiQrLogin({
      sid: 'micloud',
      ua: HYPERCONNECT_UA,
      existingDeviceId,
      devicePrefix: 'pc_',
      passUa: 'pc',
    });
  }

  /**
   * Step 2 of QR login: long-poll until user scans & confirms, then exchange serviceToken.
   */
  static async pollQrLogin(
    session: QrLoginSession,
  ): Promise<HyperConnectCredentials> {
    const auth = await pollXiaomiQrLogin({
      session,
      ua: HYPERCONNECT_UA,
      passUa: 'pc',
    });

    if (!auth.ssecurity) {
      throw new ProviderApiError('Missing ssecurity in HyperConnect login response');
    }

    return {
      userId: auth.userId,
      cUserId: auth.cUserId,
      serviceToken: auth.serviceToken,
      ssecurity: auth.ssecurity,
      deviceId: auth.deviceId,
      passToken: auth.passToken,
      userAgent: HYPERCONNECT_UA,
    };
  }
}
