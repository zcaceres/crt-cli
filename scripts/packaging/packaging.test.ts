import { existsSync, readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type ChecksumEntry,
  evaluateReleaseGate,
  formatChecksums,
  type PackageManifestInput,
  parseChecksums,
  validateCiWorkflow,
  validateDockerfile,
  validatePackageManifest,
  validateTarballEntries,
  verifyChecksums,
} from './index.ts';

const VALID_MANIFEST: PackageManifestInput = {
  name: 'crt-cli',
  version: '2.0.0',
  type: 'module',
  license: 'MIT',
  main: './dist/lib.js',
  types: './dist/lib.d.ts',
  bin: {
    crt: './dist/index.js',
    'crt-mcp': './dist/mcp.js',
  },
  exports: {
    '.': {
      types: './dist/lib.d.ts',
      import: './dist/lib.js',
    },
    './mcp': {
      types: './dist/mcp/index.d.ts',
      import: './dist/mcp/index.js',
    },
  },
  files: ['dist', 'README.md', 'LICENSE'],
  engines: {
    node: '>=22',
  },
};

const VALID_TARBALL_ENTRIES: readonly string[] = [
  'package/package.json',
  'package/README.md',
  'package/LICENSE',
  'package/dist/index.js',
  'package/dist/mcp.js',
  'package/dist/lib.js',
  'package/dist/lib.d.ts',
  'package/dist/mcp/index.js',
  'package/dist/mcp/index.d.ts',
];

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

const hexCharArb = fc.constantFrom(...'0123456789abcdef'.split(''));
const sha256Arb = fc.array(hexCharArb, { minLength: 64, maxLength: 64 }).map((chars) => chars.join(''));
const safeFilenameArb = fc
  .stringMatching(/^[a-z0-9][a-z0-9._-]{0,30}$/)
  .filter((name) => !name.includes('..') && name !== '.');

