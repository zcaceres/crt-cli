import { describe, expect, it } from 'vitest';
import { createWorld } from '../world.ts';
import { findSubdomains, searchCertificates } from './certificates.ts';

describe('certificate harness retry flag parsing (CS-3, D7)', () => {
  it.each([
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retries', ''] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retries', '   '] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retry-delay', ''] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retry-delay', '   '] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retries', ''] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retries', '   '] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retry-delay', ''] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retry-delay', '   '] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retries', '0x2'] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retries', '1e1'] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retries', '2.0'] },
    { name: 'search-certificates', command: searchCertificates, args: ['example.com', '--retry-delay', '1e3'] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retries', '0x2'] },
    { name: 'find-subdomains', command: findSubdomains, args: ['example.com', '--retry-delay', '1e3'] },
  ])('$name refuses non-base-10 retry flag args $args with [INVALID_ARG]', async ({ command, args }) => {
    const world = createWorld();
    const result = await command.run(args, world);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('[INVALID_ARG]');
    }
    expect(world.ctLogApi.requests()).toEqual([]);
  });
});
