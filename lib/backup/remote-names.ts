// Remote blob names: a timestamp, and on newer backups a key tag.
//
// Import-free on purpose. `BackupSection` reads dates out of these names to
// show "Last backup <date>" and to label restore points, and pulling in
// `backup-service` for that would drag expo-file-system and the whole
// WatermelonDB row source into every screen that only wants a date.
//
// The name carries no user id, device name or email because the blob may sit in
// a cloud account shared with other people. The key tag (`backupKeyTag` in
// `crypto.ts`) says only which key wrote a blob, so setup can tell the reader's
// own backups from others without downloading one. It follows the timestamp, so
// names still sort by date. Older blobs carry no tag: their key is unknown.

/** Every blob this app writes starts with this, and `list` filters on it. */
export const REMOTE_FILENAME_PREFIX = 'mera-backup-';

const KEY_TAG = /^[0-9a-f]{16}$/;
const NAME = /^mera-backup-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:-k([0-9a-f]{16}))?\.bin$/;

/** Timestamp, then the key tag when given. No user id, no device name, no email. */
export function remoteFilenameFor(createdAt: number, keyTag?: string): string {
  if (keyTag !== undefined && !KEY_TAG.test(keyTag)) throw new Error('Backup key tag must be 16 hex digits');
  const tag = keyTag === undefined ? '' : `-k${keyTag}`;
  return `${REMOTE_FILENAME_PREFIX}${new Date(createdAt).toISOString().replace(/[:.]/g, '-')}${tag}.bin`;
}

/** The key tag in a remote name, or null for an older blob (no tag) or a name that is not ours. */
export function keyTagFromRemoteFilename(pathOrName: string): string | null {
  return (pathOrName.split('/').pop() ?? '').match(NAME)?.[6] ?? null;
}

/**
 * The inverse of `remoteFilenameFor`, from a bare name or a full remote path.
 * Null for anything that is not one of ours, so a stray file in the folder
 * never becomes a date on screen.
 */
export function createdAtFromRemoteFilename(pathOrName: string): number | null {
  const m = (pathOrName.split('/').pop() ?? '').match(NAME);
  if (!m) return null;
  const ms = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isFinite(ms) ? ms : null;
}
