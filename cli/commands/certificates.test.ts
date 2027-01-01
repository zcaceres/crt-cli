import { describe, expect, it } from 'vitest';
import { createWorld } from '../world.ts';
import { findSubdomains, lookupCertificate, searchCertificates } from './certificates.ts';

describe('certificate harness retry flag parsing (CS-3, CL-3, D7)', () => {
  it.each([
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retries', ''] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retries', '   '] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retry-delay', ''] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retry-delay', '   '] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retries', ''] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retries', '   '] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retry-delay', ''] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retry-delay', '   '] },
    { name: 'lookup-certificate', command: lookupCertificate, args: ['9876543210', '--retries', ''] },
    { name: 'lookup-certificate', command: lookupCertificate, args: ['9876543210', '--retries', '   '] },
    { name: 'lookup-certificate', command: lookupCertificate, args: ['9876543210', '--retry-delay', ''] },
    { name: 'lookup-certificate', command: lookupCertificate, args: ['9876543210', '--retry-delay', '   '] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retries', '0x2'] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retries', '1e1'] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retries', '2.0'] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retry-delay', '1e3'] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retries', '0x2'] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retry-delay', '1e3'] },
    { name: 'lookup-certificate', command: lookupCertificate, args: ['9876543210', '--retries', '0x2'] },
    { name: 'lookup-certificate', command: lookupCertificate, args: ['9876543210', '--retries', '1e1'] },
    { name: 'lookup-certificate', command: lookupCertificate, args: ['9876543210', '--retries', '2.0'] },
    { name: 'lookup-certificate', command: lookupCertificate, args: ['9876543210', '--retry-delay', '1e3'] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retries', '-0'] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retry-delay', '-0'] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retries', '-0'] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retry-delay', '-0'] },
    { name: 'lookup-certificate', command: lookupCertificate, args: ['9876543210', '--retries', '-0'] },
    { name: 'lookup-certificate', command: lookupCertificate, args: ['9876543210', '--retry-delay', '-0'] },
  ])('$name refuses non-unsigned-base-10 retry flag args $args with [INVALID_ARG]', async ({ command, args }) => {
    const world = createWorld();
    const result = await command.run(args, world);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('[INVALID_ARG]');
    }
    expect(world.ctLogApi.requests()).toEqual([]);
  });
});

describe('lookup-certificate harness argument parsing (CL-1, D20)', () => {
  it('trims whitespace around a valid Certificate ID and rejects unknown flags or extra arguments', async () => {
    const world = createWorld();
    const trimmed = await lookupCertificate.run(['  9876543210  '], world);
    expect(trimmed.ok).toBe(true);
    if (trimmed.ok) {
      expect(trimmed.value[0]).toBe('id=9876543210');
      expect(trimmed.value[1]).toBe('url=https://crt.sh/?id=9876543210');
    }

    const unknownFlag = await lookupCertificate.run(['9876543210', '--bogus'], world);
    expect(unknownFlag).toEqual({ ok: false, error: 'unknown flag: "--bogus"' });

    const missingBase = await lookupCertificate.run(['9876543210', '--base-url'], world);
    expect(missingBase.ok).toBe(false);

    const extraArg = await lookupCertificate.run(['9876543210', 'extra'], world);
    expect(extraArg).toEqual({ ok: false, error: 'unexpected argument: "extra"' });
  });
});
