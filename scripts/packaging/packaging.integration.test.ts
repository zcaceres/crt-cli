import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PACKAGE_VERSION } from '../../src/runtime/version.ts';
import { formatChecksums, parseChecksums, validateTarballEntries, verifyChecksums } from './index.ts';

const execFileAsync = promisify(execFile);

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const distIndex = resolve(repoRoot, 'dist/index.js');
const distMcp = resolve(repoRoot, 'dist/mcp.js');
const tscBin = resolve(repoRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');

const SAMPLE_ENTRY = {
  issuer_ca_id: 16418,
  issuer_name: "C=US, O=Let's Encrypt, CN=R3",
  common_name: 'example.com',
  name_value: 'example.com\nwww.example.com\n*.example.com',
  id: 9876543210,
  not_before: '2025-11-01T00:00:00',
  not_after: '2026-06-30T23:59:59',
  serial_number: '0f1e2d3c',
  result_count: 1,
};

const MCP_STDIO_HANDSHAKE = `${[
  JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'packaging-smoke', version: '1.0.0' },
    },
  }),
  JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
].join('\n')}\n`;

const assertMcpStdioHandshake = (rawOutput: string): void => {
  const responses = rawOutput
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { id?: number; result?: Record<string, unknown> });

  const init = responses.find((msg) => msg.id === 1);
  expect(init?.result).toMatchObject({
    serverInfo: { name: 'crt-cli', version: PACKAGE_VERSION },
  });

  const listed = responses.find((msg) => msg.id === 2);
  const tools = listed?.result?.tools as
    | Array<{ name: string; inputSchema: { additionalProperties?: boolean }; annotations: { readOnlyHint?: boolean } }>
    | undefined;
  expect(tools?.map((tool) => tool.name).sort()).toEqual(['find_subdomains', 'lookup_cert', 'search_certificates']);
  for (const tool of tools ?? []) {
    expect(tool.inputSchema.additionalProperties).toBe(false);
    expect(tool.annotations.readOnlyHint).toBe(true);
  }
};

