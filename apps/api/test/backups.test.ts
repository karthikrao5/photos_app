import { describe, expect, it } from 'vitest';
import { backupFileName, parseBackupFile, type BackupFile } from '../src/backups/files.ts';
import { backupHealth, OVERDUE_AFTER_MS, type RunSummary } from '../src/backups/health.ts';
import { MIN_KEEP, selectForDeletion } from '../src/backups/retention.ts';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-08T12:00:00Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * DAY);

describe('backup file names', () => {
  it('round-trips the timestamp and ignores foreign files', () => {
    const name = backupFileName(new Date('2026-12-08T03:00:05.123Z'));
    expect(name).toBe('photos-20261208T030005Z.dump');
    expect(parseBackupFile(name)).toEqual({
      name,
      createdAt: new Date('2026-12-08T03:00:05Z'),
      partial: false,
    });
    expect(parseBackupFile(`${name}.partial`)?.partial).toBe(true);
    for (const foreign of ['notes.txt', 'photos-latest.dump', 'photos-20261208T030005Z.dump.bak']) {
      expect(parseBackupFile(foreign)).toBeNull();
    }
  });
});

describe('retention', () => {
  const file = (d: number, partial = false): BackupFile => ({
    name: `${d}${partial ? '.partial' : ''}`,
    createdAt: daysAgo(d),
    partial,
  });

  it('keeps everything inside the window', () => {
    const files = Array.from({ length: 14 }, (_, i) => file(i));
    expect(selectForDeletion(files, now, 14)).toEqual([]);
  });

  it('deletes completed backups older than the window', () => {
    const files = [file(0), file(1), file(2), file(15), file(30)];
    expect(selectForDeletion(files, now, 14).map((f) => f.name)).toEqual(['15', '30']);
  });

  it(`always keeps the newest ${MIN_KEEP}, however old`, () => {
    const files = [file(40), file(50), file(60), file(70)];
    expect(selectForDeletion(files, now, 14).map((f) => f.name)).toEqual(['70']);
  });

  it('removes abandoned partial files but not one that may still be running', () => {
    const files = [file(0, true), file(2, true), file(0)];
    expect(selectForDeletion(files, now, 14).map((f) => f.name)).toEqual(['2.partial']);
  });
});

describe('backup health', () => {
  const run = (status: RunSummary['status'], finishedAgoMs: number): RunSummary => ({
    status,
    startedAt: new Date(now.getTime() - finishedAgoMs - 1000),
    finishedAt: status === 'running' ? null : new Date(now.getTime() - finishedAgoMs),
  });

  it('is "never" with no successful backup', () => {
    expect(backupHealth([], now).state).toBe('never');
  });

  it('is ok after a recent success', () => {
    expect(backupHealth([run('succeeded', 3600_000)], now)).toMatchObject({
      state: 'ok',
      running: false,
    });
  });

  it('is overdue when the last success is too old', () => {
    expect(backupHealth([run('succeeded', OVERDUE_AFTER_MS + 1)], now).state).toBe('overdue');
  });

  it('is failing when the latest finished attempt failed, even after an older success', () => {
    const s = backupHealth([run('failed', 1000), run('succeeded', 2 * DAY)], now);
    expect(s.state).toBe('failing');
    expect(s.lastSuccessAt).not.toBeNull();
  });

  it('reports a backup in progress without changing the state', () => {
    const s = backupHealth([run('running', 0), run('succeeded', 3600_000)], now);
    expect(s).toMatchObject({ state: 'ok', running: true });
  });
});
