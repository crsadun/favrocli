// Build a standalone favro.exe with the Node single executable application
// feature. It needs no Node install on the target machine.
//
//   node scripts/build-exe.mjs
//
// Steps: bundle every source file into one CommonJS file, turn it into a SEA
// blob, copy the Node binary, then inject the blob into the copy.
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = path.join(projectDir, 'build');
const distDir = path.join(projectDir, 'dist');
const isWindows = process.platform === 'win32';
const exeName = isWindows ? 'favro.exe' : 'favro';
const exePath = path.join(distDir, exeName);

// The fuse string Node looks for inside its own binary.
const SENTINEL_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

function run(command, args, label) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: isWindows });
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${result.status}`);
  }
}

/**
 * Remove the Authenticode signature from a copy of node.exe.
 *
 * Injecting the blob changes the bytes, so the original signature no longer
 * matches. Endpoint security treats a signed binary with a broken signature as
 * tampered, and blocks it. An unsigned binary is the smaller problem, so the
 * certificate is removed before the injection.
 *
 * It clears data directory 4 (the Certificate Table) in the PE header and cuts
 * the certificate off the end of the file.
 */
async function stripSignature(file) {
  const handle = await fs.open(file, 'r+');
  try {
    const header = Buffer.alloc(1024);
    await handle.read(header, 0, header.length, 0);

    const peOffset = header.readUInt32LE(0x3c);
    if (header.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') {
      throw new Error('the file is not a PE binary');
    }

    const optionalHeaderOffset = peOffset + 24;
    const magic = header.readUInt16LE(optionalHeaderOffset);
    const isPe32Plus = magic === 0x20b;
    const dataDirectoryOffset = optionalHeaderOffset + (isPe32Plus ? 112 : 96);
    const certificateEntry = dataDirectoryOffset + 4 * 8;

    const certificateOffset = header.readUInt32LE(certificateEntry);
    const certificateSize = header.readUInt32LE(certificateEntry + 4);
    if (certificateOffset === 0 || certificateSize === 0) return false;

    const empty = Buffer.alloc(8);
    await handle.write(empty, 0, 8, certificateEntry);
    await handle.truncate(certificateOffset);
    return true;
  } finally {
    await handle.close();
  }
}

async function main() {
  await fs.rm(buildDir, { recursive: true, force: true });
  await fs.mkdir(buildDir, { recursive: true });
  await fs.mkdir(distDir, { recursive: true });

  console.log('1/4  Bundling the sources into one CommonJS file...');
  run(
    path.join(projectDir, 'node_modules', '.bin', isWindows ? 'esbuild.cmd' : 'esbuild'),
    [
      path.join(projectDir, 'src', 'cli.js'),
      '--bundle',
      '--platform=node',
      '--target=node20',
      '--format=cjs',
      `--outfile=${path.join(buildDir, 'favro.cjs')}`,
    ],
    'esbuild'
  );

  console.log('2/4  Building the SEA blob...');
  const seaConfig = path.join(buildDir, 'sea-config.json');
  await fs.writeFile(
    seaConfig,
    JSON.stringify(
      {
        main: path.join(buildDir, 'favro.cjs'),
        output: path.join(buildDir, 'favro.blob'),
        disableExperimentalSEAWarning: true,
      },
      null,
      2
    )
  );
  run(process.execPath, ['--experimental-sea-config', seaConfig], 'node --experimental-sea-config');

  console.log('3/5  Copying the Node binary...');
  await fs.rm(exePath, { force: true });
  await fs.copyFile(process.execPath, exePath);

  if (isWindows) {
    console.log('4/5  Removing the Authenticode signature...');
    const removed = await stripSignature(exePath);
    console.log(removed ? '     signature removed' : '     the binary carried no signature');
  }

  console.log('5/5  Injecting the blob...');
  run(
    path.join(projectDir, 'node_modules', '.bin', isWindows ? 'postject.cmd' : 'postject'),
    [exePath, 'NODE_SEA_BLOB', path.join(buildDir, 'favro.blob'), '--sentinel-fuse', SENTINEL_FUSE],
    'postject'
  );

  const size = (await fs.stat(exePath)).size;
  console.log(`\nDone: ${exePath}  (${Math.round(size / 1024 / 1024)} MB)`);
  console.log('Test it with:  ' + exePath + ' help --llm');
}

main().catch((error) => {
  console.error('Build failed: ' + error.message);
  process.exitCode = 1;
});
