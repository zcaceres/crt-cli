import { err, ok, type Result } from '../../src/shared/types.ts';
import type {
  ChecksumEntry,
  PackageManifestInput,
  PackagingError,
  ReleaseDecision,
  ReleaseGateInput,
  TarballValidation,
  ValidatedDockerfile,
  ValidatedManifest,
  ValidatedWorkflow,
} from './nouns.ts';

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SAFE_FILENAME_RE = /^[A-Za-z0-9._-]+$/;
const NODE_ENGINE_RE = /^>=\s*22(?:\.\d+(?:\.\d+)?)?$/;

export const REQUIRED_TARBALL_ENTRIES: readonly string[] = [
  'package.json',
  'README.md',
  'LICENSE',
  'dist/index.js',
  'dist/mcp.js',
  'dist/lib.js',
  'dist/lib.d.ts',
  'dist/mcp/index.js',
  'dist/mcp/index.d.ts',
];

const DISALLOWED_TARBALL_PREFIXES: readonly string[] = [
  'src/',
  'cli/',
  'docs/',
  'scenarios/',
  'legacy/',
  'notes/',
  'scripts/',
  '.github/',
];

const isValidSemVer = (value: string): boolean => SEMVER_RE.test(value);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasExportPair = (value: unknown, expectedTypes: string, expectedImport: string): boolean => {
  if (!isRecord(value)) return false;
  return value.types === expectedTypes && value.import === expectedImport;
};

/** Validate a publishable compiled `crt-cli` package manifest (RP-3, D10, D42, D45). */
export const validatePackageManifest = (manifest: PackageManifestInput): Result<ValidatedManifest, PackagingError> => {
  if (!isRecord(manifest)) {
    return err({ code: 'INVALID_MANIFEST', message: 'package manifest must be a JSON object' });
  }
  if (manifest.name !== 'crt-cli') {
    return err({ code: 'INVALID_MANIFEST', message: 'package name must be "crt-cli"' });
  }
  if (manifest.private === true) {
    return err({ code: 'INVALID_MANIFEST', message: 'package must not set private: true' });
  }
  const version = typeof manifest.version === 'string' ? manifest.version : '';
  if (!isValidSemVer(version) || version === '0.0.0') {
    return err({
      code: 'INVALID_MANIFEST',
      message: `package version "${typeof manifest.version === 'string' ? version : String(manifest.version ?? '')}" is not a releasable SemVer version`,
    });
  }
  if (manifest.type !== 'module') {
    return err({ code: 'INVALID_MANIFEST', message: 'package type must be "module"' });
  }
  if (manifest.license !== 'MIT') {
    return err({ code: 'INVALID_MANIFEST', message: 'license must be MIT' });
  }
  const nodeEngine = typeof manifest.engines?.node === 'string' ? manifest.engines.node : '';
  if (!NODE_ENGINE_RE.test(nodeEngine)) {
    return err({ code: 'INVALID_MANIFEST', message: 'engines.node must require Node >=22' });
  }
  if (manifest.main !== './dist/lib.js') {
    return err({ code: 'INVALID_MANIFEST', message: 'main must point to ./dist/lib.js' });
  }
  if (manifest.types !== './dist/lib.d.ts') {
    return err({ code: 'INVALID_MANIFEST', message: 'types must point to ./dist/lib.d.ts' });
  }
  if (manifest.bin?.crt !== './dist/index.js') {
    return err({ code: 'INVALID_MANIFEST', message: 'bin.crt must point to ./dist/index.js' });
  }
  if (manifest.bin?.['crt-mcp'] !== './dist/mcp.js') {
    return err({ code: 'INVALID_MANIFEST', message: 'bin["crt-mcp"] must point to ./dist/mcp.js' });
  }
  if (!hasExportPair(manifest.exports?.['.'], './dist/lib.d.ts', './dist/lib.js')) {
    return err({
      code: 'INVALID_MANIFEST',
      message: 'exports["."] must point to ./dist/lib.js with types ./dist/lib.d.ts',
    });
  }
  if (!hasExportPair(manifest.exports?.['./mcp'], './dist/mcp/index.d.ts', './dist/mcp/index.js')) {
    return err({
      code: 'INVALID_MANIFEST',
      message: 'exports["./mcp"] must point to ./dist/mcp/index.js with types ./dist/mcp/index.d.ts',
    });
  }
  const files = manifest.files;
  if (
    !Array.isArray(files) ||
    !files.every((entry) => typeof entry === 'string') ||
    !files.includes('dist') ||
    !files.includes('README.md') ||
    !files.includes('LICENSE')
  ) {
    return err({
      code: 'INVALID_MANIFEST',
      message: 'files must include dist, README.md, and LICENSE',
    });
  }
  return ok({
    name: manifest.name,
    version,
    tag: `v${version}`,
    tarballName: `${manifest.name}-${version}.tgz`,
  });
};