describe('Compiled dist/ and npm tarball packaging integration (RP-1, RP-2, RP-4, RP-8, D10, D42, D43, D45, D47)', () => {
  let ctServer: Server;
  let baseUrl: string;
  let workDir: string;

  beforeAll(async () => {
    execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/build.ts'], {
      cwd: repoRoot,
      stdio: 'pipe',
    });

    workDir = mkdtempSync(join(tmpdir(), 'crt-cli-pkg-'));

    ctServer = createHttpServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const q = url.searchParams.get('q');
      if ((q === 'example.com' || q === '%.example.com') && url.searchParams.get('output') === 'json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([SAMPLE_ENTRY]));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('[]');
    });

    await new Promise<void>((resolveListen) => {
      ctServer.listen(0, '127.0.0.1', () => resolveListen());
    });
    const address = ctServer.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Expected TCP address for loopback CT Log test server');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    rmSync(workDir, { recursive: true, force: true });
    await new Promise<void>((resolveClose, rejectClose) => {
      ctServer.close((error) => (error ? rejectClose(error) : resolveClose()));
    });
  });

  it('executes compiled dist/index.js CLI on Node and Bun with executable permissions', async () => {
    if (process.platform !== 'win32') {
      expect(statSync(distIndex).mode & 0o111).not.toBe(0);
      expect(statSync(distMcp).mode & 0o111).not.toBe(0);
    }

    const nodeVersion = execFileSync(process.execPath, [distIndex, '--version'], { encoding: 'utf8' }).trim();
    expect(nodeVersion).toBe(PACKAGE_VERSION);

    const describeRaw = execFileSync(process.execPath, [distIndex, '--describe'], { encoding: 'utf8' });
    const described = JSON.parse(describeRaw) as { name: string; commands: ReadonlyArray<{ name: string }> };
    expect(described.name).toBe('crt-cli');
    expect(described.commands.map((cmd) => cmd.name).sort()).toEqual(['cert', 'search', 'subdomains']);

    const { stdout: subdomainsRaw } = await execFileAsync(
      process.execPath,
      [distIndex, 'subdomains', 'example.com', '--base-url', baseUrl],
      { encoding: 'utf8' },
    );
    const subdomains = subdomainsRaw.trim().split('\n');
    expect(subdomains).toEqual(['*.example.com', 'example.com', 'www.example.com']);

    const bunVersion = execFileSync('bun', [distIndex, '--version'], { encoding: 'utf8' }).trim();
    expect(bunVersion).toBe(PACKAGE_VERSION);
  });

  it('executes compiled dist/mcp.js stdio server on Node and Bun with crt-cli identity and annotated tools', () => {
    const nodeVersion = execFileSync(process.execPath, [distMcp, '--version'], { encoding: 'utf8' }).trim();
    expect(nodeVersion).toBe(PACKAGE_VERSION);

    const nodeHandshake = execFileSync(process.execPath, [distMcp], {
      input: MCP_STDIO_HANDSHAKE,
      encoding: 'utf8',
    });
    assertMcpStdioHandshake(nodeHandshake);

    const bunHandshake = execFileSync('bun', [distMcp], {
      input: MCP_STDIO_HANDSHAKE,
      encoding: 'utf8',
    });
    assertMcpStdioHandshake(bunHandshake);
  });

  it('executes compiled dist/mcp.js over stateless Streamable HTTP on Node and Bun', async () => {
    for (const runtimeCmd of [process.execPath, 'bun'] as const) {
      const child = spawn(runtimeCmd, [distMcp, '--http', '--port', '0'], {
        cwd: repoRoot,
        env: { ...process.env, CRT_BASE_URL: baseUrl },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      try {
        const mcpUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
          let stderr = '';
          const timer = setTimeout(() => {
            rejectUrl(new Error(`Timed out waiting for ${runtimeCmd} dist/mcp.js --http (stderr: ${stderr})`));
          }, 5000);

          child.stderr.on('data', (chunk: Buffer) => {
            stderr += chunk.toString('utf8');
            const match = /crt-mcp Streamable HTTP listening on (http:\/\/127\.0\.0\.1:\d+\/mcp)/.exec(stderr);
            if (match?.[1] !== undefined) {
              clearTimeout(timer);
              resolveUrl(match[1]);
            }
          });
          child.on('exit', (code) => {
            clearTimeout(timer);
            rejectUrl(new Error(`${runtimeCmd} dist/mcp.js --http exited early (${String(code)}): ${stderr}`));
          });
        });

        const healthUrl = new URL('/health', mcpUrl);
        const healthRes = await fetch(healthUrl);
        expect(healthRes.status).toBe(200);
        expect(await healthRes.json()).toEqual({ status: 'ok', name: 'crt-cli', version: PACKAGE_VERSION });

        const client = new Client({ name: 'packaging-http-smoke', version: '1.0.0' });
        const transport = new StreamableHTTPClientTransport(new URL(mcpUrl));
        await client.connect(transport);
        try {
          const listed = await client.listTools();
          expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
            'find_subdomains',
            'lookup_cert',
            'search_certificates',
          ]);
          const callRes = await client.callTool({ name: 'find_subdomains', arguments: { domain: 'example.com' } });
          expect(callRes.isError).not.toBe(true);
          expect(callRes.structuredContent).toEqual({
            domain: 'example.com',
            count: 3,
            subdomains: ['*.example.com', 'example.com', 'www.example.com'],
          });
        } finally {
          await client.close();
        }
      } finally {
        child.kill('SIGTERM');
      }
    }
  });

  it('packs an npm tarball, verifies checksums, installs into a clean directory, and checks Node, Bun, and .d.ts consumer types', () => {
    const packOut = execFileSync(
      'npm',
      ['pack', '--cache', join(workDir, 'npm-cache'), '--pack-destination', workDir],
      {
        cwd: repoRoot,
        encoding: 'utf8',
      },
    )
      .trim()
      .split('\n');
    const tarballFilename = packOut.at(-1);
    expect(tarballFilename).toBe(`crt-cli-${PACKAGE_VERSION}.tgz`);
    if (tarballFilename === undefined) return;

    const tarballPath = join(workDir, tarballFilename);
    expect(existsSync(tarballPath)).toBe(true);

    // Strictly validate real tarball entries including README.md and LICENSE with zero leaks
    const tarEntries = execFileSync('tar', ['-tzf', tarballPath], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .filter((line) => line.length > 0);
    expect(validateTarballEntries(tarEntries).ok).toBe(true);

    // Exercise scripts/release-artifacts.ts end-to-end against real repo manifest, tarball, and checksums
    const releaseScript = resolve(repoRoot, 'scripts/release-artifacts.ts');
    const manifestCheckOut = execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', releaseScript, 'check-manifest'],
      { cwd: repoRoot, encoding: 'utf8' },
    ).trim();
    expect(manifestCheckOut).toBe(`Manifest valid: crt-cli@${PACKAGE_VERSION}`);

    const tarballCheckOut = execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', releaseScript, 'check-tarball', tarballPath],
      { cwd: repoRoot, encoding: 'utf8' },
    ).trim();
    expect(tarballCheckOut).toMatch(/^Tarball valid \(\d+ entries\)$/);

    const ghOutputPath = join(workDir, 'github-output.txt');
    const gateOut = JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--disable-warning=ExperimentalWarning',
          releaseScript,
          'release-gate',
          '--event',
          'push',
          '--ref',
          'refs/heads/main',
          '--tags',
          'v1.0.0,v1.1.0',
          '--github-output',
          ghOutputPath,
        ],
        { cwd: repoRoot, encoding: 'utf8' },
      ),
    ) as { kind: string; tag: string; tarballName: string };
    expect(gateOut).toEqual({
      kind: 'publish',
      tag: `v${PACKAGE_VERSION}`,
      tarballName: tarballFilename,
    });
    const ghOutput = readFileSync(ghOutputPath, 'utf8');
    expect(ghOutput).toContain('should_release=true\n');
    expect(ghOutput).toContain(`tag=v${PACKAGE_VERSION}\n`);
    expect(ghOutput).toContain(`tarball=${tarballFilename}\n`);

    const sumsPath = join(workDir, 'SHA256SUMS.txt');
    execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', releaseScript, 'checksums', tarballPath, '--out', sumsPath],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    const sha256 = createHash('sha256').update(readFileSync(tarballPath)).digest('hex');
    expect(readFileSync(sumsPath, 'utf8')).toBe(`${sha256}  ${tarballFilename}\n`);

    // Verify scripts/release-artifacts.ts rejects missing flag values and missing files cleanly without stack traces
    for (const badArgs of [
      ['checksums', tarballPath, '--out'],
      ['release-gate', '--event', 'push', '--ref', 'refs/heads/main', '--tags', '--github-output', ghOutputPath],
      ['check-tarball', join(workDir, 'missing.tgz')],
      ['checksums', join(workDir, 'missing.tgz')],
    ]) {
      let failed = false;
      try {
        execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', releaseScript, ...badArgs], {
          cwd: repoRoot,
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (error) {
        failed = true;
        const errObj = error as { status?: number; stderr?: string };
        expect(errObj.status).toBe(1);
        expect(errObj.stderr ?? '').toMatch(/^Error \[/);
      }
      expect(failed).toBe(true);
    }
    const formatted = formatChecksums([{ filename: tarballFilename, sha256 }]);
    expect(formatted.ok).toBe(true);
    if (!formatted.ok) return;
    const parsed = parseChecksums(formatted.value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(verifyChecksums(parsed.value, { [tarballFilename]: sha256 })).toEqual({ ok: true, value: 1 });

    // Install unpacked tarball into an isolated consumer directory (offline, symlinking runtime deps)
    const consumerDir = join(workDir, 'consumer');
    const nodeModulesDir = join(consumerDir, 'node_modules');
    const pkgDir = join(nodeModulesDir, 'crt-cli');
    mkdirSync(pkgDir, { recursive: true });
    execFileSync('tar', ['-xzf', tarballPath, '-C', pkgDir, '--strip-components=1'], { stdio: 'pipe' });
    symlinkSync(
      resolve(repoRoot, 'node_modules', '@modelcontextprotocol'),
      join(nodeModulesDir, '@modelcontextprotocol'),
    );
    symlinkSync(resolve(repoRoot, 'node_modules', 'zod'), join(nodeModulesDir, 'zod'));
    symlinkSync(resolve(repoRoot, 'node_modules', '@types'), join(nodeModulesDir, '@types'));
    writeFileSync(
      join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'consumer-smoke', type: 'module', private: true }, null, 2),
    );

    // Verify installed bins and package exports ("crt-cli" & "crt-cli/mcp") on Node and Bun
    const installedCliVer = execFileSync(process.execPath, [join(pkgDir, 'dist/index.js'), '--version'], {
      cwd: consumerDir,
      encoding: 'utf8',
    }).trim();
    expect(installedCliVer).toBe(PACKAGE_VERSION);

    const installedMcpHandshake = execFileSync(process.execPath, [join(pkgDir, 'dist/mcp.js')], {
      cwd: consumerDir,
      input: MCP_STDIO_HANDSHAKE,
      encoding: 'utf8',
    });
    assertMcpStdioHandshake(installedMcpHandshake);

    const importCheckScript = [
      "import * as root from 'crt-cli';",
      "import * as mcp from 'crt-cli/mcp';",
      "if (typeof root.searchCertificates !== 'function') throw new Error('missing searchCertificates');",
      "if (typeof root.createClient !== 'function') throw new Error('missing createClient');",
      "if (typeof root.parseDomain !== 'function') throw new Error('missing parseDomain');",
      "if (typeof root.buildSearchUrl !== 'function') throw new Error('missing buildSearchUrl');",
      "if ('CrtShError' in root || 'dedupeBySerial' in root) throw new Error('legacy alias leaked');",
      "if (typeof mcp.createServer !== 'function') throw new Error('missing mcp.createServer');",
      "if (typeof mcp.startHttpServer !== 'function') throw new Error('missing mcp.startHttpServer');",
      "if (typeof mcp.startStdioServer !== 'function') throw new Error('missing mcp.startStdioServer');",
      "if (root.createServer !== mcp.createServer) throw new Error('createServer mismatch');",
      "console.log('IMPORT_OK');",
    ].join('\n');

    const nodeImportOut = execFileSync(process.execPath, ['--input-type=module', '-e', importCheckScript], {
      cwd: consumerDir,
      encoding: 'utf8',
    }).trim();
    expect(nodeImportOut).toBe('IMPORT_OK');

    const bunImportOut = execFileSync('bun', ['-e', importCheckScript], {
      cwd: consumerDir,
      encoding: 'utf8',
    }).trim();
    expect(bunImportOut).toBe('IMPORT_OK');

    // Verify compiled .d.ts declarations accept valid typed usage and reject raw string -> Domain
    writeFileSync(
      join(consumerDir, 'tsconfig.json'),
      JSON.stringify(
        {
          compilerOptions: {
            target: 'es2023',
            module: 'nodenext',
            moduleResolution: 'nodenext',
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ['valid.ts'],
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(consumerDir, 'valid.ts'),
      [
        "import { buildSearchUrl, createClient, parseDomain, type Domain } from 'crt-cli';",
        "import { createServer, startHttpServer } from 'crt-cli/mcp';",
        "const parsed = parseDomain('example.com');",
        'if (parsed.ok) {',
        '  const domain: Domain = parsed.value;',
        '  const url: string = buildSearchUrl(domain, { wildcard: false, excludeExpired: false });',
        '  void url;',
        '}',
        'const client = createClient();',
        'void client;',
        'void createServer;',
        'void startHttpServer;',
      ].join('\n'),
    );
    execFileSync(tscBin, ['-p', join(consumerDir, 'tsconfig.json')], { cwd: consumerDir, stdio: 'pipe' });

    writeFileSync(
      join(consumerDir, 'invalid.ts'),
      [
        "import { buildSearchUrl } from 'crt-cli';",
        "buildSearchUrl('example.com', { wildcard: false, excludeExpired: false });",
      ].join('\n'),
    );
    writeFileSync(
      join(consumerDir, 'tsconfig.invalid.json'),
      JSON.stringify({ extends: './tsconfig.json', include: ['invalid.ts'] }, null, 2),
    );

    let failedNominalCheck = false;
    try {
      execFileSync(tscBin, ['-p', join(consumerDir, 'tsconfig.invalid.json')], {
        cwd: consumerDir,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (error) {
      failedNominalCheck = true;
      const errObj = error as { stdout?: string; stderr?: string };
      expect(`${errObj.stdout ?? ''}${errObj.stderr ?? ''}`).toContain('TS2345');
    }
    expect(failedNominalCheck).toBe(true);
  });
});
