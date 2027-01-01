import { aesCbcDecryptBase64 } from './crypto';
import { ProviderApiError } from './provider';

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
  try {
    return JSON.parse(normalized) as Record<string, unknown>;
  } catch {
    throw new ProviderApiError(
      'Invalid JSON response from Xiaomi API',
      undefined,
      undefined,
      false,
    );
  }
}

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