describe('validatePackageManifest (RP-3, D10, D42, D45)', () => {
  it('accepts a valid publishable compiled manifest', () => {
    expect(validatePackageManifest(VALID_MANIFEST)).toEqual({
      ok: true,
      value: {
        name: 'crt-cli',
        version: '2.0.0',
        tag: 'v2.0.0',
        tarballName: 'crt-cli-2.0.0.tgz',
      },
    });
  });

  it('validates the live repository package.json manifest', () => {
    const raw = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as PackageManifestInput;
    const result = validatePackageManifest(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.name).toBe('crt-cli');
      expect(result.value.version).not.toBe('0.0.0');
    }
  });

  it('refuses private packages, invalid versions, uncompiled entrypoints, and incomplete files lists', () => {
    expect(validatePackageManifest({ ...VALID_MANIFEST, private: true })).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'package must not set private: true' },
    });

    expect(validatePackageManifest({ ...VALID_MANIFEST, version: '0.0.0' })).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'package version "0.0.0" is not a releasable SemVer version' },
    });

    expect(validatePackageManifest({ ...VALID_MANIFEST, version: 'v2.0.0' })).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'package version "v2.0.0" is not a releasable SemVer version' },
    });

    expect(validatePackageManifest({ ...VALID_MANIFEST, main: './src/lib.ts' })).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'main must point to ./dist/lib.js' },
    });

    expect(validatePackageManifest({ ...VALID_MANIFEST, types: './src/lib.ts' })).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'types must point to ./dist/lib.d.ts' },
    });

    expect(
      validatePackageManifest({
        ...VALID_MANIFEST,
        bin: { crt: './src/index.ts', 'crt-mcp': './dist/mcp.js' },
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'bin.crt must point to ./dist/index.js' },
    });

    expect(
      validatePackageManifest({
        ...VALID_MANIFEST,
        bin: { crt: './dist/index.js', 'crt-mcp': './src/mcp.ts' },
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'bin["crt-mcp"] must point to ./dist/mcp.js' },
    });

    expect(
      validatePackageManifest({
        ...VALID_MANIFEST,
        exports: { ...VALID_MANIFEST.exports, '.': './src/lib.ts' },
      }),
    ).toEqual({
      ok: false,
      error: {
        code: 'INVALID_MANIFEST',
        message: 'exports["."] must point to ./dist/lib.js with types ./dist/lib.d.ts',
      },
    });

    expect(
      validatePackageManifest({
        ...VALID_MANIFEST,
        exports: { ...VALID_MANIFEST.exports, './mcp': './src/mcp/index.ts' },
      }),
    ).toEqual({
      ok: false,
      error: {
        code: 'INVALID_MANIFEST',
        message: 'exports["./mcp"] must point to ./dist/mcp/index.js with types ./dist/mcp/index.d.ts',
      },
    });

    expect(validatePackageManifest({ ...VALID_MANIFEST, files: ['dist', 'README.md'] })).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'files must include dist, README.md, and LICENSE' },
    });

    expect(validatePackageManifest({ ...VALID_MANIFEST, license: 'UNLICENSED' })).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'license must be MIT' },
    });

    expect(validatePackageManifest({ ...VALID_MANIFEST, engines: { node: '>=18' } })).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'engines.node must require Node >=22' },
    });
  });

  it('refuses runtime non-array files and non-object manifests parsed from untrusted JSON', () => {
    const stringFilesManifest = JSON.parse(
      JSON.stringify({ ...VALID_MANIFEST, files: 'dist README.md LICENSE' }),
    ) as PackageManifestInput;
    expect(validatePackageManifest(stringFilesManifest)).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'files must include dist, README.md, and LICENSE' },
    });

    const numericFilesManifest = JSON.parse(JSON.stringify({ ...VALID_MANIFEST, files: 123 })) as PackageManifestInput;
    expect(validatePackageManifest(numericFilesManifest)).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'files must include dist, README.md, and LICENSE' },
    });

    const nullManifest = JSON.parse('null') as PackageManifestInput;
    expect(validatePackageManifest(nullManifest)).toEqual({
      ok: false,
      error: { code: 'INVALID_MANIFEST', message: 'package manifest must be a JSON object' },
    });
  });
});

