import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { err, ok, type Result } from '../src/shared/types.ts';
import {
  type ChecksumEntry,
  evaluateReleaseGate,
  formatChecksums,
  type PackageManifestInput,
  type PackagingError,
  parseChecksums,
  validatePackageManifest,
  validateTarballEntries,
  verifyChecksums,
} from './packaging/index.ts';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

const PackageManifestBoundarySchema = z.object({
  name: z.string().optional(),
  version: z.string().optional(),
  private: z.boolean().optional(),
  type: z.string().optional(),
  license: z.string().optional(),
  main: z.string().optional(),
  types: z.string().optional(),
  bin: z.record(z.string(), z.string()).optional(),
  exports: z.record(z.string(), z.unknown()).optional(),
  files: z.array(z.string()).optional(),
  engines: z.record(z.string(), z.string()).optional(),
});

const formatErrorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const readPackageManifest = (): Result<PackageManifestInput, PackagingError> => {
  let rawText: string;
  try {
    rawText = readFileSync(resolve(repoRoot, 'package.json'), 'utf8');
  } catch (error) {
    return err({ code: 'INVALID_MANIFEST', message: `failed to read package.json: ${formatErrorMessage(error)}` });
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (error) {
    return err({ code: 'INVALID_MANIFEST', message: `invalid JSON in package.json: ${formatErrorMessage(error)}` });
  }
  const parsed = PackageManifestBoundarySchema.safeParse(parsedJson);
  if (!parsed.success) {
    return err({
      code: 'INVALID_MANIFEST',
      message: `invalid package.json field types: ${parsed.error.issues.map((issue) => issue.path.join('.') || 'root').join(', ')}`,
    });
  }
  const data = parsed.data;
  return ok({
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.version !== undefined ? { version: data.version } : {}),
    ...(data.private !== undefined ? { private: data.private } : {}),
    ...(data.type !== undefined ? { type: data.type } : {}),
    ...(data.license !== undefined ? { license: data.license } : {}),
    ...(data.main !== undefined ? { main: data.main } : {}),
    ...(data.types !== undefined ? { types: data.types } : {}),
    ...(data.bin !== undefined ? { bin: data.bin } : {}),
    ...(data.exports !== undefined ? { exports: data.exports } : {}),
    ...(data.files !== undefined ? { files: data.files } : {}),
    ...(data.engines !== undefined ? { engines: data.engines } : {}),
  });
};

const parseReleaseGateArgs = (
  args: readonly string[],
): Result<
  {
    readonly eventName: string;
    readonly ref: string;
    readonly tagsRaw: string;
    readonly githubOutput?: string;
  },
  string
> => {
  let eventName = '';
  let ref = '';
  let tagsRaw = '';
  let githubOutput: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) continue;
    if (token === '--event' || token === '--ref' || token === '--tags' || token === '--github-output') {
      const value = args[i + 1];
      if (value === undefined || value.startsWith('--')) {
        return err(`Missing value for ${token}`);
      }
      i += 1;
      if (token === '--event') eventName = value;
      else if (token === '--ref') ref = value;
      else if (token === '--tags') tagsRaw = value;
      else githubOutput = value;
      continue;
    }
    return err(`Unknown argument "${token}"`);
  }

  return ok({
    eventName,
    ref,
    tagsRaw,
    ...(githubOutput !== undefined ? { githubOutput } : {}),
  });
};

const parseChecksumsArgs = (
  args: readonly string[],
): Result<{ readonly outPath?: string; readonly filePaths: readonly string[] }, string> => {
  let outPath: string | undefined;
  const filePaths: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) continue;
    if (token === '--out') {
      const value = args[i + 1];
      if (value === undefined || value.length === 0 || value.startsWith('--')) {
        return err('Missing value for --out');
      }
      outPath = value;
      i += 1;
      continue;
    }
    if (token.startsWith('--')) {
      return err(`Unknown argument "${token}"`);
    }
    filePaths.push(token);
  }

  return ok({
    ...(outPath !== undefined ? { outPath } : {}),
    filePaths,
  });
};

