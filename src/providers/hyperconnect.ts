import { requestUrl, type RequestUrlResponse } from 'obsidian';
import {
  aesCbcDecryptBase64,
  aesCbcEncryptBase64,
  signHyperConnect,
} from '../crypto';
import type {
  CreateTodoInput,
  FetchChangesResult,
  HyperConnectCredentials,
  RemoteTodoItem,
  UpdateTodoInput,
} from '../types';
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
} from './todo-record';
import {
  exchangeXiaomiServiceToken,
  HYPERCONNECT_UA,
  initXiaomiQrLogin,
  parseSetCookieHeaders,
  pollXiaomiQrLogin,
  safeJsonParsePreserveBigInts,
  stripXiaomiPrefix,
  type QrLoginSession,
} from './xiaomi-auth';

export {
  parseSetCookieHeaders,
  safeJsonParsePreserveBigInts,
  stripXiaomiPrefix,
  type QrLoginSession,
};

const TODO_PC_PATH = '/mic/todo/pc/v1/user/records';

export function deframeXiaomiBody(body: string): string {
  const lines = body.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const ln = (lines[i] ?? '').trim();
    if (!ln || ln === '0') {
      i += 1;
      continue;
    }
    const nextLine = lines[i + 1];
    if (/^[0-9a-fA-F]+$/.test(ln) && nextLine !== undefined) {
      const expectedLen = Number.parseInt(ln, 16);
      if (nextLine.length === expectedLen) {
        out.push(nextLine.trim());
        i += 2;
        continue;
      }
    }
    out.push(ln);
    i += 1;
  }
  return out.join('');
}

export async function decodeHyperConnectBody(
  rawBody: string,
  ssecurity: string,
): Promise<Record<string, unknown>> {
  const trimmed = rawBody.trimStart();
  if (trimmed.startsWith('@json:')) {
    return safeJsonParsePreserveBigInts(trimmed.slice(6));
  }
  const deframed = deframeXiaomiBody(trimmed);
  if (!deframed) return {};
  if (deframed.startsWith('{') || deframed.startsWith('[')) {
    return safeJsonParsePreserveBigInts(deframed);
  }
  const plain = await aesCbcDecryptBase64(deframed, ssecurity);
  return safeJsonParsePreserveBigInts(plain);
}

export class HyperConnectProvider implements TodoProvider {
  readonly id = 'hyperconnect';
  private requestCount = 0;
  private refreshPromise: Promise<HyperConnectCredentials | null> | null = null;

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
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    const run = (async (): Promise<HyperConnectCredentials | null> => {
      try {
        this.debugLog('[HyperConnect] Attempting silent token refresh via passToken');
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
      } finally {
        this.refreshPromise = null;
      }
    })();

    this.refreshPromise = run;
    return run;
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
        const nextHost = redirectHost.replace(/^https?:\/\//, '').trim();
        if (nextHost) {
          currentHost = nextHost;
          if (this.host !== nextHost) {
            this.host = nextHost;
            this.onHostRedirect?.(nextHost);
          }
          continue;
        }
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

    throw new ProviderApiError('Too many redirectHost hops');
  }

  async fetchChanges(syncTag?: string | null): Promise<FetchChangesResult> {
    const items: RemoteTodoItem[] = [];
    const deletedIds: string[] = [];
    let currentToken = syncTag || undefined;
    const isFullSync = !currentToken;
    let nextSyncTag: string | null = syncTag ?? null;

    // Loop up to 20 pages to guard against runaway pagination
    for (let page = 0; page < 20; page++) {
      const data = await this.request('GET', TODO_PC_PATH, {
        limit: '100',
        syncToken: currentToken,
      });

      const payload =
        data.data && typeof data.data === 'object'
          ? (data.data as Record<string, unknown>)
          : {};
      const records = Array.isArray(payload.records)
        ? (payload.records as RawTodoEnvelope[])
        : [];

      for (const raw of records) {
        const parsed = parseRemoteTodoRecord(raw);
        if (!parsed) continue;
        if (parsed.deleted) {
          deletedIds.push(parsed.id);
        } else {
          items.push(parsed);
        }
      }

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
        (records.length >= 100 &&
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
    const data = await this.request('POST', TODO_PC_PATH, {
      record: JSON.stringify(envelope),
    });

    const payload =
      data.data && typeof data.data === 'object'
        ? (data.data as Record<string, unknown>)
        : {};
    const rec = payload.record as RawTodoEnvelope | undefined;
    if (!rec) {
      throw new ProviderApiError('Create todo returned empty record');
    }

    const parsed = parseRemoteTodoRecord(rec);
    if (!parsed) {
      throw new ProviderApiError('Create todo returned record without id');
    }

    // Server create response may omit contentJson; merge back input fields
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
    const updatePath = `${TODO_PC_PATH}/${encodeURIComponent(input.id)}/update`;
    const serializedRecord = JSON.stringify(envelope);

    let data = await this.request('POST', updatePath, {
      eTag: input.tag,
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
          `[HyperConnect] eTag conflict on update id=${input.id}; retrying with latest eTag`,
        );
        data = await this.request('POST', updatePath, {
          eTag: latestETag,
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
    const deletePath = `${TODO_PC_PATH}/${encodeURIComponent(id)}/delete`;
    const data = await this.request('POST', deletePath, { eTag: tag });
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
          `[HyperConnect] eTag conflict on delete id=${id}; retrying with latest eTag`,
        );
        await this.request('POST', deletePath, { eTag: latestETag });
      }
    }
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