describe('validateTarballEntries (RP-4, D10, D42, D45)', () => {
  it('accepts clean tarball entries with or without package/ prefix', () => {
    const result = validateTarballEntries(VALID_TARBALL_ENTRIES);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.entryCount).toBe(9);
      expect(result.value.normalizedEntries).toContain('dist/index.js');
      expect(result.value.normalizedEntries).toContain('LICENSE');
    }

    const bare = validateTarballEntries(VALID_TARBALL_ENTRIES.map((entry) => entry.replace(/^package\//, '')));
    expect(bare.ok).toBe(true);
  });

  it('refuses tarballs missing required entries', () => {
    expect(validateTarballEntries(['package/package.json', 'package/README.md', 'package/dist/index.js'])).toEqual({
      ok: false,
      error: {
        code: 'INVALID_TARBALL',
        message:
          'tarball is missing required entries: LICENSE, dist/mcp.js, dist/lib.js, dist/lib.d.ts, dist/mcp/index.js, dist/mcp/index.d.ts',
      },
    });
  });

  it('refuses tarballs leaking disallowed directories or test files', () => {
    expect(validateTarballEntries([...VALID_TARBALL_ENTRIES, 'package/legacy/README.md'])).toEqual({
      ok: false,
      error: { code: 'INVALID_TARBALL', message: 'tarball contains disallowed entries: legacy/README.md' },
    });

    expect(validateTarballEntries([...VALID_TARBALL_ENTRIES, 'package/dist/lib.test.js'])).toEqual({
      ok: false,
      error: { code: 'INVALID_TARBALL', message: 'tarball contains disallowed entries: dist/lib.test.js' },
    });

    expect(validateTarballEntries([...VALID_TARBALL_ENTRIES, 'package/./src/secret.ts'])).toEqual({
      ok: false,
      error: { code: 'INVALID_TARBALL', message: 'tarball contains disallowed entries: src/secret.ts' },
    });

    expect(validateTarballEntries([...VALID_TARBALL_ENTRIES, 'package/../legacy/README.md'])).toEqual({
      ok: false,
      error: { code: 'INVALID_TARBALL', message: 'tarball contains disallowed entries: ../legacy/README.md' },
    });

    expect(validateTarballEntries([...VALID_TARBALL_ENTRIES, 'package/dist/lib.test.js.map'])).toEqual({
      ok: false,
      error: { code: 'INVALID_TARBALL', message: 'tarball contains disallowed entries: dist/lib.test.js.map' },
    });
  });

  it('property (RP-4, D45): adding any disallowed path (including ./, ../, or test sourcemaps) is always refused', () => {
    const disallowedPrefixArb = fc.constantFrom(
      'src/',
      './src/',
      '../legacy/',
      'cli/',
      'docs/',
      'scenarios/',
      'legacy/',
      'notes/',
      'scripts/',
      '.github/',
    );
    fc.assert(
      fc.property(disallowedPrefixArb, safeFilenameArb, fc.boolean(), (prefix, file, withTestMap) => {
        const badPath = withTestMap ? `dist/${file}.test.js.map` : `${prefix}${file}`;
        const result = validateTarballEntries([...VALID_TARBALL_ENTRIES, `package/${badPath}`]);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe('INVALID_TARBALL');
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe('evaluateReleaseGate (RP-7, D45, D47)', () => {
  it('approves untagged pushes to main with valid non-zero SemVer', () => {
    expect(
      evaluateReleaseGate({
        eventName: 'push',
        ref: 'refs/heads/main',
        version: '2.0.0',
        existingTags: ['v1.0.0', 'v1.1.0'],
      }),
    ).toEqual({
      ok: true,
      value: { kind: 'publish', tag: 'v2.0.0', tarballName: 'crt-cli-2.0.0.tgz' },
    });
  });

  it('skips when tag exists, event is not push, or ref is not main', () => {
    expect(
      evaluateReleaseGate({
        eventName: 'push',
        ref: 'refs/heads/main',
        version: '2.0.0',
        existingTags: ['v1.0.0', 'v2.0.0'],
      }),
    ).toEqual({ ok: true, value: { kind: 'skip', reason: 'tag v2.0.0 already exists' } });

    expect(
      evaluateReleaseGate({
        eventName: 'pull_request',
        ref: 'refs/pull/53/merge',
        version: '2.0.0',
        existingTags: ['v1.0.0'],
      }),
    ).toEqual({ ok: true, value: { kind: 'skip', reason: 'event "pull_request" is not push' } });

    expect(
      evaluateReleaseGate({
        eventName: 'push',
        ref: 'refs/heads/feature-x',
        version: '2.0.0',
        existingTags: ['v1.0.0'],
      }),
    ).toEqual({ ok: true, value: { kind: 'skip', reason: 'ref "refs/heads/feature-x" is not refs/heads/main' } });
  });

  it('refuses 0.0.0 and invalid SemVer versions', () => {
    expect(
      evaluateReleaseGate({
        eventName: 'push',
        ref: 'refs/heads/main',
        version: '0.0.0',
        existingTags: [],
      }),
    ).toEqual({ ok: false, error: { code: 'UNRELEASABLE_VERSION', message: 'version "0.0.0" cannot be released' } });

    expect(
      evaluateReleaseGate({
        eventName: 'push',
        ref: 'refs/heads/main',
        version: 'not-semver',
        existingTags: [],
      }),
    ).toEqual({ ok: false, error: { code: 'INVALID_VERSION', message: 'invalid SemVer version "not-semver"' } });

    const numericVersion = JSON.parse('{"version": 200}') as { version: string };
    expect(
      evaluateReleaseGate({
        eventName: 'push',
        ref: 'refs/heads/main',
        version: numericVersion.version,
        existingTags: [],
      }),
    ).toEqual({ ok: false, error: { code: 'INVALID_VERSION', message: 'invalid SemVer version "200"' } });
  });

  it('property (RP-7, D47): never publishes on non-push, non-main, 0.0.0, existing tag, or malformed SemVer', () => {
    const semverArb = fc
      .tuple(
        fc.nat({ max: 20 }),
        fc.nat({ max: 20 }),
        fc.nat({ max: 20 }),
        fc.constantFrom('', '-rc.1', '-beta.2+build.9'),
      )
      .map(([maj, min, pat, suffix]) => `${maj}.${min}.${pat}${suffix}`);

    fc.assert(
      fc.property(
        fc.constantFrom('push', 'pull_request', 'workflow_dispatch'),
        fc.constantFrom('refs/heads/main', 'refs/heads/dev', 'refs/pull/1/merge'),
        fc.oneof(fc.constant('0.0.0'), semverArb),
        fc.boolean(),
        (eventName, ref, version, tagAlreadyExists) => {
          const existingTags = tagAlreadyExists ? [`v${version}`] : ['v0.1.0'];
          const result = evaluateReleaseGate({ eventName, ref, version, existingTags });
          if (version === '0.0.0') {
            expect(result).toEqual({
              ok: false,
              error: { code: 'UNRELEASABLE_VERSION', message: 'version "0.0.0" cannot be released' },
            });
            return;
          }
          expect(result.ok).toBe(true);
          if (!result.ok) return;

          const shouldPublish = eventName === 'push' && ref === 'refs/heads/main' && !tagAlreadyExists;
          if (shouldPublish) {
            expect(result.value).toEqual({
              kind: 'publish',
              tag: `v${version}`,
              tarballName: `crt-cli-${version}.tgz`,
            });
          } else {
            expect(result.value.kind).toBe('skip');
          }
        },
      ),
      { numRuns: 150 },
    );

    const malformedSemverArb = fc.oneof(
      fc.stringMatching(/^v\d+\.\d+\.\d+$/),
      fc.stringMatching(/^0\d+\.\d+\.\d+$/),
      fc.stringMatching(/^\d+\.\d+$/),
      fc.stringMatching(/^[a-z]{1,12}$/),
      fc.constant(''),
    );
    fc.assert(
      fc.property(malformedSemverArb, (badVersion) => {
        const result = evaluateReleaseGate({
          eventName: 'push',
          ref: 'refs/heads/main',
          version: badVersion,
          existingTags: [],
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe('INVALID_VERSION');
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('checksum manifest formatting, parsing, and verification (RP-8, D47)', () => {
  it('formats deterministically, parses back, and verifies matching assets', () => {
    const entries: readonly ChecksumEntry[] = [
      { filename: 'z-asset.tgz', sha256: SHA_B },
      { filename: 'crt-cli-2.0.0.tgz', sha256: SHA_A },
    ];
    const formatted = formatChecksums(entries);
    expect(formatted).toEqual({
      ok: true,
      value: `${SHA_A}  crt-cli-2.0.0.tgz\n${SHA_B}  z-asset.tgz`,
    });
    if (!formatted.ok) return;

    const parsed = parseChecksums(`${formatted.value}\n`);
    expect(parsed).toEqual({
      ok: true,
      value: [
        { filename: 'crt-cli-2.0.0.tgz', sha256: SHA_A },
        { filename: 'z-asset.tgz', sha256: SHA_B },
      ],
    });
    if (!parsed.ok) return;

    expect(verifyChecksums(parsed.value, { 'crt-cli-2.0.0.tgz': SHA_A, 'z-asset.tgz': SHA_B })).toEqual({
      ok: true,
      value: 2,
    });
  });

  it('sorts checksum filenames in deterministic ASCII code-point order', () => {
    const formatted = formatChecksums([
      { filename: 'a.tgz', sha256: SHA_A },
      { filename: 'B.tgz', sha256: SHA_B },
    ]);
    expect(formatted).toEqual({
      ok: true,
      value: `${SHA_B}  B.tgz\n${SHA_A}  a.tgz`,
    });
  });

  it('refuses mismatched digests, missing assets (including Object.prototype keys), duplicate expected filenames, and malformed digests or lines', () => {
    expect(verifyChecksums([{ filename: 'crt-cli-2.0.0.tgz', sha256: SHA_A }], { 'crt-cli-2.0.0.tgz': SHA_B })).toEqual(
      {
        ok: false,
        error: { code: 'CHECKSUM_MISMATCH', message: 'checksum mismatch for crt-cli-2.0.0.tgz' },
      },
    );

    expect(verifyChecksums([{ filename: 'crt-cli-2.0.0.tgz', sha256: SHA_A }], {})).toEqual({
      ok: false,
      error: { code: 'MISSING_ASSET', message: 'missing checksum asset crt-cli-2.0.0.tgz' },
    });

    expect(verifyChecksums([{ filename: 'toString', sha256: SHA_A }], {})).toEqual({
      ok: false,
      error: { code: 'MISSING_ASSET', message: 'missing checksum asset toString' },
    });

    expect(
      verifyChecksums(
        [
          { filename: 'crt-cli-2.0.0.tgz', sha256: SHA_A },
          { filename: 'crt-cli-2.0.0.tgz', sha256: SHA_A },
        ],
        { 'crt-cli-2.0.0.tgz': SHA_A },
      ),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_CHECKSUM', message: 'duplicate checksum filename "crt-cli-2.0.0.tgz"' },
    });

    expect(formatChecksums([{ filename: 'crt-cli-2.0.0.tgz', sha256: 'not-a-sha256' }])).toEqual({
      ok: false,
      error: { code: 'INVALID_CHECKSUM', message: 'invalid SHA-256 digest for crt-cli-2.0.0.tgz' },
    });

    expect(parseChecksums('bad line')).toEqual({
      ok: false,
      error: { code: 'INVALID_CHECKSUM', message: 'invalid checksum line: bad line' },
    });
  });

  it('property (RP-8, D47): formatChecksums and parseChecksums round-trip and are idempotent', () => {
    const entriesArb = fc
      .uniqueArray(fc.tuple(safeFilenameArb, sha256Arb), {
        minLength: 1,
        maxLength: 8,
        selector: ([filename]) => filename,
      })
      .map((pairs) => pairs.map(([filename, sha256]): ChecksumEntry => ({ filename, sha256 })));

    fc.assert(
      fc.property(entriesArb, (entries) => {
        const formatted = formatChecksums(entries);
        expect(formatted.ok).toBe(true);
        if (!formatted.ok) return;

        const parsed = parseChecksums(formatted.value);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;

        const expectedSorted = [...entries].sort((a, b) =>
          a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0,
        );
        expect(parsed.value).toEqual(expectedSorted);

        const reformatted = formatChecksums(parsed.value);
        expect(reformatted).toEqual(formatted);

        const actualMap = Object.fromEntries(entries.map((entry) => [entry.filename, entry.sha256]));
        expect(verifyChecksums(parsed.value, actualMap)).toEqual({ ok: true, value: entries.length });
      }),
      { numRuns: 150 },
    );
  });
});

const VALID_DOCKERFILE = [
  'FROM oven/bun:1-slim AS builder',
  'WORKDIR /app',
  'COPY package.json bun.lock tsconfig.json tsconfig.build.json ./',
  'RUN bun install --frozen-lockfile',
  'COPY src ./src',
  'COPY scripts ./scripts',
  'RUN bun run build && rm -rf node_modules && bun install --frozen-lockfile --production',
  '',
  'FROM node:22-slim AS runtime',
  'WORKDIR /app',
  'ENV NODE_ENV=production',
  'COPY --from=builder /app/package.json ./package.json',
  'COPY --from=builder /app/node_modules ./node_modules',
  'COPY --from=builder /app/dist ./dist',
  'USER node',
  'EXPOSE 3000',
  'ENTRYPOINT ["node", "dist/mcp.js"]',
].join('\n');

const VALID_WORKFLOW = [
  'name: CI',
  'on:',
  '  push:',
  '    branches: [main]',
  '  pull_request:',
  'jobs:',
  '  core:',
  '    runs-on: ubuntu-latest',
  '  node-smoke:',
  '    strategy:',
  '      matrix:',
  '        node-version: ["22", "24"]',
  '  npm-package:',
  '    runs-on: ubuntu-latest',
  '  docker-smoke:',
  '    runs-on: ubuntu-latest',
  '  release:',
  '    needs: [core, node-smoke, npm-package, docker-smoke]',
  "    if: github.ref == 'refs/heads/main' && github.event_name == 'push'",
  '    permissions:',
  '      contents: write',
  '    steps:',
  '      - run: echo SHA256SUMS.txt',
  '      - uses: softprops/action-gh-release@v3',
].join('\n');

describe('validateDockerfile (RP-5, RP-6, D46)', () => {
  it('accepts a valid multi-stage slim Node 22 non-root Dockerfile', () => {
    expect(validateDockerfile(VALID_DOCKERFILE)).toEqual({
      ok: true,
      value: {
        baseImage: 'node:22-slim',
        user: 'node',
        port: 3000,
        entrypoint: 'dist/mcp.js',
      },
    });
  });

  it('validates the live repository Dockerfile', () => {
    const content = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
    expect(validateDockerfile(content)).toEqual({
      ok: true,
      value: {
        baseImage: 'node:22-slim',
        user: 'node',
        port: 3000,
        entrypoint: 'dist/mcp.js',
      },
    });
  });

  it('refuses single-stage, root-user, missing-expose, and wrong-entrypoint Dockerfiles', () => {
    expect(validateDockerfile('FROM node:22-slim\nUSER node\nEXPOSE 3000\nENTRYPOINT ["node", "dist/mcp.js"]')).toEqual(
      {
        ok: false,
        error: {
          code: 'INVALID_DOCKERFILE',
          message: 'Dockerfile must use a multi-stage build ending in node:22-slim',
        },
      },
    );

    expect(validateDockerfile(VALID_DOCKERFILE.replace('USER node', 'USER root'))).toEqual({
      ok: false,
      error: {
        code: 'INVALID_DOCKERFILE',
        message: 'Dockerfile runtime stage must run as non-root USER node',
      },
    });

    expect(validateDockerfile(VALID_DOCKERFILE.replace('EXPOSE 3000', ''))).toEqual({
      ok: false,
      error: {
        code: 'INVALID_DOCKERFILE',
        message: 'Dockerfile must expose port 3000',
      },
    });

    expect(validateDockerfile(VALID_DOCKERFILE.replace('ENTRYPOINT ["node", "dist/mcp.js"]', 'CMD ["node"]'))).toEqual({
      ok: false,
      error: {
        code: 'INVALID_DOCKERFILE',
        message: 'Dockerfile must set ENTRYPOINT ["node", "dist/mcp.js"]',
      },
    });

    expect(validateDockerfile(VALID_DOCKERFILE.replace('ENV NODE_ENV=production', ''))).toEqual({
      ok: false,
      error: {
        code: 'INVALID_DOCKERFILE',
        message: 'Dockerfile runtime stage must set ENV NODE_ENV=production',
      },
    });

    expect(validateDockerfile(`${VALID_DOCKERFILE}\nENV NODE_ENV=development`)).toEqual({
      ok: false,
      error: {
        code: 'INVALID_DOCKERFILE',
        message: 'Dockerfile runtime stage must set ENV NODE_ENV=production',
      },
    });

    expect(validateDockerfile(`${VALID_DOCKERFILE}\nENTRYPOINT ["sh"]`)).toEqual({
      ok: false,
      error: {
        code: 'INVALID_DOCKERFILE',
        message: 'Dockerfile must set ENTRYPOINT ["node", "dist/mcp.js"]',
      },
    });

    expect(validateDockerfile(`${VALID_DOCKERFILE}\nUSER root`)).toEqual({
      ok: false,
      error: {
        code: 'INVALID_DOCKERFILE',
        message: 'Dockerfile runtime stage must run as non-root USER node',
      },
    });
  });

  it('property (RP-5, RP-6, D46): overriding final USER, ENV NODE_ENV, or ENTRYPOINT in runtime stage is always refused', () => {
    const nonNodeUserArb = fc
      .stringMatching(/^[a-z0-9][a-z0-9:_-]{0,15}$/)
      .filter((user) => user.toLowerCase() !== 'node')
      .map((user) => `USER ${user}`);
    const nonProdEnvArb = fc
      .stringMatching(/^[a-zA-Z0-9_-]{1,16}$/)
      .filter((envVal) => envVal.toLowerCase() !== 'production')
      .map((envVal) => `ENV NODE_ENV=${envVal}`);
    const wrongEntrypointArb = fc
      .stringMatching(/^[a-z0-9./_-]{1,20}$/)
      .filter((cmd) => cmd !== 'dist/mcp.js')
      .map((cmd) => `ENTRYPOINT ["node", "${cmd}"]`);

    fc.assert(
      fc.property(fc.oneof(nonNodeUserArb, nonProdEnvArb, wrongEntrypointArb), (overrideLine) => {
        const res = validateDockerfile(`${VALID_DOCKERFILE}\n${overrideLine}`);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('INVALID_DOCKERFILE');
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('validateCiWorkflow (RP-7, RP-8, D47)', () => {
  it('accepts a valid CI and version-gated release workflow', () => {
    expect(validateCiWorkflow(VALID_WORKFLOW)).toEqual({
      ok: true,
      value: {
        ciJobs: ['core', 'node-smoke', 'npm-package', 'docker-smoke'],
        hasReleaseJob: true,
      },
    });
  });

  it('validates the live repository .github/workflows/ci.yml', () => {
    const content = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    expect(validateCiWorkflow(content)).toEqual({
      ok: true,
      value: {
        ciJobs: ['core', 'node-smoke', 'npm-package', 'docker-smoke'],
        hasReleaseJob: true,
      },
    });
  });

  it('refuses workflows missing required jobs, Node 22/24 matrix, release gate, or checksum release publishing', () => {
    expect(validateCiWorkflow(VALID_WORKFLOW.replace('  docker-smoke:\n    runs-on: ubuntu-latest\n', ''))).toEqual({
      ok: false,
      error: {
        code: 'INVALID_WORKFLOW',
        message: 'CI workflow is missing required jobs: docker-smoke',
      },
    });

    expect(validateCiWorkflow(VALID_WORKFLOW.replace('node-version: ["22", "24"]', 'node-version: ["22"]'))).toEqual({
      ok: false,
      error: {
        code: 'INVALID_WORKFLOW',
        message: 'node-smoke job must test both Node 22 and Node 24',
      },
    });

    expect(
      validateCiWorkflow(
        VALID_WORKFLOW.replace("    if: github.ref == 'refs/heads/main' && github.event_name == 'push'", ''),
      ),
    ).toEqual({
      ok: false,
      error: {
        code: 'INVALID_WORKFLOW',
        message: 'release job must be gated on push to refs/heads/main with contents: write',
      },
    });

    expect(validateCiWorkflow(VALID_WORKFLOW.replace('SHA256SUMS.txt', 'notes.txt'))).toEqual({
      ok: false,
      error: {
        code: 'INVALID_WORKFLOW',
        message: 'release job must generate SHA256SUMS.txt and publish via action-gh-release',
      },
    });

    // Comments or unrelated numbers cannot satisfy node-version matrix, release gate, or permissions
    expect(
      validateCiWorkflow(
        VALID_WORKFLOW.replace(
          'node-version: ["22", "24"]',
          'node-version: ["22"]\n        # TODO: 24\n        run: echo 2400',
        ),
      ),
    ).toEqual({
      ok: false,
      error: {
        code: 'INVALID_WORKFLOW',
        message: 'node-smoke job must test both Node 22 and Node 24',
      },
    });

    expect(
      validateCiWorkflow(
        VALID_WORKFLOW.replace(
          "    if: github.ref == 'refs/heads/main' && github.event_name == 'push'",
          "    # if: github.ref == 'refs/heads/main' && github.event_name == 'push'",
        ),
      ),
    ).toEqual({
      ok: false,
      error: {
        code: 'INVALID_WORKFLOW',
        message: 'release job must be gated on push to refs/heads/main with contents: write',
      },
    });

    expect(
      validateCiWorkflow(
        VALID_WORKFLOW.replace(
          "    if: github.ref == 'refs/heads/main' && github.event_name == 'push'",
          "    if: github.ref == 'refs/heads/main' || github.event_name == 'push'",
        ),
      ),
    ).toEqual({
      ok: false,
      error: {
        code: 'INVALID_WORKFLOW',
        message: 'release job must be gated on push to refs/heads/main with contents: write',
      },
    });

    expect(
      validateCiWorkflow(VALID_WORKFLOW.replace('    needs: [core, node-smoke, npm-package, docker-smoke]\n', '')),
    ).toEqual({
      ok: false,
      error: {
        code: 'INVALID_WORKFLOW',
        message: 'release job must depend on core, node-smoke, npm-package, and docker-smoke',
      },
    });
  });

  it('property (RP-7, D47): any proper subset of required CI jobs in release needs is refused in inline or block YAML', () => {
    const ciJobs = ['core', 'node-smoke', 'npm-package', 'docker-smoke'] as const;
    fc.assert(
      fc.property(fc.subarray([...ciJobs], { minLength: 0, maxLength: 3 }), fc.boolean(), (subset, useBlockList) => {
        const replacement = useBlockList
          ? subset.length === 0
            ? 'needs: []'
            : `needs:\n${subset.map((job) => `      - ${job}`).join('\n')}`
          : `needs: [${subset.join(', ')}]`;
        const mutated = VALID_WORKFLOW.replace('needs: [core, node-smoke, npm-package, docker-smoke]', replacement);
        const res = validateCiWorkflow(mutated);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('INVALID_WORKFLOW');
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('root documentation files (RP-4, D45)', () => {
  it('includes MIT LICENSE, README.md covering all surfaces and Docker, and CHANGELOG.md for 2.0.0', () => {
    const licenseUrl = new URL('../../LICENSE', import.meta.url);
    const readmeUrl = new URL('../../README.md', import.meta.url);
    const changelogUrl = new URL('../../CHANGELOG.md', import.meta.url);
    expect(existsSync(licenseUrl)).toBe(true);
    expect(existsSync(readmeUrl)).toBe(true);
    expect(existsSync(changelogUrl)).toBe(true);

    const license = readFileSync(licenseUrl, 'utf8');
    expect(license).toContain('MIT License');

    const readme = readFileSync(readmeUrl, 'utf8');
    expect(readme).toContain('npx -p crt-cli crt search');
    expect(readme).toContain('"-p", "crt-cli", "crt-mcp"');
    expect(readme).toContain('crt search');
    expect(readme).toContain('crt-mcp');
    expect(readme).toContain('--http');
    expect(readme).toContain('crt-cli/mcp');
    expect(readme).toContain('Docker');

    const changelog = readFileSync(changelogUrl, 'utf8');
    expect(changelog).toContain('## [2.0.0]');
    expect(changelog).toContain('## [1.1.0]');
    expect(changelog).toContain('## [1.0.0]');
  });
});
