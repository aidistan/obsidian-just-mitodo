import { describe, expect, it } from 'vitest';
import {
  aesCbcDecryptBase64,
  aesCbcEncryptBase64,
  bytesToBase64,
  signHyperConnect,
} from '../../src/crypto';

describe('HyperConnect Web Crypto utilities', () => {
  // 16-byte key (AES-128-CBC)
  const ssecurity = bytesToBase64(
    new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
  );

  it('round-trips AES-128-CBC encryption and decryption with UTF-8 Chinese text', async () => {
    const plain = JSON.stringify({ title: '预约周五下午体检', id: 123456 });
    const cipher = await aesCbcEncryptBase64(plain, ssecurity);
    expect(cipher).not.toBe(plain);
    const decoded = await aesCbcDecryptBase64(cipher, ssecurity);
    expect(decoded).toBe(plain);
  });

  it('produces deterministic SHA-1 request signatures regardless of key insertion order', async () => {
    const sig1 = await signHyperConnect(
      'GET',
      '/mic/todo/pc/v1/user/records',
      { b: '2', a: '1' },
      ssecurity,
    );
    const sig2 = await signHyperConnect(
      'GET',
      '/mic/todo/pc/v1/user/records',
      { a: '1', b: '2' },
      ssecurity,
    );
    expect(sig1).toBe(sig2);
    expect(sig1.length).toBeGreaterThan(10);
  });
});
