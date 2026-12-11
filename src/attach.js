// Pure helpers for the attach command. They have no network or file access, so
// the tests can check the MIME guess, the size limit and the size formatting
// directly.

// Favro documents a 10 MB maximum for a REST API attachment. Use 10 MiB, the
// larger reading of "10 MB".
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

const MIME_BY_EXTENSION = {
  txt: 'text/plain',
  md: 'text/markdown',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  json: 'application/json',
  csv: 'text/csv',
};

/** Guess the MIME type from the file extension; a generic type when unknown. */
export function guessMimeType(filename) {
  const match = /\.([A-Za-z0-9]+)$/.exec(String(filename));
  const ext = match ? match[1].toLowerCase() : '';
  return MIME_BY_EXTENSION[ext] || 'application/octet-stream';
}

/** Format a byte count as a short human-readable string. */
export function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Throw when the file is larger than the Favro limit. */
export function ensureWithinLimit(bytes, max = MAX_ATTACHMENT_BYTES) {
  if (bytes > max) {
    throw new Error(
      `The file is ${formatSize(bytes)}, over the ${formatSize(max)} Favro limit. The tool did not upload anything.`
    );
  }
}