const run = (): number => {
  const [subcommand, ...rest] = process.argv.slice(2);

  if (subcommand === 'check-manifest') {
    const manifestRes = readPackageManifest();
    if (!manifestRes.ok) {
      process.stderr.write(`Error [${manifestRes.error.code}]: ${manifestRes.error.message}\n`);
      return 1;
    }
    const result = validatePackageManifest(manifestRes.value);
    if (!result.ok) {
      process.stderr.write(`Error [${result.error.code}]: ${result.error.message}\n`);
      return 1;
    }
    process.stdout.write(`Manifest valid: ${result.value.name}@${result.value.version}\n`);
    return 0;
  }

  if (subcommand === 'release-gate') {
    const parsedArgs = parseReleaseGateArgs(rest);
    if (!parsedArgs.ok) {
      process.stderr.write(`Error [INVALID_ARG]: ${parsedArgs.error}\n`);
      return 1;
    }
    const manifestRes = readPackageManifest();
    if (!manifestRes.ok) {
      process.stderr.write(`Error [${manifestRes.error.code}]: ${manifestRes.error.message}\n`);
      return 1;
    }
    const { eventName, ref, tagsRaw, githubOutput } = parsedArgs.value;
    const existingTags = tagsRaw
      .split(/[\n,]/)
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
    const version = manifestRes.value.version ?? '';

    const gate = evaluateReleaseGate({ eventName, ref, version, existingTags });
    if (!gate.ok) {
      process.stderr.write(`Error [${gate.error.code}]: ${gate.error.message}\n`);
      return 1;
    }

    if (gate.value.kind === 'publish') {
      if (githubOutput !== undefined) {
        appendFileSync(
          githubOutput,
          `should_release=true\ntag=${gate.value.tag}\ntarball=${gate.value.tarballName}\n`,
          'utf8',
        );
      }
      process.stdout.write(`${JSON.stringify(gate.value)}\n`);
      return 0;
    }

    if (githubOutput !== undefined) {
      appendFileSync(githubOutput, `should_release=false\nreason=${gate.value.reason}\n`, 'utf8');
    }
    process.stdout.write(`${JSON.stringify(gate.value)}\n`);
    return 0;
  }

  if (subcommand === 'check-tarball') {
    const tarballPath = rest[0];
    if (tarballPath === undefined) {
      process.stderr.write('Usage: scripts/release-artifacts.ts check-tarball <path-to-tgz>\n');
      return 1;
    }
    let tarOutput: string;
    try {
      tarOutput = execFileSync('tar', ['-tzf', tarballPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      process.stderr.write(
        `Error [INVALID_TARBALL]: failed to read tarball "${tarballPath}": ${formatErrorMessage(error)}\n`,
      );
      return 1;
    }
    const entries = tarOutput
      .trim()
      .split('\n')
      .filter((line) => line.length > 0);
    const result = validateTarballEntries(entries);
    if (!result.ok) {
      process.stderr.write(`Error [${result.error.code}]: ${result.error.message}\n`);
      return 1;
    }
    process.stdout.write(`Tarball valid (${result.value.entryCount} entries)\n`);
    return 0;
  }

  if (subcommand === 'checksums') {
    const parsedArgs = parseChecksumsArgs(rest);
    if (!parsedArgs.ok) {
      process.stderr.write(`Error [INVALID_ARG]: ${parsedArgs.error}\n`);
      return 1;
    }
    const { outPath, filePaths } = parsedArgs.value;

    const entries: ChecksumEntry[] = [];
    const actual: Record<string, string> = {};
    for (const filePath of filePaths) {
      let bytes: Buffer;
      try {
        bytes = readFileSync(filePath);
      } catch (error) {
        process.stderr.write(`Error [MISSING_ASSET]: failed to read "${filePath}": ${formatErrorMessage(error)}\n`);
        return 1;
      }
      const filename = basename(filePath);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      entries.push({ filename, sha256 });
      actual[filename] = sha256;
    }

    const formatted = formatChecksums(entries);
    if (!formatted.ok) {
      process.stderr.write(`Error [${formatted.error.code}]: ${formatted.error.message}\n`);
      return 1;
    }

    const parsed = parseChecksums(formatted.value);
    if (!parsed.ok) {
      process.stderr.write(`Error [${parsed.error.code}]: ${parsed.error.message}\n`);
      return 1;
    }

    const verified = verifyChecksums(parsed.value, actual);
    if (!verified.ok) {
      process.stderr.write(`Error [${verified.error.code}]: ${verified.error.message}\n`);
      return 1;
    }

    const content = `${formatted.value}\n`;
    if (outPath !== undefined) {
      writeFileSync(outPath, content, 'utf8');
      process.stdout.write(`Wrote ${outPath} (${verified.value} verified)\n`);
    } else {
      process.stdout.write(content);
    }
    return 0;
  }

  process.stderr.write('Usage: scripts/release-artifacts.ts <check-manifest|release-gate|check-tarball|checksums>\n');
  return 1;
};

process.exitCode = run();
