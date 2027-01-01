import { describe, expect, it } from 'vitest';
import { CertificateEntriesSchema } from '../../certificates/nouns.ts';
import { CertificateId } from '../../shared/types.ts';
import { createClockMock } from '../clock/mock.ts';
import { createCtLogApiMock } from './mock.ts';

describe('CT Log API mock', () => {
  it('returns fixture entries, filters expired certificates using Clock, and records request URLs', async () => {
    const clock = createClockMock();
    const ctLog = createCtLogApiMock(clock.now);

    const all = await ctLog.fetchSearch('https://crt.sh/?q=example.com&output=json', 30_000);
    expect(all.ok).toBe(true);
    if (all.ok) {
      expect(all.value.status).toBe(200);
      expect(JSON.parse(all.value.body)).toHaveLength(2);
    }

    const activeOnly = await ctLog.fetchSearch('https://crt.sh/?q=example.com&output=json&exclude=expired', 30_000);
    expect(activeOnly.ok).toBe(true);
    if (activeOnly.ok) {
      const parsed = CertificateEntriesSchema.parse(JSON.parse(activeOnly.value.body));
      expect(parsed.map((entry) => entry.id)).toEqual([CertificateId(9876543211)]);
    }

    expect(ctLog.requests()).toEqual([
      'https://crt.sh/?q=example.com&output=json',
      'https://crt.sh/?q=example.com&output=json&exclude=expired',
    ]);
  });

  it('supports empty-body and raw-body overrides plus unknown domains returning empty JSON arrays', async () => {
    const clock = createClockMock();
    const ctLog = createCtLogApiMock(clock.now);

    const none = await ctLog.fetchSearch('https://crt.sh/?q=no-certs.example&output=json', 30_000);
    expect(none).toEqual({ ok: true, value: { status: 200, body: '[]' } });

    ctLog.setEmptyBody('empty.example');
    const empty = await ctLog.fetchSearch('https://crt.sh/?q=empty.example&output=json', 30_000);
    expect(empty).toEqual({ ok: true, value: { status: 200, body: '   ' } });

    ctLog.setRawBody('bad.example', '<html>oops</html>');
    const raw = await ctLog.fetchSearch('https://crt.sh/?q=bad.example&output=json', 30_000);
    expect(raw).toEqual({ ok: true, value: { status: 200, body: '<html>oops</html>' } });
  });

  it('queues HTTP, timeout, and network faults in FIFO order while recording every attempt', async () => {
    const clock = createClockMock();
    const ctLog = createCtLogApiMock(clock.now);

    ctLog.failNext({ kind: 'http', status: 502 }, 1);
    ctLog.failNext({ kind: 'timeout' }, 1);
    ctLog.failNext({ kind: 'network', message: 'simulated network failure' }, 1);

    expect(await ctLog.fetchSearch('https://crt.sh/?q=example.com&output=json', 30_000)).toEqual({
      ok: true,
      value: { status: 502, body: 'HTTP 502' },
    });
    expect(await ctLog.fetchSearch('https://crt.sh/?q=example.com&output=json', 30_000)).toEqual({
      ok: false,
      error: { kind: 'timeout', timeoutMs: 30_000 },
    });
    expect(await ctLog.fetchSearch('https://crt.sh/?q=example.com&output=json', 30_000)).toEqual({
      ok: false,
      error: { kind: 'network', message: 'simulated network failure' },
    });

    const recovered = await ctLog.fetchSearch('https://crt.sh/?q=example.com&output=json', 30_000);
    expect(recovered.ok).toBe(true);
    if (recovered.ok) expect(recovered.value.status).toBe(200);
    expect(ctLog.requests()).toHaveLength(4);
  });

  it('fails loudly when a request violates the crt.sh query contract', async () => {
    const clock = createClockMock();
    const ctLog = createCtLogApiMock(clock.now);

    await expect(ctLog.fetchSearch('https://crt.sh/?q=example.com', 30_000)).rejects.toThrow(/output=json/);
  });
});
