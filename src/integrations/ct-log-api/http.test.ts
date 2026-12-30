import { describe, expect, it } from 'vitest';
import { createHttpCtLogApi } from './http.ts';

describe('createHttpCtLogApi unit behavior (CI-5, D2, D3, D7)', () => {
  it('passes url and AbortSignal.timeout to fetch and returns status and text body', async () => {
    let seenUrl = '';
    let hasSignal = false;
    const api = createHttpCtLogApi(async (url, init) => {
      seenUrl = url;
      hasSignal = init?.signal instanceof AbortSignal;
      return new Response('[{"id":1}]', { status: 200 });
    });

    const result = await api('https://crt.sh/?q=example.com&output=json', 30_000);
    expect(seenUrl).toBe('https://crt.sh/?q=example.com&output=json');
    expect(hasSignal).toBe(true);
    expect(result).toEqual({ ok: true, value: { status: 200, body: '[{"id":1}]' } });
  });

  it('returns non-2xx HTTP responses without throwing so callers apply retry/error rules', async () => {
    const api = createHttpCtLogApi(async () => new Response('Bad Gateway', { status: 502 }));
    expect(await api('https://crt.sh/?id=1&opt=pem', 30_000)).toEqual({
      ok: true,
      value: { status: 502, body: 'Bad Gateway' },
    });
  });

  it('maps AbortSignal timeout and AbortError to kind=timeout', async () => {
    const slowApi = createHttpCtLogApi(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError'));
          });
        }),
    );

    expect(await slowApi('https://crt.sh/?q=example.com&output=json', 25)).toEqual({
      ok: false,
      error: { kind: 'timeout', timeoutMs: 25 },
    });
  });

  it('maps network errors and response body read errors to kind=network', async () => {
    const netApi = createHttpCtLogApi(async () => {
      throw new TypeError('fetch failed: ECONNREFUSED');
    });
    expect(await netApi('https://crt.sh/?q=example.com&output=json', 30_000)).toEqual({
      ok: false,
      error: { kind: 'network', message: 'fetch failed: ECONNREFUSED' },
    });

    const bodyErrApi = createHttpCtLogApi(async () => {
      const brokenStream = new ReadableStream({
        start(controller) {
          controller.error(new Error('stream interrupted'));
        },
      });
      return new Response(brokenStream, { status: 200 });
    });
    expect(await bodyErrApi('https://crt.sh/?q=example.com&output=json', 30_000)).toEqual({
      ok: false,
      error: { kind: 'network', message: 'stream interrupted' },
    });
  });
});