const normalizeTarballPath = (entry: string): string =>
  entry
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^package\//, '')
    .replace(/^(?:\.\/)+/, '');

const isDisallowedTarballPath = (normalized: string): boolean => {
  if (
    normalized.startsWith('/') ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../') ||
    normalized.endsWith('/..')
  ) {
    return true;
  }
  if (DISALLOWED_TARBALL_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return true;
  }
  return /\.(?:test|spec)\.(?:d\.)?[cm]?[jt]sx?(?:\.map)?$/.test(normalized);
};

/** Validate npm tarball file entries for required release files and disallowed leaks (RP-4, D10, D42, D45). */
export const validateTarballEntries = (entries: readonly string[]): Result<TarballValidation, PackagingError> => {
  const normalizedEntries = entries.map(normalizeTarballPath).filter((entry) => entry.length > 0);
  const entrySet = new Set(normalizedEntries);

  const disallowed = normalizedEntries.filter(isDisallowedTarballPath);
  if (disallowed.length > 0) {
    return err({
      code: 'INVALID_TARBALL',
      message: `tarball contains disallowed entries: ${disallowed.join(', ')}`,
    });
  }

  const missing = REQUIRED_TARBALL_ENTRIES.filter((required) => !entrySet.has(required));
  if (missing.length > 0) {
    return err({
      code: 'INVALID_TARBALL',
      message: `tarball is missing required entries: ${missing.join(', ')}`,
    });
  }

  return ok({
    entryCount: normalizedEntries.length,
    normalizedEntries,
  });
};

/** Evaluate whether a workflow event and package version should publish a GitHub Release (RP-7, D45, D47). */
export const evaluateReleaseGate = (input: ReleaseGateInput): Result<ReleaseDecision, PackagingError> => {
  if (typeof input.version !== 'string') {
    return err({
      code: 'INVALID_VERSION',
      message: `invalid SemVer version "${String(input.version)}"`,
    });
  }
  const version = input.version.trim();
  if (!isValidSemVer(version)) {
    return err({
      code: 'INVALID_VERSION',
      message: `invalid SemVer version "${version}"`,
    });
  }
  if (version === '0.0.0') {
    return err({
      code: 'UNRELEASABLE_VERSION',
      message: 'version "0.0.0" cannot be released',
    });
  }
  if (input.eventName !== 'push') {
    return ok({
      kind: 'skip',
      reason: `event "${input.eventName}" is not push`,
    });
  }
  if (input.ref !== 'refs/heads/main') {
    return ok({
      kind: 'skip',
      reason: `ref "${input.ref}" is not refs/heads/main`,
    });
  }
  const tag = `v${version}`;
  if (input.existingTags.includes(tag)) {
    return ok({
      kind: 'skip',
      reason: `tag ${tag} already exists`,
    });
  }
  return ok({
    kind: 'publish',
    tag,
    tarballName: `crt-cli-${version}.tgz`,
  });
};

const isValidChecksumFilename = (filename: string): boolean =>
  filename.length > 0 && filename !== '.' && !filename.includes('..') && SAFE_FILENAME_RE.test(filename);

