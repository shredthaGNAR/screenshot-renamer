import { LocalStorage } from "@raycast/api";

const PROCESSED_KEY = "processed-inodes";
const HISTORY_KEY = "rename-history";
const WATCH_START_KEY = "watch-started-at";
const FAILURES_KEY = "rename-failures";
const BACKOFF_KEY = "model-backoff-until";

const MAX_PROCESSED = 500;
const MAX_HISTORY = 50;

/** Attempts on one file before the watcher stops trying and says why. */
export const MAX_ATTEMPTS = 4;

export type RenameRecord = {
  from: string;
  to: string;
  title: string;
  at: number;
};

export type FailureRecord = {
  inode: string;
  path: string;
  attempts: number;
  message: string;
  kind: string;
  at: number;
  /** True once the watcher has stopped retrying this file on its own. */
  exhausted: boolean;
};

async function readJSON<T>(key: string, fallback: T): Promise<T> {
  const raw = await LocalStorage.getItem<string>(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Renaming changes the path, so files are tracked by inode: stable across a
 * rename on the same volume, and it keeps the watcher from picking a screenshot
 * back up under its new name.
 */
export async function processedInodes(): Promise<Set<string>> {
  return new Set(await readJSON<string[]>(PROCESSED_KEY, []));
}

export async function markProcessed(inodes: string[]): Promise<void> {
  if (inodes.length === 0) return;
  const existing = await readJSON<string[]>(PROCESSED_KEY, []);
  const merged = [...existing.filter((value) => !inodes.includes(value)), ...inodes];
  await LocalStorage.setItem(PROCESSED_KEY, JSON.stringify(merged.slice(-MAX_PROCESSED)));
}

export async function history(): Promise<RenameRecord[]> {
  return readJSON<RenameRecord[]>(HISTORY_KEY, []);
}

export async function recordRename(record: RenameRecord): Promise<void> {
  const existing = await history();
  await LocalStorage.setItem(HISTORY_KEY, JSON.stringify([record, ...existing].slice(0, MAX_HISTORY)));
}

export async function forgetRename(record: RenameRecord): Promise<void> {
  const existing = await history();
  const remaining = existing.filter((entry) => !(entry.to === record.to && entry.at === record.at));
  await LocalStorage.setItem(HISTORY_KEY, JSON.stringify(remaining));
}

/**
 * The watcher must not rename the backlog that was already in the folder the
 * first time it runs, so the first tick only records where it started.
 */
export async function watchStartedAt(): Promise<number> {
  const existing = await LocalStorage.getItem<string>(WATCH_START_KEY);
  if (existing) {
    const parsed = Number.parseInt(existing, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  const now = Date.now();
  await LocalStorage.setItem(WATCH_START_KEY, String(now));
  return now;
}

/**
 * Per-file failure bookkeeping. Without this the watcher retried a failing
 * screenshot on every single tick, forever, with nothing shown to the user —
 * which is how four screenshots sat unnamed overnight while the model was sick.
 */
export async function failures(): Promise<Record<string, FailureRecord>> {
  return readJSON<Record<string, FailureRecord>>(FAILURES_KEY, {});
}

/**
 * `countsTowardLimit` is false when the model service is at fault rather than
 * the file. A model outage would otherwise burn through every file's attempt
 * budget and park the whole folder in "needs attention" for a problem that had
 * nothing to do with any of them.
 */
export async function recordFailure(
  inode: string,
  filePath: string,
  message: string,
  kind: string,
  countsTowardLimit: boolean,
): Promise<FailureRecord> {
  const all = await failures();
  const previous = all[inode]?.attempts ?? 0;
  const attempts = countsTowardLimit ? previous + 1 : previous;
  const record: FailureRecord = {
    inode,
    path: filePath,
    attempts,
    message,
    kind,
    at: Date.now(),
    exhausted: countsTowardLimit && attempts >= MAX_ATTEMPTS,
  };
  all[inode] = record;
  await LocalStorage.setItem(FAILURES_KEY, JSON.stringify(all));
  return record;
}

export async function clearFailure(inode: string): Promise<void> {
  const all = await failures();
  if (!(inode in all)) return;
  delete all[inode];
  await LocalStorage.setItem(FAILURES_KEY, JSON.stringify(all));
}

/** Lets the user put an exhausted file back in the queue by hand. */
export async function retryFailure(inode: string): Promise<void> {
  await clearFailure(inode);
}

/**
 * When the model service itself is failing, every file will fail, so pause the
 * whole watcher for a while instead of burning a generation attempt per file
 * per tick.
 */
export async function modelBackoffUntil(): Promise<number> {
  const raw = await LocalStorage.getItem<string>(BACKOFF_KEY);
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function setModelBackoff(milliseconds: number): Promise<void> {
  await LocalStorage.setItem(BACKOFF_KEY, String(Date.now() + milliseconds));
}

export async function clearModelBackoff(): Promise<void> {
  await LocalStorage.removeItem(BACKOFF_KEY);
}
