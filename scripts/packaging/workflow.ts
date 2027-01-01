import { err, ok, type Result } from '../../src/shared/types.ts';
import type { PackagingError, ValidatedWorkflow } from './nouns.ts';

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
