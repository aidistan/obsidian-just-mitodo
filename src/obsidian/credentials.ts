import type { App, SecretStorage } from 'obsidian';
import type { HyperConnectCredentials, WebCookieCredentials } from '../types';

const HC_SECRET_ID = 'just-mitodo-hyperconnect-credentials';
const WEB_SECRET_ID = 'just-mitodo-webcookie-credentials';

export function extractCookieValue(cookieHeader: string, name: string): string {
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return '';
}

export function mergeCookieString(
  existingCookie: string,
  updates: Record<string, string>,
): { merged: string; updatedKeys: string[] } {
  const map = new Map<string, string>();
  for (const part of existingCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) map.set(key, val);
  }
  const updatedKeys: string[] = [];
  for (const [k, v] of Object.entries(updates)) {
    if (v && map.get(k) !== v) {
      map.set(k, v);
      updatedKeys.push(k);
    }
  }
  const merged = Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  return { merged, updatedKeys };
}

export function parseWebCookieCredentials(
  rawCookie: string,
): WebCookieCredentials | null {
  const cleaned = rawCookie
    .replace(/^Cookie:\s*/i, '')
    .replace(/\r?\n/g, '; ')
    .trim();
  if (!cleaned) return null;
  const serviceToken = extractCookieValue(cleaned, 'serviceToken');
  if (!serviceToken) return null;
  const userId =
    extractCookieValue(cleaned, 'userId') ||
    extractCookieValue(cleaned, 'cUserId') ||
    '';
  const xsrfToken = extractCookieValue(cleaned, 'i.mi.com_ph');
  return {
    cookie: cleaned,
    userId,
    serviceToken,
    xsrfToken,
  };
}

export function maskUserId(userId: string): string {
  if (!userId) return '***';
  if (userId.length <= 4) return '****';
  return `${userId.slice(0, 2)}***${userId.slice(-2)}`;
}

export class CredentialStore {
  private readonly secretStorage: SecretStorage;

  constructor(app: App) {
    this.secretStorage = app.secretStorage;
  }

  private readRaw(id: string): string | null {
    return this.secretStorage.getSecret(id);
  }

  private writeRaw(id: string, value: string): void {
    this.secretStorage.setSecret(id, value);
  }

  private deleteRaw(id: string): void {
    this.secretStorage.setSecret(id, '');
  }

  getHyperConnectCredentials(): HyperConnectCredentials | null {
    const raw = this.readRaw(HC_SECRET_ID);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<HyperConnectCredentials>;
      if (
        !parsed.serviceToken ||
        !parsed.ssecurity ||
        (!parsed.userId && !parsed.cUserId)
      ) {
        return null;
      }
      return {
        userId: parsed.userId ?? '',
        cUserId: parsed.cUserId ?? '',
        serviceToken: parsed.serviceToken,
        ssecurity: parsed.ssecurity,
        deviceId: parsed.deviceId ?? '',
        passToken: parsed.passToken,
        userAgent: parsed.userAgent,
      };
    } catch {
      return null;
    }
  }

  saveHyperConnectCredentials(creds: HyperConnectCredentials): void {
    this.writeRaw(HC_SECRET_ID, JSON.stringify(creds));
  }

  clearHyperConnectCredentials(): void {
    this.deleteRaw(HC_SECRET_ID);
  }

  getWebCookieCredentials(): WebCookieCredentials | null {
    const raw = this.readRaw(WEB_SECRET_ID);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<WebCookieCredentials>;
      if (!parsed.cookie || !parsed.serviceToken) {
        return null;
      }
      return {
        cookie: parsed.cookie,
        userId: parsed.userId ?? '',
        serviceToken: parsed.serviceToken,
        xsrfToken:
          parsed.xsrfToken ?? extractCookieValue(parsed.cookie, 'i.mi.com_ph'),
        deviceId: parsed.deviceId,
        passToken: parsed.passToken,
        userAgent: parsed.userAgent,
      };
    } catch {
      return null;
    }
  }

  saveWebCookieCredentials(creds: WebCookieCredentials): void {
    this.writeRaw(WEB_SECRET_ID, JSON.stringify(creds));
  }

  clearWebCookieCredentials(): void {
    this.deleteRaw(WEB_SECRET_ID);
  }
}
