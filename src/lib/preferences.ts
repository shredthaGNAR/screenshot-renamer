import { getPreferenceValues } from "@raycast/api";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";

export type NameStyle = "kebab" | "snake" | "title" | "lower";
export type DatePrefix = "none" | "date" | "datetime";

type RawPreferences = {
  screenshotFolder?: string;
  autoRename?: boolean;
  onlyScreenshots?: boolean;
  maxWords?: string;
  nameStyle?: NameStyle;
  datePrefix?: DatePrefix;
  notify?: boolean;
};

export type Preferences = {
  folder: string;
  autoRename: boolean;
  onlyScreenshots: boolean;
  maxWords: number;
  nameStyle: NameStyle;
  datePrefix: DatePrefix;
  notify: boolean;
};

/** Whatever `screencapture` is currently pointed at, falling back to the Desktop. */
export function systemScreenshotFolder(): string {
  try {
    const location = execFileSync("defaults", ["read", "com.apple.screencapture", "location"], {
      encoding: "utf8",
      timeout: 3000,
    }).trim();
    if (location) {
      return location.startsWith("~") ? path.join(homedir(), location.slice(1)) : location;
    }
  } catch {
    // The key is simply absent until the user changes the location.
  }
  return path.join(homedir(), "Desktop");
}

export function preferences(): Preferences {
  const raw = getPreferenceValues<RawPreferences>();
  const folder = raw.screenshotFolder?.trim() ? raw.screenshotFolder.trim() : systemScreenshotFolder();
  const maxWords = Number.parseInt(raw.maxWords ?? "8", 10);

  return {
    folder: folder.startsWith("~") ? path.join(homedir(), folder.slice(1)) : folder,
    autoRename: raw.autoRename ?? true,
    onlyScreenshots: raw.onlyScreenshots ?? true,
    maxWords: Number.isFinite(maxWords) ? Math.min(Math.max(maxWords, 3), 8) : 8,
    nameStyle: raw.nameStyle ?? "kebab",
    datePrefix: raw.datePrefix ?? "none",
    notify: raw.notify ?? true,
  };
}
