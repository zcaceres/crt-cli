export type PackagingErrorCode =
  | 'INVALID_MANIFEST'
  | 'INVALID_TARBALL'
  | 'INVALID_VERSION'
  | 'UNRELEASABLE_VERSION'
  | 'INVALID_CHECKSUM'
  | 'CHECKSUM_MISMATCH'
  | 'MISSING_ASSET'
  | 'INVALID_DOCKERFILE'
  | 'INVALID_WORKFLOW';

export type PackagingError = {
  readonly code: PackagingErrorCode;
  readonly message: string;
};

export type PackageManifestInput = {
  readonly name?: string;
  readonly version?: string;
  readonly private?: boolean;
  readonly type?: string;
  readonly license?: string;
  readonly main?: string;
  readonly types?: string;
  readonly bin?: Readonly<Record<string, string>>;
  readonly exports?: Readonly<Record<string, unknown>>;
  readonly files?: readonly string[];
  readonly engines?: Readonly<Record<string, string>>;
};

export type ValidatedManifest = {
  readonly name: string;
  readonly version: string;
  readonly tag: string;
  readonly tarballName: string;
};

export type TarballValidation = {
  readonly entryCount: number;
  readonly normalizedEntries: readonly string[];
};

export type ReleaseGateInput = {
  readonly eventName: string;
  readonly ref: string;
  readonly version: string;
  readonly existingTags: readonly string[];
};

export type ReleaseDecision =
  | { readonly kind: 'publish'; readonly tag: string; readonly tarballName: string }
  | { readonly kind: 'skip'; readonly reason: string };

export type ChecksumEntry = {
  readonly filename: string;
  readonly sha256: string;
};

export type ValidatedDockerfile = {
  readonly baseImage: 'node:22-slim';
  readonly user: 'node';
  readonly port: 3000;
  readonly entrypoint: 'dist/mcp.js';
};

export type ValidatedWorkflow = {
  readonly ciJobs: readonly ['core', 'node-smoke', 'npm-package', 'docker-smoke'];
  readonly hasReleaseJob: true;
};
