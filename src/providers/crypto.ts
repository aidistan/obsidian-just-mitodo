const AES_IV_BYTES = new TextEncoder().encode('0102030405060708');
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function sha1Base64(input: string): Promise<string> {
  const data = TEXT_ENCODER.encode(input);
  const digest = await crypto.subtle.digest('SHA-1', data);
  return bytesToBase64(new Uint8Array(digest));
}

async function importAesKey(
  ssecurityB64: string,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const keyBytes = base64ToBytes(ssecurityB64);
  if (keyBytes.length !== 16 && keyBytes.length !== 32) {
    throw new Error(
      `Invalid ssecurity decoded key length: ${keyBytes.length} bytes`,
    );
  }
  const keyBuffer = keyBytes.buffer.slice(
    keyBytes.byteOffset,
    keyBytes.byteOffset + keyBytes.byteLength,
  ) as ArrayBuffer;
  return crypto.subtle.importKey(
    'raw',
    keyBuffer,
    { name: 'AES-CBC' },
    false,
    [usage],
  );
}

export async function aesCbcEncryptBase64(
  plainText: string,
  ssecurityB64: string,
): Promise<string> {
  const key = await importAesKey(ssecurityB64, 'encrypt');
  const plainBytes = TEXT_ENCODER.encode(plainText);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-CBC', iv: AES_IV_BYTES },
    key,
    plainBytes,
  );
  return bytesToBase64(new Uint8Array(encrypted));
}

export async function aesCbcDecryptBase64(
  cipherB64: string,
  ssecurityB64: string,
): Promise<string> {
  const key = await importAesKey(ssecurityB64, 'decrypt');
  const cipherBytes = base64ToBytes(cipherB64);
  const cipherBuffer = cipherBytes.buffer.slice(
    cipherBytes.byteOffset,
    cipherBytes.byteOffset + cipherBytes.byteLength,
  ) as ArrayBuffer;
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-CBC', iv: AES_IV_BYTES },
    key,
    cipherBuffer,
  );
  return TEXT_DECODER.decode(decrypted);
}

export async function signHyperConnect(
  method: string,
  reqPath: string,
  params: Record<string, string>,
  ssecurity: string,
): Promise<string> {
  const parts = [method.toUpperCase(), reqPath];
  for (const key of Object.keys(params).sort()) {
    parts.push(`${key}=${params[key]}`);
  }
  parts.push(ssecurity);
  return sha1Base64(parts.join('&'));
}

export function generateDeviceId(
  existing?: string,
  prefix = 'pc_',
): string {
  if (existing && existing.startsWith(prefix) && existing.length >= 16) {
    return existing;
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}${hex}`;
}

export async function deriveUDevId(
  userId: string,
  deviceId: string,
): Promise<string> {
  return sha1Base64(`${userId}${deviceId}`);
}

/**
 * Fast synchronous FNV-1a 32-bit hash for local snapshot diffing.
 */
export function simpleHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
