import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface AffectedQuery {
  data: {
    affectedTasks: {
      items: { fullName: string }[];
    };
  };
}

const WINDOWS_TEST_TASKS = [
  '@prism/windows-imaging#test',
  '@prism/fs-native#test',
  '@prism/trash#test',
  '@prism/file-tags#test',
  '@prism/library#test',
  '@prism/catalog#test',
  '@prism/shared#test',
];

function pinnedTurboVersion(): string {
  const workspace = fs.readFileSync('pnpm-workspace.yaml', 'utf8');
  const version = /^\s*turbo:\s*(?<version>\S+)/mu.exec(workspace)?.groups?.version;
  if (!version) {
    throw new Error('Could not find pinned `turbo` version in pnpm-workspace.yaml.');
  }
  return version;
}

/** Downloads and SHA-256-verifies the standalone Linux `turbo` binary if not already cached. */
async function ensureTurboBinary(version: string): Promise<string> {
  const cacheDir = path.join(os.homedir(), '.cache', 'turbo-bin');
  const binary = path.join(cacheDir, `turbo-${version}`);
  if (fs.existsSync(binary)) {
    return binary;
  }

  const archive = `turbo-${version}-x86_64-unknown-linux-musl.tar.gz`;
  const release = `https://github.com/vercel/turborepo/releases/download/v${version}`;
  const [sumsResponse, archiveResponse] = await Promise.all([
    fetch(`${release}/SHA256SUMS`),
    fetch(`${release}/${archive}`),
  ]);
  if (!sumsResponse.ok || !archiveResponse.ok) {
    throw new Error(`Could not download standalone turbo ${version}.`);
  }

  const sums = await sumsResponse.text();
  const expected = sums
    .split('\n')
    .map((line) => line.trim().split(/\s+/u))
    .find((parts) => parts.length === 2 && parts[1] === archive)?.[0];
  if (!expected) {
    throw new Error(`Checksum for ${archive} not found in SHA256SUMS.`);
  }

  const bytes = Buffer.from(await archiveResponse.arrayBuffer());
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected) {
    throw new Error(`${archive} has SHA-256 ${actual}, expected ${expected}.`);
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'turbo-bin-'));
  try {
    const archivePath = path.join(tempDir, archive);
    fs.writeFileSync(archivePath, bytes);
    execFileSync('tar', ['-xzf', archivePath, '-C', tempDir, 'turbo']);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.copyFileSync(path.join(tempDir, 'turbo'), binary);
    fs.chmodSync(binary, 0o755);
  } finally {
    fs.rmSync(tempDir, { force: true, recursive: true });
  }
  return binary;
}

function writeOutputs(flags: Record<string, boolean>): void {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) {
    throw new Error('Run plan-checks inside GitHub Actions.');
  }
  const lines = Object.entries(flags).map(([key, value]) => `${key}=${String(value)}`);
  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`);
}

function workflowChanged(baseRef: string): boolean {
  const diff = execFileSync(
    'git',
    [
      'diff',
      '--name-only',
      `origin/${baseRef}...HEAD`,
      '--',
      '.github/workflows/checks.yml',
      '.github/actions',
    ],
    { encoding: 'utf8' },
  );
  return diff.trim().length > 0;
}

async function main(): Promise<void> {
  const baseRef = process.env.GITHUB_BASE_REF;
  const runEverything =
    process.env.GITHUB_EVENT_NAME !== 'pull_request' || !baseRef || workflowChanged(baseRef);

  if (runEverything) {
    writeOutputs({
      'component-tests': true,
      e2e: true,
      'host-docker': true,
      'linux-rust': true,
      'unit-ffmpeg': true,
      'unit-libheif': true,
      windows: true,
      'windows-ffmpeg': true,
      'windows-installer': true,
      'windows-rust': true,
    });
    return;
  }

  const turbo = await ensureTurboBinary(pinnedTurboVersion());
  const raw = execFileSync(
    turbo,
    [
      '--skip-infer',
      '--no-update-notifier',
      'query',
      'affected',
      '--base',
      `origin/${baseRef}`,
      '--head',
      'HEAD',
    ],
    { encoding: 'utf8' },
  );
  const { data } = JSON.parse(raw) as AffectedQuery;
  const affected = new Set(data.affectedTasks.items.map((item) => item.fullName));
  const hasAny = (tasks: string[]) => tasks.some((task) => affected.has(task));

  const windowsInstaller = affected.has('@prism/host-packaging#dist:windows:check');
  const windows =
    hasAny(WINDOWS_TEST_TASKS) || affected.has('@prism/host-packaging#test') || windowsInstaller;

  const linuxRust = hasAny(['@prism/fs-native#build', '@prism/trash#build']);
  const windowsRust = linuxRust || affected.has('@prism/windows-imaging#build');

  writeOutputs({
    'component-tests': hasAny([
      '@prism/renderer#test',
      '@prism/design-system#test',
      '@prism/host-renderer#test',
    ]),
    e2e: affected.has('@prism/e2e#test:ci'),
    'host-docker': affected.has('@prism/host-packaging#docker:build'),
    'linux-rust': linuxRust,
    'unit-ffmpeg': hasAny(['@prism/file-tags#test', '@prism/media#test']),
    'unit-libheif': affected.has('@prism/media#test'),
    windows,
    'windows-ffmpeg': affected.has('@prism/file-tags#test'),
    'windows-installer': windowsInstaller,
    'windows-rust': windowsRust,
  });
}

await main();