/** Format a deterministic `SHA256SUMS.txt` manifest sorted by filename (RP-8, D47). */
export const formatChecksums = (entries: readonly ChecksumEntry[]): Result<string, PackagingError> => {
  if (entries.length === 0) {
    return err({
      code: 'INVALID_CHECKSUM',
      message: 'checksum manifest requires at least one entry',
    });
  }
  const seen = new Set<string>();
  const validated: ChecksumEntry[] = [];
  for (const entry of entries) {
    if (!isValidChecksumFilename(entry.filename)) {
      return err({
        code: 'INVALID_CHECKSUM',
        message: `invalid checksum filename "${entry.filename}"`,
      });
    }
    if (!SHA256_HEX_RE.test(entry.sha256)) {
      return err({
        code: 'INVALID_CHECKSUM',
        message: `invalid SHA-256 digest for ${entry.filename}`,
      });
    }
    if (seen.has(entry.filename)) {
      return err({
        code: 'INVALID_CHECKSUM',
        message: `duplicate checksum filename "${entry.filename}"`,
      });
    }
    seen.add(entry.filename);
    validated.push(entry);
  }
  validated.sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
  return ok(validated.map((entry) => `${entry.sha256}  ${entry.filename}`).join('\n'));
};

/** Parse a `SHA256SUMS.txt` manifest into validated checksum entries (RP-8, D47). */
export const parseChecksums = (text: string): Result<readonly ChecksumEntry[], PackagingError> => {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  if (normalized.length === 0) {
    return err({
      code: 'INVALID_CHECKSUM',
      message: 'checksum manifest is empty',
    });
  }
  const lines = normalized.split('\n');
  const seen = new Set<string>();
  const entries: ChecksumEntry[] = [];
  for (const line of lines) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!match) {
      return err({
        code: 'INVALID_CHECKSUM',
        message: `invalid checksum line: ${line}`,
      });
    }
    const sha256 = match[1];
    const filename = match[2];
    if (sha256 === undefined || filename === undefined || !isValidChecksumFilename(filename)) {
      return err({
        code: 'INVALID_CHECKSUM',
        message: `invalid checksum line: ${line}`,
      });
    }
    if (seen.has(filename)) {
      return err({
        code: 'INVALID_CHECKSUM',
        message: `duplicate checksum filename "${filename}"`,
      });
    }
    seen.add(filename);
    entries.push({ filename, sha256 });
  }
  return ok(entries);
};

/** Verify expected checksum entries against computed SHA-256 digests (RP-8, D47). */
export const verifyChecksums = (
  expected: readonly ChecksumEntry[],
  actual: Readonly<Record<string, string>>,
): Result<number, PackagingError> => {
  if (expected.length === 0) {
    return err({
      code: 'INVALID_CHECKSUM',
      message: 'checksum manifest requires at least one entry',
    });
  }
  const seen = new Set<string>();
  for (const entry of expected) {
    if (!isValidChecksumFilename(entry.filename)) {
      return err({
        code: 'INVALID_CHECKSUM',
        message: `invalid checksum filename "${entry.filename}"`,
      });
    }
    if (!SHA256_HEX_RE.test(entry.sha256)) {
      return err({
        code: 'INVALID_CHECKSUM',
        message: `invalid SHA-256 digest for ${entry.filename}`,
      });
    }
    if (seen.has(entry.filename)) {
      return err({
        code: 'INVALID_CHECKSUM',
        message: `duplicate checksum filename "${entry.filename}"`,
      });
    }
    seen.add(entry.filename);
    if (!Object.hasOwn(actual, entry.filename)) {
      return err({
        code: 'MISSING_ASSET',
        message: `missing checksum asset ${entry.filename}`,
      });
    }
    const actualDigest = actual[entry.filename];
    if (actualDigest === undefined) {
      return err({
        code: 'MISSING_ASSET',
        message: `missing checksum asset ${entry.filename}`,
      });
    }
    if (!SHA256_HEX_RE.test(actualDigest) || actualDigest !== entry.sha256) {
      return err({
        code: 'CHECKSUM_MISMATCH',
        message: `checksum mismatch for ${entry.filename}`,
      });
    }
  }
  return ok(expected.length);
};

const DOCKER_ENTRYPOINT_RE = /^ENTRYPOINT\s*\[\s*"node"\s*,\s*"dist\/mcp\.js"\s*\]$/i;
const DOCKER_RUNTIME_FROM_RE = /^FROM\s+node:22-slim(?:\s+AS\s+\S+)?$/i;
const DOCKER_ENV_PROD_RE = /^ENV\s+NODE_ENV(?:=|\s+)production$/i;
const DOCKER_EXPOSE_3000_RE = /^EXPOSE\s+3000(?:\/tcp)?$/i;

