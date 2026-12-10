/** Backup dump naming. Retention only ever deletes objects matching these patterns. */
const DONE = /^photos-(\d{8}T\d{6}Z)\.dump$/;
const PARTIAL = /^photos-(\d{8}T\d{6}Z)\.dump\.partial$/;

export function backupFileName(at: Date): string {
  const stamp = at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  return `photos-${stamp}.dump`;
}

function parseStamp(stamp: string): Date {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(stamp)!;
  return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!));
}

export interface BackupFile {
  name: string;
  createdAt: Date;
  partial: boolean;
}

/** Recognizes our own backup files; anything else in the folder is left alone. */
export function parseBackupFile(name: string): BackupFile | null {
  const done = DONE.exec(name);
  if (done) return { name, createdAt: parseStamp(done[1]!), partial: false };
  const partial = PARTIAL.exec(name);
  if (partial) return { name, createdAt: parseStamp(partial[1]!), partial: true };
  return null;
}
