import { err, ok, type Result } from '../../src/shared/types.ts';
import type { ChecksumEntry, PackagingError } from './nouns.ts';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SAFE_FILENAME_RE = /^[A-Za-z0-9._-]+$/;

const isValidChecksumFilename = (filename: string): boolean =>
  filename.length > 0 && filename !== '.' && !filename.includes('..') && SAFE_FILENAME_RE.test(filename);

const validateChecksumEntry = (entry: ChecksumEntry, seen: Set<string>): Result<ChecksumEntry, PackagingError> => {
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
  return ok(entry);
};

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
    const checked = validateChecksumEntry(entry, seen);
    if (!checked.ok) return checked;
    validated.push(checked.value);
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
    const checked = validateChecksumEntry(entry, seen);
    if (!checked.ok) return checked;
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
