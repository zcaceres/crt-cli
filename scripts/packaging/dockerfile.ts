import { err, ok, type Result } from '../../src/shared/types.ts';
import type { PackagingError, ValidatedDockerfile } from './nouns.ts';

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