/** Validate the multi-stage slim Node 22 non-root Dockerfile contract (RP-5, RP-6, D46). */
export const validateDockerfile = (content: string): Result<ValidatedDockerfile, PackagingError> => {
  const lines = content
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  const fromIndices: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (/^FROM\s+/i.test(lines[i] ?? '')) {
      fromIndices.push(i);
    }
  }

  const lastFromIndex = fromIndices.at(-1);
  if (fromIndices.length < 2 || lastFromIndex === undefined) {
    return err({
      code: 'INVALID_DOCKERFILE',
      message: 'Dockerfile must use a multi-stage build ending in node:22-slim',
    });
  }

  const runtimeStage = lines.slice(lastFromIndex);
  if (!DOCKER_RUNTIME_FROM_RE.test(runtimeStage[0] ?? '')) {
    return err({
      code: 'INVALID_DOCKERFILE',
      message: 'Dockerfile must use a multi-stage build ending in node:22-slim',
    });
  }

  const userLines = runtimeStage.filter((line) => /^USER\s+/i.test(line));
  const lastUser = userLines.at(-1);
  const hasRootUser = userLines.some((line) => /^USER\s+(?:root|0)(?::|$)/i.test(line));
  if (hasRootUser || lastUser === undefined || !/^USER\s+node$/i.test(lastUser)) {
    return err({
      code: 'INVALID_DOCKERFILE',
      message: 'Dockerfile runtime stage must run as non-root USER node',
    });
  }

  const nodeEnvLines = runtimeStage.filter((line) => /^ENV\s+NODE_ENV(?:=|\s+)/i.test(line));
  const lastNodeEnv = nodeEnvLines.at(-1);
  if (lastNodeEnv === undefined || !DOCKER_ENV_PROD_RE.test(lastNodeEnv)) {
    return err({
      code: 'INVALID_DOCKERFILE',
      message: 'Dockerfile runtime stage must set ENV NODE_ENV=production',
    });
  }

  if (!runtimeStage.some((line) => DOCKER_EXPOSE_3000_RE.test(line))) {
    return err({
      code: 'INVALID_DOCKERFILE',
      message: 'Dockerfile must expose port 3000',
    });
  }

  const entrypointLines = runtimeStage.filter((line) => /^ENTRYPOINT\s+/i.test(line));
  const lastEntrypoint = entrypointLines.at(-1);
  if (lastEntrypoint === undefined || !DOCKER_ENTRYPOINT_RE.test(lastEntrypoint)) {
    return err({
      code: 'INVALID_DOCKERFILE',
      message: 'Dockerfile must set ENTRYPOINT ["node", "dist/mcp.js"]',
    });
  }

  return ok({
    baseImage: 'node:22-slim',
    user: 'node',
    port: 3000,
    entrypoint: 'dist/mcp.js',
  });
};

const REQUIRED_CI_JOBS = ['core', 'node-smoke', 'npm-package', 'docker-smoke'] as const;
const REQUIRED_WORKFLOW_JOBS = [...REQUIRED_CI_JOBS, 'release'] as const;

/** Strip full-line `#` YAML comments and unquoted trailing ` #...` comments. */
const stripYamlComments = (text: string): string =>
  text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      if (/^\s*#/.test(line)) return '';
      let inSingle = false;
      let inDouble = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === "'" && !inDouble) inSingle = !inSingle;
        else if (ch === '"' && !inSingle) inDouble = !inDouble;
        else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1] ?? ''))) {
          return line.slice(0, i).trimEnd();
        }
      }
      return line;
    })
    .join('\n');

