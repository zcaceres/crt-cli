import { readFileSync } from 'node:fs';
import { z } from 'zod';

const PackageVersionSchema = z.object({
  version: z.string().min(1),
});

const rawPackageJson: unknown = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

/** Current `crt-cli` package version read from the repository/package root `package.json`. */
export const PACKAGE_VERSION: string = PackageVersionSchema.parse(rawPackageJson).version;
