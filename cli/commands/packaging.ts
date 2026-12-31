import {
  type ChecksumEntry,
  evaluateReleaseGate,
  formatChecksums,
  type PackageManifestInput,
  validateCiWorkflow,
  validateDockerfile,
  validatePackageManifest,
  validateTarballEntries,
  verifyChecksums,
} from '../../scripts/packaging/index.ts';
import { err, ok, type Result } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const createValidManifestFixture = (): PackageManifestInput => ({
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
});

const applyManifestOverrides = (args: readonly string[]): Result<PackageManifestInput, string> => {
  const base = createValidManifestFixture();
  const bin: Record<string, string> = { ...(base.bin ?? {}) };
  const exportsMap: Record<string, unknown> = { ...(base.exports ?? {}) };
  const engines: Record<string, string> = { ...(base.engines ?? {}) };
  let name = base.name;
  let version = base.version;
  let isPrivate = base.private;
  let type = base.type;
  let license = base.license;
  let main = base.main;
  let types = base.types;
  let files = base.files;

  for (const token of args) {
    const eq = token.indexOf('=');
    if (eq <= 0) {
      return err(`invalid manifest override "${token}"; expected key=value`);
    }
    const key = token.slice(0, eq);
    const val = token.slice(eq + 1);
    switch (key) {
      case 'name':
        name = val;
        break;
      case 'version':
        version = val;
        break;
      case 'private':
        isPrivate = val === 'true';
        break;
      case 'type':
        type = val;
        break;
      case 'license':
        license = val;
        break;
      case 'main':
        main = val;
        break;
      case 'types':
        types = val;
        break;
      case 'bin.crt':
        bin.crt = val;
        break;
      case 'bin.crt-mcp':
        bin['crt-mcp'] = val;
        break;
      case 'exports.root':
        exportsMap['.'] = val;
        break;
      case 'exports.mcp':
        exportsMap['./mcp'] = val;
        break;
      case 'files':
        files = val.length === 0 ? [] : val.split(',');
        break;
      case 'engines.node':
        engines.node = val;
        break;
      default:
        return err(`unknown manifest override key "${key}"`);
    }
  }

  return ok({
    ...(name !== undefined ? { name } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(isPrivate !== undefined ? { private: isPrivate } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(license !== undefined ? { license } : {}),
    ...(main !== undefined ? { main } : {}),
    ...(types !== undefined ? { types } : {}),
    bin,
    exports: exportsMap,
    ...(files !== undefined ? { files } : {}),
    engines,
  });
};

const parseChecksumPair = (token: string): ChecksumEntry | undefined => {
  const eq = token.indexOf('=');
  if (eq <= 0) return undefined;
  return { filename: token.slice(0, eq), sha256: token.slice(eq + 1) };
};

const DOCKERFILE_BASE = [
  'FROM oven/bun:1-slim AS builder',
  'WORKDIR /app',
  'COPY package.json bun.lock tsconfig.json tsconfig.build.json ./',
  'RUN bun install --frozen-lockfile',
  'COPY src ./src',
  'COPY scripts ./scripts',
  'RUN bun scripts/build.ts && rm -rf node_modules && bun install --frozen-lockfile --production',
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

const DOCKERFILE_PRESETS: Readonly<Record<string, string>> = {
  valid: DOCKERFILE_BASE,
  'single-stage':
    'FROM node:22-slim\nENV NODE_ENV=production\nUSER node\nEXPOSE 3000\nENTRYPOINT ["node", "dist/mcp.js"]',
  'root-user': DOCKERFILE_BASE.replace('USER node', 'USER root'),
  'missing-expose': DOCKERFILE_BASE.replace('EXPOSE 3000', ''),
  'wrong-entrypoint': DOCKERFILE_BASE.replace('ENTRYPOINT ["node", "dist/mcp.js"]', 'CMD ["node", "dist/index.js"]'),
};

const WORKFLOW_BASE = [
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

const WORKFLOW_PRESETS: Readonly<Record<string, string>> = {
  valid: WORKFLOW_BASE,
  'missing-docker-job': WORKFLOW_BASE.replace('  docker-smoke:\n    runs-on: ubuntu-latest\n', ''),
  'missing-node-matrix': WORKFLOW_BASE.replace('node-version: ["22", "24"]', 'node-version: ["22"]'),
  'missing-release-gate': WORKFLOW_BASE.replace(
    "    if: github.ref == 'refs/heads/main' && github.event_name == 'push'",
    '',
  ),
  'missing-checksums': WORKFLOW_BASE.replace('SHA256SUMS.txt', 'notes.txt'),
};

export const packaging: Command = {
  kind: 'tooling',
  summary: 'validate package manifest, tarball entries, release gate, checksums, Dockerfile, and CI workflow',
  usage:
    'packaging check-manifest [k=v ...] | check-tarball <entry ...> | release-gate <event> <ref> <version> [tags-csv] | checksums <format|verify> ... | check-dockerfile <preset> | check-workflow <preset>',
  run: async (args) => {
    const [sub, ...rest] = args;
    if (sub === 'check-manifest') {
      const manifestRes = applyManifestOverrides(rest);
      if (!manifestRes.ok) return err(manifestRes.error);
      const res = validatePackageManifest(manifestRes.value);
      if (!res.ok) return ok([`ERR [${res.error.code}]: ${res.error.message}`]);
      return ok([`OK manifest ${res.value.name}@${res.value.version}`]);
    }

    if (sub === 'check-tarball') {
      const res = validateTarballEntries(rest);
      if (!res.ok) return ok([`ERR [${res.error.code}]: ${res.error.message}`]);
      return ok([`OK tarball (${res.value.entryCount} entries)`]);
    }

    if (sub === 'release-gate') {
      const [eventName, ref, version, tagsCsv] = rest;
      if (eventName === undefined || ref === undefined || version === undefined) {
        return err('usage: packaging release-gate <event> <ref> <version> [tags-csv]');
      }
      const existingTags = tagsCsv !== undefined && tagsCsv.length > 0 ? tagsCsv.split(',') : [];
      const res = evaluateReleaseGate({ eventName, ref, version, existingTags });
      if (!res.ok) return ok([`ERR [${res.error.code}]: ${res.error.message}`]);
      if (res.value.kind === 'publish') {
        return ok([`PUBLISH ${res.value.tag} (${res.value.tarballName})`]);
      }
      return ok([`SKIP ${res.value.reason}`]);
    }

    if (sub === 'checksums') {
      const [action, ...items] = rest;
      if (action === 'format') {
        const entries: ChecksumEntry[] = [];
        for (const item of items) {
          const parsed = parseChecksumPair(item);
          if (parsed === undefined) return ok([`ERR [INVALID_CHECKSUM]: invalid checksum argument "${item}"`]);
          entries.push(parsed);
        }
        const res = formatChecksums(entries);
        if (!res.ok) return ok([`ERR [${res.error.code}]: ${res.error.message}`]);
        return ok(res.value.split('\n'));
      }

      if (action === 'verify') {
        const sepIdx = items.indexOf('actual');
        if (sepIdx === -1) {
          return err('usage: packaging checksums verify <file>=<sha> ... actual [file=<sha> ...]');
        }
        const expectedTokens = items.slice(0, sepIdx);
        const actualTokens = items.slice(sepIdx + 1);
        const expected: ChecksumEntry[] = [];
        for (const token of expectedTokens) {
          const parsed = parseChecksumPair(token);
          if (parsed === undefined) return ok([`ERR [INVALID_CHECKSUM]: invalid checksum argument "${token}"`]);
          expected.push(parsed);
        }
        const actual: Record<string, string> = {};
        for (const token of actualTokens) {
          const parsed = parseChecksumPair(token);
          if (parsed === undefined) return ok([`ERR [INVALID_CHECKSUM]: invalid checksum argument "${token}"`]);
          actual[parsed.filename] = parsed.sha256;
        }
        const res = verifyChecksums(expected, actual);
        if (!res.ok) return ok([`ERR [${res.error.code}]: ${res.error.message}`]);
        const noun = res.value === 1 ? 'file' : 'files';
        return ok([`OK checksums verified (${res.value} ${noun})`]);
      }

      return err('usage: packaging checksums <format|verify> ...');
    }

    if (sub === 'check-dockerfile') {
      const preset = rest[0];
      if (preset === undefined || !Object.hasOwn(DOCKERFILE_PRESETS, preset)) {
        return err('usage: packaging check-dockerfile <valid|single-stage|root-user|missing-expose|wrong-entrypoint>');
      }
      const content = DOCKERFILE_PRESETS[preset];
      if (content === undefined) {
        return err(`unknown dockerfile preset "${preset}"`);
      }
      const res = validateDockerfile(content);
      if (!res.ok) return ok([`ERR [${res.error.code}]: ${res.error.message}`]);
      return ok([`OK dockerfile (${res.value.baseImage}, user=${res.value.user}, port=${res.value.port})`]);
    }

    if (sub === 'check-workflow') {
      const preset = rest[0];
      if (preset === undefined || !Object.hasOwn(WORKFLOW_PRESETS, preset)) {
        return err(
          'usage: packaging check-workflow <valid|missing-docker-job|missing-node-matrix|missing-release-gate|missing-checksums>',
        );
      }
      const content = WORKFLOW_PRESETS[preset];
      if (content === undefined) {
        return err(`unknown workflow preset "${preset}"`);
      }
      const res = validateCiWorkflow(content);
      if (!res.ok) return ok([`ERR [${res.error.code}]: ${res.error.message}`]);
      return ok([`OK workflow (${res.value.ciJobs.length} ci jobs + version-gated release)`]);
    }

    return err(
      'usage: packaging check-manifest | check-tarball | release-gate | checksums | check-dockerfile | check-workflow',
    );
  },
};
