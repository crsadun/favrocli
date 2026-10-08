// Build a distributable zip that a colleague can copy and run.
//
//   node scripts/package-dist.mjs
//
// The zip holds the bundled tool, the three launchers, the README and a short
// install guide. It carries no credentials. The colleague needs Node 20 or
// newer, and their own Favro API token.
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(projectDir, 'dist');
const releaseDir = path.join(projectDir, 'release');
const stageDir = path.join(releaseDir, 'favrocli');
const isWindows = process.platform === 'win32';

function run(command, args, label, cwd) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: isWindows, cwd });
  if (result.status !== 0) throw new Error(`${label} failed with exit code ${result.status}`);
}

const INSTALL = `# favrocli - install and set up

Read Favro cards from the command line. The tool writes a card to a Markdown
file, with the images downloaded next to it. An LLM can then read the file.

## Requirements

- Node.js 20 or newer. Check with: node --version
- Network access to favro.com.

## 1. Install

Run the installer for your system. It checks Node.js and offers to install it,
asks for a folder, copies the files there, puts the folder on the PATH, and
tests the result.

- Windows: double-click install.cmd, or run it from a terminal. The default
  folder is C:\\tools\\favrocli. Without administrator rights it changes your
  own PATH. To change the PATH for all users, right-click install.cmd and
  choose "Run as administrator".
- macOS and Linux: open a terminal in this folder and run: bash install.sh
  The default folder is ~/tools/favrocli. Do not use sudo.

Then open a new terminal and run: favro version

To install by hand: copy this folder, add it to your PATH, and on macOS or
Linux run "chmod +x favro". Without the PATH, use "favro.cmd" in cmd,
".\\favro.ps1" in PowerShell and "./favro" in a bash or zsh terminal.

The examples below use "favro.cmd". After the install, "favro" works in every
terminal. On macOS and Linux the settings live in ~/.favrocli, not in
%USERPROFILE%\\.favrocli.

## 2. Create a personal API token

The Favro API does not accept your browser login or a single sign-on token. It
needs a personal API token. Create one in Favro:

1. Open Favro in the browser. Log in as usual.
2. Click your avatar, then "My profile".
3. Open the "API tokens" tab.
4. Create a token. Choose read-only if Favro offers it. This tool only reads.
5. Copy the token. Favro shows it one time.

Favro's user interface is in English.

## 3. Find your organization

Your team uses its own Favro organization. It has its own organizationId and its
own card id prefix, for example TEAM-123 instead of ABC-1001. List the
organizations that your token can reach:

    favro.cmd orgs --email you@example.com --token <your token>

The command prints one line per organization: the organizationId and the name.
Copy the organizationId of your team.

## 4. Log in

    favro.cmd login

It asks for your email and token. The token input stays hidden. It then lists
your organizations and lets you pick one. You can also pass the values directly:

    favro.cmd login --email you@example.com --org <your organizationId>

The login stores the settings in %USERPROFILE%\\.favrocli\\credentials.json.

## 5. Config example

The file %USERPROFILE%\\.favrocli\\credentials.json looks like this:

    {
      "email": "you@example.com",
      "organizationId": "<your organizationId>",
      "enc": "base64",
      "token": "<the login stores this for you>"
    }

Change a setting later without a new login:

    favro.cmd config show
    favro.cmd config set org <your organizationId>
    favro.cmd config set email you@example.com

Set these two only if your Favro runs on a different address than the default
(https://favro.com). Most teams do not need them:

    favro.cmd config set base-url https://favro.com/api/v1
    favro.cmd config set web-url https://favro.com

## 6. Use

    favro.cmd card TEAM-123
    favro.cmd card TEAM-123 TEAM-124 --json

Use your own card ids. The card lands in
%USERPROFILE%\\.favrocli\\cards\\TEAM-123\\card.md, with the images in an
"assets" folder. Run "favro.cmd help" for every option, or "favro.cmd help
--llm" for the contract that an LLM agent reads.

## Security

- The token is stored base64 encoded, not encrypted. Your Windows user profile
  protects the file. The tool runs no PowerShell and starts no child process.
- Revoke the token in Favro if it leaks.

## Launchers

- favro.cmd   Windows command prompt.
- favro.ps1   PowerShell.
- favro       Git Bash or WSL.
- favro.cjs   The bundled tool. The launchers call it. It needs Node.
`;

async function main() {
  console.log('1/4  Building the launcher bundle...');
  run(process.execPath, [path.join(projectDir, 'scripts', 'build-launcher.mjs')], 'build-launcher');

  console.log('2/4  Staging the files...');
  await fs.rm(releaseDir, { recursive: true, force: true });
  await fs.mkdir(stageDir, { recursive: true });
  for (const name of ['favro.cjs', 'favro.cmd', 'favro.ps1', 'favro']) {
    await fs.copyFile(path.join(distDir, name), path.join(stageDir, name));
  }
  await fs.copyFile(path.join(projectDir, 'README.md'), path.join(stageDir, 'README.md'));
  await fs.writeFile(path.join(stageDir, 'INSTALL.md'), INSTALL);
  for (const name of ['install.cmd', 'install.ps1', 'install.sh']) {
    await fs.copyFile(path.join(projectDir, 'scripts', 'install', name), path.join(stageDir, name));
  }
  // bash on macOS fails on a carriage return. A checkout with core.autocrlf
  // can add them, so strip them from the two bash files.
  for (const name of ['install.sh', 'favro']) {
    const file = path.join(stageDir, name);
    await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace(/\r\n/g, '\n'));
  }

  console.log('3/4  Creating the zip...');
  const zipPath = path.join(releaseDir, 'favrocli.zip');
  // Use the Windows bsdtar (C:\Windows\System32\tar.exe), not the GNU tar that
  // Git Bash provides. bsdtar writes a real zip and reads a drive-letter path.
  // GNU tar treats "C:" as a remote host and cannot make a zip.
  const tarExe = isWindows
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';
  // Run in releaseDir with relative names, so no argument holds a colon.
  const result = spawnSync(tarExe, ['-a', '-c', '-f', 'favrocli.zip', 'favrocli'], {
    stdio: 'inherit',
    cwd: releaseDir,
  });
  if (result.error) throw new Error(`tar could not start: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`tar failed with exit code ${result.status}`);

  console.log('4/4  Done.');
  const size = (await fs.stat(zipPath)).size;
  console.log(`\nDistributable: ${zipPath}  (${Math.round(size / 1024)} KB)`);
  console.log('Send this zip. The colleague unzips it and runs install.cmd (Windows) or "bash install.sh" (macOS, Linux).');
}

main().catch((error) => {
  console.error('Packaging failed: ' + error.message);
  process.exitCode = 1;
});
