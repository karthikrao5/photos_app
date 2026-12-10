import path from 'node:path';
import type pg from 'pg';
import type { Job } from 'pg-boss';
import { currentLibraryId, withLibrary } from '../db/scope.ts';

/** Every job about library data names its library, and runs in that library's scope. */
export interface LibraryJob {
  libraryId: string;
}

/** Job data for the current library. Call inside a library scope. */
export function libraryJob<T extends object>(data: T): T & LibraryJob {
  return { ...data, libraryId: currentLibraryId() };
}

/** A singleton key that only collides within the current library. */
export function librarySingleton(key = ''): string {
  return key ? `${currentLibraryId()}:${key}` : currentLibraryId();
}

/** Wraps a pg-boss handler so each job runs in its library's scope. */
export function inLibraryScope<T extends object>(
  pool: pg.Pool,
  handler: (job: Job<T & LibraryJob>) => Promise<void>,
): (jobs: Job<T & LibraryJob>[]) => Promise<void> {
  return async (jobs) => {
    for (const job of jobs) {
      await withLibrary(pool, job.data.libraryId, null, () => handler(job));
    }
  };
}

/** Generated files for one library live in their own folder under DATA_DIR. */
export function libraryDataDir(dataDir: string, libraryId = currentLibraryId()): string {
  return path.join(dataDir, 'libraries', libraryId);
}
