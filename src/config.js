import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DEFAULT_BASE_URL, DEFAULT_WEB_URL } from './api.js';

const IS_WINDOWS = process.platform === 'win32';

// The token is NOT encrypted. It is stored base64 encoded and protected by the
// file permissions of the user profile. This avoids any DPAPI or PowerShell
// call. Base64 only keeps the token off the screen. It is not a security
// measure.

/**
 * Directory that holds the credential file: ~/.favrocli on every platform.
 * On Windows this sits under the user profile, so the profile permissions
 * already limit it to your account. Set FAVRO_CONFIG_DIR to move it.
 */
export function configDir() {
  return process.env.FAVRO_CONFIG_DIR || path.join(os.homedir(), '.favrocli');
}

export function credentialsPath() {
  return path.join(configDir(), 'credentials.json');
}

/**
 * Write the credentials to disk.
 * The token is base64 encoded, not encrypted. The file mode is 0600, which
 * limits it to your account on a POSIX system. On Windows the user profile
 * permissions do the same job.
 */
export async function saveCredentials({ email, token, organizationId, baseUrl, webUrl }) {
  const dir = configDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });

  const record = {
    email,
    organizationId,
    enc: 'base64',
    token: Buffer.from(token, 'utf8').toString('base64'),
  };
  // Store the Favro locations only when they are not the default.
  if (baseUrl && baseUrl.replace(/\/+$/, '') !== DEFAULT_BASE_URL) record.baseUrl = baseUrl;
  if (webUrl && webUrl.replace(/\/+$/, '') !== DEFAULT_WEB_URL) record.webUrl = webUrl;

  const file = credentialsPath();
  await fs.writeFile(file, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  if (!IS_WINDOWS) await fs.chmod(file, 0o600);
  return file;
}

