import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const distDir = resolve(repoRoot, 'dist');
const tscScript = resolve(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');

const REQUIRED_OUTPUTS = [
  'dist/index.js',
  'dist/mcp.js',
  'dist/lib.js',
  'dist/lib.d.ts',
  'dist/mcp/index.js',
  'dist/mcp/index.d.ts',
] as const;

const EXECUTABLE_BINS = ['dist/index.js', 'dist/mcp.js'] as const;

const RELATIVE_TS_SPECIFIER_RE = /((?:from|import)\s*\(?\s*['"])(\.\.?\/[^'"]+?)\.ts(['"]\s*\)?)/g;

/** Rewrite relative `.ts` specifiers in emitted `.d.ts` files to `.js` so downstream NodeNext consumers resolve cleanly. */
const rewriteDeclarationSpecifiers = (dir: string): number => {
  let rewrittenFiles = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      rewrittenFiles += rewriteDeclarationSpecifiers(fullPath);
      continue;
    }
    if (!entry.name.endsWith('.d.ts')) continue;
    const original = readFileSync(fullPath, 'utf8');
    const updated = original.replace(RELATIVE_TS_SPECIFIER_RE, '$1$2.js$3');
    if (updated !== original) {
      writeFileSync(fullPath, updated, 'utf8');
      rewrittenFiles += 1;
    }
  }
  return rewrittenFiles;
};

rmSync(distDir, { recursive: true, force: true });

execFileSync(process.execPath, [tscScript, '-p', resolve(repoRoot, 'tsconfig.build.json')], {
  cwd: repoRoot,
  stdio: 'inherit',
});

const rewritten = rewriteDeclarationSpecifiers(distDir);

for (const relativePath of REQUIRED_OUTPUTS) {
  const fullPath = resolve(repoRoot, relativePath);
  if (!existsSync(fullPath)) {
    throw new Error(`Expected compiled output was not produced: ${relativePath}`);
  }
}

for (const relativeBin of EXECUTABLE_BINS) {
  chmodSync(resolve(repoRoot, relativeBin), 0o755);
}

console.log(`Built dist/ (${REQUIRED_OUTPUTS.length} verified entrypoints, ${rewritten} declaration files rewritten)`);
