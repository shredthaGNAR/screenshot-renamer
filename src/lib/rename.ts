import { rename as renameFile, stat } from "node:fs/promises";
import { destinationFor } from "./format";
import {
  clearFailure,
  markProcessed,
  recordFailure,
  recordRename,
  type FailureRecord,
  type RenameRecord,
} from "./history";
import { DescribeError, describe, type FailureKind } from "./namer";
import type { Preferences } from "./preferences";

export type RenameOutcome =
  | { status: "renamed"; record: RenameRecord; source: string; durationMs: number }
  | { status: "unchanged"; path: string; reason: string }
  | { status: "failed"; path: string; error: DescribeError; kind: FailureKind; failure?: FailureRecord };

function asDescribeError(error: unknown): DescribeError {
  if (error instanceof DescribeError) return error;
  return new DescribeError((error as Error).message ?? String(error), "other");
}

/**
 * Describes one image with the on-device model and moves it into place.
 *
 * A failure is recorded against the file rather than silently dropped, so the
 * watcher can stop retrying a hopeless file and the list view can show the
 * reason instead of leaving the user to notice nothing happened.
 */
export async function renameScreenshot(filePath: string, prefs: Preferences): Promise<RenameOutcome> {
  let inode: string;
  let takenAt: Date;
  try {
    const info = await stat(filePath);
    inode = String(info.ino);
    takenAt = info.birthtime;
  } catch (error) {
    const failure = asDescribeError(error);
    return { status: "failed", path: filePath, error: failure, kind: failure.kind };
  }

  try {
    const description = await describe(filePath, prefs.maxWords);
    const destination = destinationFor(filePath, description.title, {
      maxWords: prefs.maxWords,
      nameStyle: prefs.nameStyle,
      datePrefix: prefs.datePrefix,
      takenAt,
    });

    if (destination === filePath) {
      await markProcessed([inode]);
      await clearFailure(inode);
      return { status: "unchanged", path: filePath, reason: "Already named that" };
    }

    await renameFile(filePath, destination);
    await markProcessed([inode]);
    await clearFailure(inode);

    const record: RenameRecord = { from: filePath, to: destination, title: description.title, at: Date.now() };
    await recordRename(record);
    return { status: "renamed", record, source: description.source, durationMs: description.durationMs };
  } catch (error) {
    const failure = asDescribeError(error);
    // A model outage is not this file's fault, so it does not consume the
    // file's attempt budget — the watcher backs off globally instead.
    const record = await recordFailure(inode, filePath, failure.message, failure.kind, !failure.transient);
    // A file that will never work is marked done so it stops holding a slot.
    if (record.exhausted) {
      await markProcessed([inode]);
    }
    return { status: "failed", path: filePath, error: failure, kind: failure.kind, failure: record };
  }
}
