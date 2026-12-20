// Remote names carry a timestamp and, on newer blobs, a key tag. Setup reads the tag to tell the
// reader's own backups from others without downloading one, so the tag must round trip, older
// names must stay readable (date, no tag), and names must still sort by date.

import { backupKeyTag } from '@/lib/backup/crypto';
import {
  createdAtFromRemoteFilename,
  keyTagFromRemoteFilename,
  remoteFilenameFor,
} from '@/lib/backup/remote-names';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const OTHER_KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 99);
const AT = Date.UTC(2026, 11, 20, 9, 30, 15, 123);

describe('backupKeyTag', () => {
  it('is 16 hex digits, stable for a key and different for another key', () => {
    expect(backupKeyTag(KEY)).toMatch(/^[0-9a-f]{16}$/);
    expect(backupKeyTag(KEY)).toBe(backupKeyTag(Uint8Array.from(KEY)));
    expect(backupKeyTag(OTHER_KEY)).not.toBe(backupKeyTag(KEY));
  });
});

describe('remote names', () => {
  it('round trips the date and the key tag, from a bare name or a path', () => {
    const name = remoteFilenameFor(AT, backupKeyTag(KEY));
    expect(name).toBe(`mera-backup-2026-12-20T09-30-15-123Z-k${backupKeyTag(KEY)}.bin`);
    expect(createdAtFromRemoteFilename(`Mera/${name}`)).toBe(AT);
    expect(keyTagFromRemoteFilename(`Mera/${name}`)).toBe(backupKeyTag(KEY));
  });

  it('reads an older name with no tag as dated, key unknown', () => {
    const name = remoteFilenameFor(AT);
    expect(name).toBe('mera-backup-2026-12-20T09-30-15-123Z.bin');
    expect(createdAtFromRemoteFilename(name)).toBe(AT);
    expect(keyTagFromRemoteFilename(name)).toBeNull();
  });

  it('ignores names that are not ours', () => {
    for (const name of ['notes.bin', 'mera-backup-2026-12-20T09-30-15-123Z-kXYZ.bin', 'mera-backup-x.bin']) {
      expect(createdAtFromRemoteFilename(name)).toBeNull();
      expect(keyTagFromRemoteFilename(name)).toBeNull();
    }
  });

  it('refuses a malformed tag rather than write a name nothing can read back', () => {
    expect(() => remoteFilenameFor(AT, 'abc')).toThrow();
  });

  it('still sorts by date when tagged and untagged names mix', () => {
    const names = [
      remoteFilenameFor(AT + 2000, backupKeyTag(OTHER_KEY)),
      remoteFilenameFor(AT),
      remoteFilenameFor(AT + 1000, backupKeyTag(KEY)),
    ];
    expect([...names].sort().map(createdAtFromRemoteFilename)).toEqual([AT, AT + 1000, AT + 2000]);
  });
});
