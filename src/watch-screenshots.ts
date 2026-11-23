import { showHUD, updateCommandMetadata } from "@raycast/api";
import {
  clearModelBackoff,
  failures,
  markProcessed,
  modelBackoffUntil,
  processedInodes,
  setModelBackoff,
  watchStartedAt,
} from "./lib/history";
import { probeModel } from "./lib/namer";
import { preferences } from "./lib/preferences";
import { renameScreenshot } from "./lib/rename";
import { isScreenshot, isSettled, listImages, type Candidate } from "./lib/screenshots";

/** Renaming is a second or two each, so cap a tick rather than stall the queue. */
const MAX_PER_TICK = 4;

/** Anything older than this was not taken while the watcher was meant to be running. */
const MAX_BACKLOG_MS = 24 * 60 * 60 * 1000;

/**
 * How long to leave the model alone after it fails. The failure mode this
 * guards against is real: the model reported itself available while every
 * generation failed, and the watcher retried every file on every tick for
 * hours, renaming nothing and telling the user nothing.
 */
const BACKOFF_MS = 10 * 60 * 1000;

function label(count: number): string {
  return `${count} screenshot${count === 1 ? "" : "s"}`;
}

export default async function Command() {
  const prefs = preferences();
  if (!prefs.autoRename) {
    await updateCommandMetadata({ subtitle: "Automatic renaming is off" });
    return;
  }

  // While the model is sick, one cheap probe per tick beats one failed
  // generation per pending file per tick.
  const backoffUntil = await modelBackoffUntil();
  if (Date.now() < backoffUntil) {
    const status = await probeModel();
    if (!status.ok) {
      const minutes = Math.max(1, Math.round((backoffUntil - Date.now()) / 60_000));
      await updateCommandMetadata({ subtitle: `Model unavailable — retrying in ${minutes}m: ${status.message}` });
      return;
    }
    await clearModelBackoff();
  }

  const startedAt = await watchStartedAt();
  const [processed, failed] = await Promise.all([processedInodes(), failures()]);

  let candidates: Candidate[];
  try {
    candidates = await listImages(prefs.folder);
  } catch (error) {
    await updateCommandMetadata({ subtitle: (error as Error).message });
    return;
  }

  const now = Date.now();
  const fresh = candidates.filter((candidate) => {
    const takenAt = candidate.takenAt.getTime();
    if (takenAt < startedAt || now - takenAt >= MAX_BACKLOG_MS) return false;
    if (processed.has(candidate.inode)) return false;
    if (failed[candidate.inode]?.exhausted) return false;
    return isSettled(candidate, now);
  });

  const pending: Candidate[] = [];
  for (const candidate of fresh) {
    if (pending.length === MAX_PER_TICK) break;
    if (prefs.onlyScreenshots && !(await isScreenshot(candidate.path))) {
      // Not a screenshot and never will be — stop reconsidering it every tick.
      await markProcessed([candidate.inode]);
      continue;
    }
    pending.push(candidate);
  }

  const stuck = Object.values(failed).filter((entry) => entry.exhausted).length;

  if (pending.length === 0) {
    await updateCommandMetadata({
      subtitle: stuck > 0 ? `Watching ${prefs.folder} — ${label(stuck)} need attention` : `Watching ${prefs.folder}`,
    });
    return;
  }

  const renamedNames: string[] = [];
  let modelFailure: string | undefined;
  let fileFailures = 0;

  for (const candidate of pending) {
    const outcome = await renameScreenshot(candidate.path, prefs);

    if (outcome.status === "renamed") {
      renamedNames.push(outcome.record.to.split("/").pop() ?? "");
      continue;
    }
    if (outcome.status !== "failed") continue;

    if (outcome.kind === "unavailable" || outcome.kind === "model") {
      // Every remaining file would fail the same way. Stop and back off.
      modelFailure = outcome.error.message;
      await setModelBackoff(BACKOFF_MS);
      break;
    }
    fileFailures += 1;
  }

  // Metadata is written before any HUD, because showing a HUD ends the command
  // and anything after it may never run.
  const parts: string[] = [];
  if (renamedNames.length > 0) parts.push(`Renamed ${label(renamedNames.length)}`);
  if (fileFailures > 0) parts.push(`${fileFailures} failed`);
  if (modelFailure) parts.push(`model error, pausing ${BACKOFF_MS / 60_000}m: ${modelFailure}`);
  if (parts.length === 0) parts.push(`Watching ${prefs.folder}`);
  await updateCommandMetadata({ subtitle: parts.join(" · ") });

  if (!prefs.notify) return;

  // One HUD per tick, at the very end, rather than one per file mid-loop.
  if (modelFailure && renamedNames.length === 0) {
    await showHUD(`Screenshot Renamer paused — ${modelFailure}`);
  } else if (renamedNames.length === 1) {
    await showHUD(`Renamed to ${renamedNames[0]}`);
  } else if (renamedNames.length > 1) {
    await showHUD(`Renamed ${label(renamedNames.length)}`);
  } else if (fileFailures > 0) {
    await showHUD(`Could not name ${label(fileFailures)} — open Rename Screenshots for details`);
  }
}
