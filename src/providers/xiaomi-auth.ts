import { requestUrl } from 'obsidian';
import pkg from '../../package.json';
import { deriveUDevId, generateDeviceId, sha1Base64 } from '../crypto';
import { ProviderApiError } from './provider';

export const ACCOUNT_HOST = 'https://account.xiaomi.com';
export const PLUGIN_UA = `APP/Just MiTodo APPV/${pkg.version} Chrome/144.0.7559.111`;
export const HYPERCONNECT_UA = PLUGIN_UA;
export const WEB_UA = PLUGIN_UA;

export interface QrLoginSession {
  qrImgUrl: string;
  loginUrl: string;
  lpUrl: string;
  deviceId: string;
  sid: string;
}

export interface XiaomiAuthResult {
  userId: string;
  cUserId: string;
  serviceToken: string;
  ssecurity: string;
  deviceId: string;
  passToken?: string;
  cookies: Record<string, string>;
}

export function stripXiaomiPrefix(text: string): string {
  const marker = '&&&START&&&';
  const idx = text.indexOf(marker);
  return idx >= 0 ? text.slice(idx + marker.length) : text;
}

export function safeJsonParsePreserveBigInts(
  text: string,
): Record<string, unknown> {
  const normalized = text.replace(
    /("(?:id|tag|eTag|entityId|folderId|nonce)"\s*:\s*)(\d{15,})/g,
    '$1"$2"',
  );
  return JSON.parse(normalized) as Record<string, unknown>;
}

/**
 * Parse Set-Cookie header(s) from Obsidian requestUrl response.
 * Note: At runtime in Obsidian/Electron, `headers['set-cookie']` may be a `string[]`
 * even though the TypeScript definition types `headers` as `Record<string, string>`.
 */
export function parseSetCookieHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const cookies: Record<string, string> = {};
  let rawValue: string | string[] | undefined;
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'set-cookie' && v !== undefined) {
      rawValue = v;
      break;
    }
  }
  if (!rawValue) return cookies;

  // Split combined Set-Cookie headers safely (avoiding commas inside Expires=Wed, 21 Oct ...)
  const rawList = Array.isArray(rawValue)
    ? rawValue
    : typeof rawValue === 'string'
      ? [rawValue]
      : [];

  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const parts = item.split(/,(?=\s*[^;=,\s]+=)/);
    for (const part of parts) {
      const head = (part.split(';')[0] ?? '').trim();
      const eq = head.indexOf('=');
      if (eq > 0) {
        const name = head.slice(0, eq).trim();
        const val = head.slice(eq + 1).trim();
        if (name && val) {
          cookies[name] = val;
        }
      }
    }
  }
  return cookies;
}

function asString(val: unknown, fallback = ''): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number') return String(val);
  return fallback;
}

async function appendClientSignIfNeeded(
  location: string,
  nonce: string,
  ssecurity: string,
): Promise<string> {
  if (!nonce || /[?&]clientSign=/.test(location)) {
    return location;
  }
  const signRaw = ssecurity ? `nonce=${nonce}&${ssecurity}` : `nonce=${nonce}`;
  const clientSign = await sha1Base64(signRaw);
  const sep = location.includes('?') ? '&' : '?';
  return `${location}${sep}clientSign=${encodeURIComponent(clientSign)}`;
}

/**
 * Step 1 of Xiaomi QR login: request QR image URL and long-polling URL.
 */
