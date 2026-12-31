import { describe, expect, it } from 'vitest';
import {
  aesCbcEncryptBase64,
  bytesToBase64,
} from '../../../src/providers/crypto';
import {
  decodeHyperConnectBody,
  deframeXiaomiBody,
  safeJsonParsePreserveBigInts,
  stripXiaomiPrefix,
} from '../../../src/providers/framing';

describe('providers/framing', () => {
  const ssecurity = bytesToBase64(
    new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
  );

  it('strips &&&START&&& Xiaomi JSON prefix safely', () => {
    expect(stripXiaomiPrefix('&&&START&&&{"code":0}')).toBe('{"code":0}');
    expect(stripXiaomiPrefix('{"code":0}')).toBe('{"code":0}');
  });

  it('preserves 19-digit snowflake BigInt IDs as strings during JSON parsing', () => {
    const raw =
      '{"code":0,"data":{"records":[{"id":6380123456789012345,"eTag":9876543210987654321,"nonce":1234567890123456789}]}}';
    const parsed = safeJsonParsePreserveBigInts(raw);
    const data = parsed.data as { records: Array<Record<string, unknown>> };
    expect(data.records[0]?.id).toBe('6380123456789012345');
    expect(data.records[0]?.eTag).toBe('9876543210987654321');
    expect(data.records[0]?.nonce).toBe('1234567890123456789');
  });

  it('deframes multi-chunk hex-length-prefixed Xiaomi bodies and passes through plain text', () => {
    const chunk1 = '{"code":0,';
    const chunk2 = '"data":{"ok":true}}';
    const framed = [
      chunk1.length.toString(16),
      chunk1,
      chunk2.length.toString(16),
      chunk2,
      '0',
      '',
    ].join('\r\n');

    expect(deframeXiaomiBody(framed)).toBe('{"code":0,"data":{"ok":true}}');
    expect(deframeXiaomiBody('{"plain":1}')).toBe('{"plain":1}');
  });

  it('decodes @json:, plaintext JSON, and hex-framed AES-CBC encrypted bodies', async () => {
    const atJson = await decodeHyperConnectBody(
      '@json:{"code":0,"data":{"id":6380123456789012345}}',
      ssecurity,
    );
    expect((atJson.data as Record<string, unknown>).id).toBe(
      '6380123456789012345',
    );

    const plainJson = await decodeHyperConnectBody('{"code":0}', ssecurity);
    expect(plainJson.code).toBe(0);

    const encryptedPayload = await aesCbcEncryptBase64(
      '{"code":0,"data":{"records":[{"id":6380999988887777666}]}}',
      ssecurity,
    );
    const half = Math.floor(encryptedPayload.length / 2);
    const part1 = encryptedPayload.slice(0, half);
    const part2 = encryptedPayload.slice(half);
    const framedEncrypted = `${part1.length.toString(16)}\n${part1}\n${part2.length.toString(16)}\n${part2}\n0`;

    const decoded = await decodeHyperConnectBody(framedEncrypted, ssecurity);
    const records = (decoded.data as { records: Array<Record<string, unknown>> })
      .records;
    expect(records[0]?.id).toBe('6380999988887777666');
  });
});