const extractYamlListValues = (jobBody: string, key: string): readonly string[] => {
  const lines = jobBody.split('\n');
  const keyPattern = new RegExp(`^(\\s*)${key}\\s*:\\s*(.*)$`);
  for (let i = 0; i < lines.length; i += 1) {
    const match = keyPattern.exec(lines[i] ?? '');
    if (!match) continue;
    const baseIndent = (match[1] ?? '').length;
    const rest = (match[2] ?? '').trim();
    if (rest.startsWith('[') && rest.endsWith(']')) {
      return rest
        .slice(1, -1)
        .split(',')
        .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
        .filter((item) => item.length > 0);
    }
    if (rest.length > 0) {
      return [rest.replace(/^['"]|['"]$/g, '')];
    }
    const items: string[] = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j] ?? '';
      if (next.trim().length === 0) continue;
      const indent = (/^\s*/.exec(next)?.[0] ?? '').length;
      if (indent <= baseIndent) break;
      const itemMatch = /^\s*-\s+(.+)$/.exec(next);
      if (itemMatch?.[1] !== undefined) {
        items.push(itemMatch[1].trim().replace(/^['"]|['"]$/g, ''));
      }
    }
    return items;
  }
  return [];
};

const extractWorkflowJobs = (content: string): ReadonlyMap<string, string> => {
  const lines = stripYamlComments(content).split('\n');
  const jobsStart = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsStart === -1) return new Map();

  const jobs = new Map<string, string[]>();
  let currentJob: string | undefined;
  for (let i = jobsStart + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (/^\S/.test(line)) {
      break;
    }
    const jobMatch = /^ {2}([a-zA-Z0-9_-]+):\s*$/.exec(line);
    if (jobMatch?.[1] !== undefined) {
      currentJob = jobMatch[1];
      jobs.set(currentJob, []);
      continue;
    }
    if (currentJob !== undefined) {
      jobs.get(currentJob)?.push(line);
    }
  }
  return new Map([...jobs.entries()].map(([name, bodyLines]) => [name, bodyLines.join('\n')]));
};

/** Validate the GitHub Actions CI verification and version-gated release workflow contract (RP-7, RP-8, D47). */
export const validateCiWorkflow = (content: string): Result<ValidatedWorkflow, PackagingError> => {
  const jobs = extractWorkflowJobs(content);
  const missingJobs = REQUIRED_WORKFLOW_JOBS.filter((job) => !jobs.has(job));
  if (missingJobs.length > 0) {
    return err({
      code: 'INVALID_WORKFLOW',
      message: `CI workflow is missing required jobs: ${missingJobs.join(', ')}`,
    });
  }

  const nodeSmoke = jobs.get('node-smoke') ?? '';
  const nodeVersions = extractYamlListValues(nodeSmoke, 'node-version');
  if (!nodeVersions.includes('22') || !nodeVersions.includes('24')) {
    return err({
      code: 'INVALID_WORKFLOW',
      message: 'node-smoke job must test both Node 22 and Node 24',
    });
  }

  const releaseJob = jobs.get('release') ?? '';
  const releaseNeeds = extractYamlListValues(releaseJob, 'needs');
  if (!REQUIRED_CI_JOBS.every((job) => releaseNeeds.includes(job))) {
    return err({
      code: 'INVALID_WORKFLOW',
      message: 'release job must depend on core, node-smoke, npm-package, and docker-smoke',
    });
  }

  const releaseIfLine = releaseJob
    .split('\n')
    .map((line) => line.trim())
    .find((line) => /^if\s*:/.test(line));
  const hasMainAndPushGate =
    releaseIfLine !== undefined &&
    !releaseIfLine.includes('||') &&
    /&&/.test(releaseIfLine) &&
    /github\.ref\s*==\s*['"]refs\/heads\/main['"]/.test(releaseIfLine) &&
    /github\.event_name\s*==\s*['"]push['"]/.test(releaseIfLine);
  const hasContentsWrite = /^\s*contents:\s*write\s*$/m.test(releaseJob);
  if (!hasMainAndPushGate || !hasContentsWrite) {
    return err({
      code: 'INVALID_WORKFLOW',
      message: 'release job must be gated on push to refs/heads/main with contents: write',
    });
  }

  const hasChecksumsAndReleaseAction =
    releaseJob.includes('SHA256SUMS.txt') && releaseJob.includes('action-gh-release');
  if (!hasChecksumsAndReleaseAction) {
    return err({
      code: 'INVALID_WORKFLOW',
      message: 'release job must generate SHA256SUMS.txt and publish via action-gh-release',
    });
  }

  return ok({
    ciJobs: ['core', 'node-smoke', 'npm-package', 'docker-smoke'],
    hasReleaseJob: true,
  });
};
