import { describe, expect, it } from 'vitest';
import {
  aesCbcDecryptBase64,
  aesCbcEncryptBase64,
  base64ToBytes,
  bytesToBase64,
  deriveUDevId,
  generateDeviceId,
  sha1Base64,
  signHyperConnect,
  simpleHash,
} from '../../../src/providers/crypto';

describe('providers/crypto', () => {
  const ssecurity16 = bytesToBase64(
    new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
  );
  const ssecurity32 = bytesToBase64(
    new Uint8Array(Array.from({ length: 32 }, (_, i) => i + 1)),
  );

  it('round-trips AES-128-CBC and AES-256-CBC encryption/decryption with UTF-8 Chinese text', async () => {
    const plain = JSON.stringify({ title: '预约周五下午体检', id: 123456 });

    const cipher16 = await aesCbcEncryptBase64(plain, ssecurity16);
    expect(cipher16).not.toBe(plain);
    expect(await aesCbcDecryptBase64(cipher16, ssecurity16)).toBe(plain);

    const cipher32 = await aesCbcEncryptBase64(plain, ssecurity32);
    expect(await aesCbcDecryptBase64(cipher32, ssecurity32)).toBe(plain);
  });

  it('rejects invalid ssecurity key lengths', async () => {
    const badKey = bytesToBase64(new Uint8Array([1, 2, 3, 4, 5]));
    await expect(aesCbcEncryptBase64('hello', badKey)).rejects.toThrow(
      /Invalid ssecurity decoded key length/,
    );
    await expect(aesCbcDecryptBase64('AAAA', badKey)).rejects.toThrow(
      /Invalid ssecurity decoded key length/,
    );
  });

  it('produces deterministic SHA-1 request signatures regardless of key insertion order', async () => {
    const sig1 = await signHyperConnect(
      'GET',
      '/mic/todo/pc/v1/user/records',
      { b: '2', a: '1' },
      ssecurity16,
    );
    const sig2 = await signHyperConnect(
      'GET',
      '/mic/todo/pc/v1/user/records',
      { a: '1', b: '2' },
      ssecurity16,
    );
    expect(sig1).toBe(sig2);
    expect(sig1.length).toBeGreaterThan(10);
  });

  it('generates or preserves prefixed deviceId, derives uDevId, and computes FNV-1a simpleHash', async () => {
    const generated = generateDeviceId(undefined, 'pc_');
    expect(generated).toMatch(/^pc_[0-9a-f]{32}$/);

    expect(generateDeviceId('pc_1234567890abcdef', 'pc_')).toBe(
      'pc_1234567890abcdef',
    );
    expect(generateDeviceId('wb_1234567890abcdef', 'pc_')).toMatch(
      /^pc_[0-9a-f]{32}$/,
    );

    const uDev = await deriveUDevId('10001', 'pc_device_123456');
    expect(uDev).toBe(await sha1Base64('10001pc_device_123456'));

    expect(base64ToBytes(bytesToBase64(new Uint8Array([10, 20, 30])))).toEqual(
      new Uint8Array([10, 20, 30]),
    );

    const h1 = simpleHash('hello world');
    const h2 = simpleHash('hello world');
    const h3 = simpleHash('hello world!');
    expect(h1).toHaveLength(8);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });
});
