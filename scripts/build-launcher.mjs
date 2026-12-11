// Build a self-contained launcher that an LLM calls exactly like an exe:
//
//   node scripts/build-launcher.mjs
//
// It bundles every source file into one dist/favro.cjs, then writes small
// launchers next to it: favro.cmd for Windows and favro for a POSIX shell.
// The launchers only forward the arguments to "node favro.cjs".
//
// This needs Node on the machine, which is commonly installed. Unlike the
// single executable, nothing modifies a signed binary, so endpoint protection
// does not block it.
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(projectDir, 'dist');
const isWindows = process.platform === 'win32';

function run(command, args, label) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: isWindows });
  if (result.status !== 0) throw new Error(`${label} failed with exit code ${result.status}`);
}

async function main() {
  await fs.mkdir(distDir, { recursive: true });

  console.log('1/2  Bundling the sources into dist/favro.cjs...');
  run(
    path.join(projectDir, 'node_modules', '.bin', isWindows ? 'esbuild.cmd' : 'esbuild'),
    [
      path.join(projectDir, 'src', 'cli.js'),
      '--bundle',
      '--platform=node',
      '--target=node20',
      '--format=cjs',
      `--outfile=${path.join(distDir, 'favro.cjs')}`,
    ],
    'esbuild'
  );

  console.log('2/2  Writing the launchers...');

  // Windows launcher. "%~dp0" is the folder of the .cmd file itself.
  const cmd = [
    '@echo off',
    'setlocal',
    'node "%~dp0favro.cjs" %*',
    'exit /b %errorlevel%',
    '',
  ].join('\r\n');
  await fs.writeFile(path.join(distDir, 'favro.cmd'), cmd);

  // PowerShell launcher, for a PowerShell session.
  const ps1 = [
    '#!/usr/bin/env pwsh',
    '$dir = Split-Path -Parent $MyInvocation.MyCommand.Path',
    '& node "$dir/favro.cjs" @args',
    'exit $LASTEXITCODE',
    '',
  ].join('\r\n');
  await fs.writeFile(path.join(distDir, 'favro.ps1'), ps1);

  // POSIX launcher, for a Git Bash or WSL shell.
  const sh = [
    '#!/usr/bin/env bash',
    'DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    'exec node "$DIR/favro.cjs" "$@"',
    '',
  ].join('\n');
  const shPath = path.join(distDir, 'favro');
  await fs.writeFile(shPath, sh);
  if (!isWindows) await fs.chmod(shPath, 0o755);

  const size = (await fs.stat(path.join(distDir, 'favro.cjs'))).size;
  console.log(`\nDone. dist/favro.cjs is ${Math.round(size / 1024)} KB.`);
  console.log('cmd / LLM:   dist\\favro.cmd help --llm');
  console.log('PowerShell:  dist\\favro.ps1 help --llm');
  console.log('Bash:        dist/favro help --llm');
}

main().catch((error) => {
  console.error('Build failed: ' + error.message);
  process.exitCode = 1;
});
