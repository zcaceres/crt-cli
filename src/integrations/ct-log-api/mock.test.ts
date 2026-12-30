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

  it('returns fixture PEM documents, records certificate requests, and enforces the crt.sh PEM contract', async () => {
    const clock = createClockMock();
    const ctLog = createCtLogApiMock(clock.now);

    const first = await ctLog.fetchCertificate('https://crt.sh/?d=9876543210', 30_000);
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.value.status).toBe(200);
      expect(first.value.body).toContain('-----BEGIN CERTIFICATE-----');
    }

    const crlf = await ctLog.fetchCertificate('https://crt.sh/?d=9876543211', 30_000);
    expect(crlf.ok).toBe(true);
    if (crlf.ok) {
      expect(crlf.value.status).toBe(200);
      expect(crlf.value.body).toContain('\r\n');
    }

    const missing = await ctLog.fetchCertificate('https://crt.sh/?d=999999999', 30_000);
    expect(missing).toEqual({ ok: true, value: { status: 200, body: '' } });

    expect(ctLog.requests()).toEqual([
      'https://crt.sh/?d=9876543210',
      'https://crt.sh/?d=9876543211',
      'https://crt.sh/?d=999999999',
    ]);

    await expect(ctLog.fetchCertificate('https://crt.sh/?id=9876543210&opt=pem', 30_000)).rejects.toThrow(/"d"/);
    await expect(ctLog.fetchCertificate('https://crt.sh/?d=0', 30_000)).rejects.toThrow(/"d"/);
    await expect(ctLog.fetchCertificate('https://crt.sh/?d=9876543210&opt=pem', 30_000)).rejects.toThrow(/unexpected/);
  });

  it('supports certificate empty-body, raw-body, and FIFO fault overrides on fetchCertificate', async () => {
    const clock = createClockMock();
    const ctLog = createCtLogApiMock(clock.now);

    ctLog.setCertEmptyBody('9876543210');
    expect(await ctLog.fetchCertificate('https://crt.sh/?d=9876543210', 30_000)).toEqual({
      ok: true,
      value: { status: 200, body: '   ' },
    });

    ctLog.setCertRawBody('9876543210', '<html>Not found</html>');
    expect(await ctLog.fetchCertificate('https://crt.sh/?d=9876543210', 30_000)).toEqual({
      ok: true,
      value: { status: 200, body: '<html>Not found</html>' },
    });

    ctLog.failNext({ kind: 'http', status: 502 }, 1);
    expect(await ctLog.fetchCertificate('https://crt.sh/?d=9876543210', 30_000)).toEqual({
      ok: true,
      value: { status: 502, body: 'HTTP 502' },
    });
  });
});
