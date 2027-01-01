import { err, ok, type Result } from '../../src/shared/types.ts';
import type {
  PackageManifestInput,
  PackagingError,
  ReleaseDecision,
  ReleaseGateInput,
  TarballValidation,
  ValidatedManifest,
} from './nouns.ts';

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

const NODE_ENGINE_RE = /^>=\s*22(?:\.\d+(?:\.\d+)?)?$/;

export const REQUIRED_DIST_OUTPUTS = [
  'dist/index.js',
  'dist/mcp.js',
  'dist/lib.js',
  'dist/lib.d.ts',
  'dist/mcp/index.js',
  'dist/mcp/index.d.ts',
] as const;

export const REQUIRED_TARBALL_ENTRIES: readonly string[] = [
  'package.json',
  'README.md',
  'LICENSE',
  ...REQUIRED_DIST_OUTPUTS,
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