export async function initXiaomiQrLogin(options: {
  sid: string;
  ua: string;
  existingDeviceId?: string;
  devicePrefix?: string;
  callback?: string;
  passUa?: string;
}): Promise<QrLoginSession> {
  let deviceId = generateDeviceId(
    options.existingDeviceId,
    options.devicePrefix ?? 'pc_',
  );
  const query = new URLSearchParams({
    _qrsize: '480',
    qs: `?sid=${options.sid}&_json=true`,
    callback: options.callback ?? '',
    _hasLogo: 'false',
    sid: options.sid,
    serviceParam: '',
    _locale: 'zh_CN',
    _dc: String(Date.now()),
  });

  const cookieParts = [`deviceId=${deviceId}`, 'uLocale=zh_CN'];
  if (options.passUa) {
    cookieParts.push(`pass_ua=${options.passUa}`);
  }

  const res = await requestUrl({
    url: `${ACCOUNT_HOST}/longPolling/loginUrl?${query.toString()}`,
    method: 'GET',
    headers: {
      'User-Agent': options.ua,
      Cookie: cookieParts.join('; '),
      Accept: '*/*',
    },
    throw: false,
  });

  if (res.status !== 200) {
    throw new ProviderApiError(
      `QR init failed (HTTP ${res.status})`,
      res.status,
    );
  }

  const cookies = parseSetCookieHeaders(res.headers);
  if (cookies.deviceId) {
    deviceId = cookies.deviceId;
  }

  const parsed = safeJsonParsePreserveBigInts(stripXiaomiPrefix(res.text));
  const qrImgUrl = asString(parsed.qr).replace(/\\\//g, '/');
  const loginUrl = asString(parsed.loginUrl).replace(/\\\//g, '/');
  const lpUrl = asString(parsed.lp).replace(/\\\//g, '/');

  if (!lpUrl || (!qrImgUrl && !loginUrl)) {
    throw new ProviderApiError('QR init response missing qr/lp URL');
  }

  return { qrImgUrl, loginUrl, lpUrl, deviceId, sid: options.sid };
}

/**
 * Silent serviceToken refresh using an isolated passToken + deviceId for a single sid.
 * IMPORTANT: Never reuse the same passToken across different sids (e.g. micloud vs i.mi.com).
 */
export async function exchangeXiaomiServiceToken(options: {
  passToken: string;
  userId: string;
  cUserId?: string;
  deviceId: string;
  sid: string;
  ua: string;
  passUa?: string;
}): Promise<XiaomiAuthResult> {
  const uDevId = await deriveUDevId(options.userId, options.deviceId);
  const cookieParts = [
    `passToken=${options.passToken}`,
    `userId=${options.userId}`,
  ];
  if (options.cUserId) {
    cookieParts.push(`cUserId=${options.cUserId}`);
  }
  cookieParts.push(
    `deviceId=${options.deviceId}`,
    `uDevId=${uDevId}`,
    'uLocale=zh_CN',
  );
  if (options.passUa) {
    cookieParts.push(`pass_ua=${options.passUa}`);
  }

  const p1Url = `${ACCOUNT_HOST}/pass/serviceLogin?_locale=zh_CN&_snsNone=true&sid=${encodeURIComponent(options.sid)}&_json=true`;
  const p1Res = await requestUrl({
    url: p1Url,
    method: 'GET',
    headers: {
      'User-Agent': options.ua,
      Cookie: cookieParts.join('; '),
      Accept: '*/*',
    },
    throw: false,
  });

  if (p1Res.status !== 200) {
    throw new ProviderApiError(
      `serviceLogin failed (HTTP ${p1Res.status})`,
      p1Res.status,
    );
  }

  const p1Cookies = parseSetCookieHeaders(p1Res.headers);
  const p1Data = safeJsonParsePreserveBigInts(stripXiaomiPrefix(p1Res.text));
  const code = typeof p1Data.code === 'number' ? p1Data.code : -1;
  const location = asString(p1Data.location).replace(/\\\//g, '/');

  if (code !== 0 || !location) {
    const desc = asString(
      p1Data.description || p1Data.desc || 'serviceLogin rejected',
    );
    throw new ProviderApiError(`serviceLogin error ${code}: ${desc}`, p1Res.status, code);
  }

  const ssecurity = asString(p1Data.ssecurity).trim();
  const nonce = asString(p1Data.nonce).trim();
  const rotatedPassToken =
    asString(p1Cookies.passToken || p1Data.passToken) || options.passToken;
  const resolvedCUserId =
    asString(p1Cookies.cUserId || p1Data.cUserId) || options.cUserId || '';

  const stsUrl = await appendClientSignIfNeeded(location, nonce, ssecurity);
  const p2Res = await requestUrl({
    url: stsUrl,
    method: 'GET',
    headers: {
      'User-Agent': options.ua,
      Accept: '*/*',
    },
    throw: false,
  });

  if (p2Res.status < 200 || p2Res.status >= 400) {
    throw new ProviderApiError(
      `serviceToken callback failed (HTTP ${p2Res.status})`,
      p2Res.status,
    );
  }

  const p2Cookies = parseSetCookieHeaders(p2Res.headers);
  const mergedCookies: Record<string, string> = {
    ...(options.userId ? { userId: options.userId } : {}),
    ...(resolvedCUserId ? { cUserId: resolvedCUserId } : {}),
    ...p2Cookies,
  };

  const serviceToken =
    mergedCookies.serviceToken ||
    mergedCookies[`${options.sid}_serviceToken`] ||
    '';

  if (!serviceToken) {
    throw new ProviderApiError('No serviceToken returned from refresh callback');
  }

  return {
    userId: mergedCookies.userId || options.userId,
    cUserId: mergedCookies.cUserId || resolvedCUserId,
    serviceToken,
    ssecurity,
    deviceId: options.deviceId,
    passToken: rotatedPassToken || undefined,
    cookies: mergedCookies,
  };
}

/**
 * Step 2 of Xiaomi QR login: long-poll until scanned & confirmed, then exchange serviceToken.
 */
export async function pollXiaomiQrLogin(options: {
  session: QrLoginSession;
  ua: string;
  passUa?: string;
  requireXsrf?: boolean;
}): Promise<XiaomiAuthResult> {
  let deviceId = options.session.deviceId;
  const cookieParts = [`deviceId=${deviceId}`, 'uLocale=zh_CN'];
  if (options.passUa) {
    cookieParts.push(`pass_ua=${options.passUa}`);
  }

  const lpRes = await requestUrl({
    url: options.session.lpUrl,
    method: 'GET',
    headers: {
      'User-Agent': options.ua,
      Cookie: cookieParts.join('; '),
      Accept: '*/*',
    },
    throw: false,
  });

  if (lpRes.status !== 200) {
    throw new ProviderApiError(
      `QR poll failed (HTTP ${lpRes.status})`,
      lpRes.status,
    );
  }

  const lpCookies = parseSetCookieHeaders(lpRes.headers);
  if (lpCookies.deviceId) {
    deviceId = lpCookies.deviceId;
  }

  const lpData = safeJsonParsePreserveBigInts(stripXiaomiPrefix(lpRes.text));
  const passToken = asString(lpData.passToken || lpCookies.passToken);
  const ssecurity = asString(lpData.ssecurity).trim();
  const nonce = asString(lpData.nonce).trim();
  const userId = asString(lpData.userId || lpCookies.userId);
  let cUserId = asString(lpData.cUserId || lpCookies.cUserId);
  const location = asString(lpData.location).replace(/\\\//g, '/');

  if (!userId || (!location && !passToken)) {
    const desc = asString(
      lpData.desc || lpData.description || 'Incomplete login payload',
    );
    throw new ProviderApiError(desc);
  }

  const collectedCookies: Record<string, string> = {
    ...(userId ? { userId } : {}),
    ...(cUserId ? { cUserId } : {}),
  };

  if (location) {
    const stsUrl = await appendClientSignIfNeeded(location, nonce, ssecurity);
    const locRes = await requestUrl({
      url: stsUrl,
      method: 'GET',
      headers: {
        'User-Agent': options.ua,
        Accept: '*/*',
      },
      throw: false,
    });
    if (locRes.status >= 200 && locRes.status < 400) {
      Object.assign(collectedCookies, parseSetCookieHeaders(locRes.headers));
    }
  }

  let serviceToken =
    collectedCookies.serviceToken ||
    collectedCookies[`${options.session.sid}_serviceToken`] ||
    '';
  if (!cUserId && collectedCookies.cUserId) {
    cUserId = collectedCookies.cUserId;
  }

  const missingXsrf = Boolean(
    options.requireXsrf && !collectedCookies['i.mi.com_ph'],
  );

  // If direct QR callback didn't return serviceToken (or required XSRF), use the isolated passToken
  if ((!serviceToken || missingXsrf) && passToken) {
    const exchanged = await exchangeXiaomiServiceToken({
      passToken,
      userId,
      cUserId,
      deviceId,
      sid: options.session.sid,
      ua: options.ua,
      passUa: options.passUa,
    });
    return {
      ...exchanged,
      ssecurity: exchanged.ssecurity || ssecurity,
    };
  }

  if (!serviceToken) {
    throw new ProviderApiError('No serviceToken returned from login callback');
  }

  return {
    userId: collectedCookies.userId || userId,
    cUserId: collectedCookies.cUserId || cUserId,
    serviceToken,
    ssecurity,
    deviceId,
    passToken: passToken || undefined,
    cookies: collectedCookies,
  };
}