export async function deleteCredentials() {
  try {
    await fs.unlink(credentialsPath());
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/** Read the stored record. It does not decode the token. */
async function readCredentialRecord() {
  try {
    return JSON.parse(await fs.readFile(credentialsPath(), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Turn a stored record back into the plain token. */
function decodeRecord(record) {
  if (record.enc === 'base64' || !record.enc) {
    return Buffer.from(record.token, 'base64').toString('utf8');
  }
  // A file from an earlier version used DPAPI. This version cannot read it.
  throw new Error(
    'The stored token uses the old encrypted format. Run "favro login" again to store it in the new format.'
  );
}

/**
 * Change fields in the stored file without the token.
 * It reads the record, merges the given fields and writes it back, so the
 * stored token stays as it is. It fails if there is no stored file.
 */
export async function updateConfig(fields) {
  const record = await readCredentialRecord();
  if (!record) throw new Error('No stored credentials. Run "favro login" first.');
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) delete record[key];
    else if (value !== undefined) record[key] = value;
  }
  const file = credentialsPath();
  await fs.writeFile(file, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  if (!IS_WINDOWS) await fs.chmod(file, 0o600);
  return { file, record };
}

/** Read the stored file for display. It never returns the token. */
export async function readPublicConfig() {
  const record = await readCredentialRecord();
  if (!record) return null;
  return {
    email: record.email || null,
    organizationId: record.organizationId || null,
    baseUrl: record.baseUrl || DEFAULT_BASE_URL,
    webUrl: record.webUrl || DEFAULT_WEB_URL,
    keyPrefix: record.keyPrefix || '',
    storage: record.enc === 'base64' || !record.enc ? 'file permissions (not encrypted)' : record.enc,
  };
}

/**
 * Read a secret from a file. It takes the first line that holds text, so a
 * trailing newline or a comment line below the secret does no harm.
 */
export async function readSecretFile(file) {
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`The secret file does not exist: ${file}`);
    throw new Error(`Could not read the secret file ${file}: ${error.message}`);
  }
  const value = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('#'));
  if (!value) throw new Error(`The file holds no token or password: ${file}`);
  return value;
}

let warnedAboutCommandLine = false;

function warnCommandLine(optionName) {
  if (warnedAboutCommandLine) return;
  warnedAboutCommandLine = true;
  process.stderr.write(
    `Warning: ${optionName} puts the secret in the process list and in the shell history.\n` +
      `         Prefer ${optionName}-file, or run "favro login" once.\n`
  );
}

/**
 * Find the secret. The order is: command line value, command line file,
 * environment value, environment file. It returns null if none is set.
 */
export async function resolveSecret(options = {}) {
  if (options.token) {
    warnCommandLine('--token');
    return { value: options.token, source: '--token' };
  }
  if (options.password) {
    warnCommandLine('--password');
    return { value: options.password, source: '--password' };
  }
  if (options.tokenFile) {
    return { value: await readSecretFile(options.tokenFile), source: `--token-file ${options.tokenFile}` };
  }
  if (options.passwordFile) {
    return { value: await readSecretFile(options.passwordFile), source: `--password-file ${options.passwordFile}` };
  }
  if (process.env.FAVRO_TOKEN) return { value: process.env.FAVRO_TOKEN, source: 'FAVRO_TOKEN' };
  if (process.env.FAVRO_PASSWORD) return { value: process.env.FAVRO_PASSWORD, source: 'FAVRO_PASSWORD' };
  if (process.env.FAVRO_TOKEN_FILE) {
    return { value: await readSecretFile(process.env.FAVRO_TOKEN_FILE), source: 'FAVRO_TOKEN_FILE' };
  }
  if (process.env.FAVRO_PASSWORD_FILE) {
    return { value: await readSecretFile(process.env.FAVRO_PASSWORD_FILE), source: 'FAVRO_PASSWORD_FILE' };
  }
  return null;
}

/** Find the email. The order is: command line, environment, stored file. */
export function resolveEmail(options = {}, record = null) {
  if (options.email) return { value: options.email, source: '--email' };
  if (process.env.FAVRO_EMAIL) return { value: process.env.FAVRO_EMAIL, source: 'FAVRO_EMAIL' };
  if (record?.email) return { value: record.email, source: 'credential file' };
  return null;
}

/** Find the organization id. The order is: command line, environment, stored file. */
export function resolveOrganizationId(options = {}, record = null) {
  return (
    options.org ||
    options.organizationId ||
    process.env.FAVRO_ORGANIZATION_ID ||
    process.env.FAVRO_ORG_ID ||
    record?.organizationId ||
    null
  );
}

/** Find the Favro API location. The order is: command line, environment, stored, default. */
export function resolveBaseUrl(options = {}, record = null) {
  return options.baseUrl || process.env.FAVRO_API_BASE_URL || record?.baseUrl || DEFAULT_BASE_URL;
}

/** Find the Favro web location. The order is: command line, environment, stored, default. */
export function resolveWebUrl(options = {}, record = null) {
  return options.webUrl || process.env.FAVRO_WEB_URL || record?.webUrl || DEFAULT_WEB_URL;
}

/** Find the text before a sequential id, for example "ABC-". The order is: command line, environment, stored file. */
export function resolveKeyPrefix(options = {}, record = null) {
  return options.keyPrefix ?? process.env.FAVRO_KEY_PREFIX ?? record?.keyPrefix ?? '';
}

/**
 * Resolve every credential.
 * The command line wins over the environment, and the environment wins over
 * the stored file.
 */
export async function loadCredentials(options = {}) {
  const record = await readCredentialRecord();

  const email = resolveEmail(options, record);
  const secret = await resolveSecret(options);
  const organizationId = resolveOrganizationId(options, record);
  const baseUrl = resolveBaseUrl(options, record);
  const webUrl = resolveWebUrl(options, record);

  const token = secret ? secret.value : record ? decodeRecord(record) : null;
  const tokenSource = secret ? secret.source : record ? 'credential file' : null;

  if (!email || !token) {
    const missing = [!email && 'the email', !token && 'the token or password'].filter(Boolean).join(' and ');
    throw new Error(
      `No Favro credentials found: ${missing} is missing.\n` +
        'Run "favro login", or pass --email with --token-file, or set FAVRO_EMAIL and FAVRO_TOKEN.'
    );
  }

  return {
    email: email.value,
    token,
    organizationId,
    baseUrl,
    webUrl,
    keyPrefix: resolveKeyPrefix(options, record),
    emailSource: email.source,
    tokenSource,
    source: tokenSource,
  };
}
