import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".heic", ".gif", ".tiff", ".tif", ".webp"]);

/**
 * macOS default screenshot names across locales all carry an ISO date followed
 * by a dotted or colon-separated time: "Screenshot 2026-09-01 at 10.55.41 AM.png",
 * "Bildschirmfoto 2026-09-01 um 10.55.41.png", "Capture d'ecran 2026-09-01 a 10.55.41.png".
 * Recent macOS versions separate the time from AM/PM with U+202F rather than a
 * plain space, which JavaScript's \s does cover.
 */
const DEFAULT_NAME_PATTERN = /\d{4}-\d{2}-\d{2}\s+\S+\s+\d{1,2}[.:]\d{2}[.:]\d{2}/u;

export type Candidate = {
  path: string;
  name: string;
  inode: string;
  takenAt: Date;
  modifiedAt: Date;
  size: number;
};

export function isImage(filePath: string): boolean {
  return IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

/**
 * Spotlight records a screen-capture flag on every screenshot, which is locale
 * independent and survives renaming. It is only available where the volume is
 * indexed, so fall back to the default filename shape.
 */
export async function isScreenshot(filePath: string): Promise<boolean> {
  if (DEFAULT_NAME_PATTERN.test(path.basename(filePath))) return true;
  try {
    const { stdout } = await run("mdls", ["-raw", "-name", "kMDItemIsScreenCapture", filePath], {
      timeout: 4000,
    });
    return stdout.trim() === "1";
  } catch {
    return false;
  }
}

export async function listImages(folder: string): Promise<Candidate[]> {
  let entries: string[];
  try {
    entries = await readdir(folder);
  } catch (error) {
    throw new Error(`Cannot read ${folder}: ${(error as Error).message}`);
  }

  const candidates = await Promise.all(
    entries
      .filter((name) => !name.startsWith(".") && isImage(name))
      .map(async (name) => {
        const filePath = path.join(folder, name);
        try {
          const info = await stat(filePath);
          if (!info.isFile()) return undefined;
          return {
            path: filePath,
            name,
            inode: String(info.ino),
            takenAt: info.birthtime,
            modifiedAt: info.mtime,
            size: info.size,
          } satisfies Candidate;
        } catch {
          return undefined;
        }
      }),
  );

  return candidates
    .filter((candidate): candidate is Candidate => candidate !== undefined)
    .sort((a, b) => b.takenAt.getTime() - a.takenAt.getTime());
}

/** `screencapture` writes in one go, but give the file a moment to settle. */
export function isSettled(candidate: Candidate, now = Date.now()): boolean {
  return candidate.size > 0 && now - candidate.modifiedAt.getTime() > 1500;
}

/** Paths currently selected in Finder, if Finder is running. */
export async function finderSelection(): Promise<string[]> {
  const script = `
    tell application "System Events"
      if not (exists process "Finder") then return ""
    end tell
    tell application "Finder"
      set chosen to selection as alias list
      set output to ""
      repeat with item_ in chosen
        set output to output & POSIX path of (item_ as alias) & linefeed
      end repeat
      return output
    end tell`;
  const { stdout } = await run("osascript", ["-e", script], { timeout: 8000 });
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}
