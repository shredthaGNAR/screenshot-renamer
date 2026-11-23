import { existsSync } from "node:fs";
import path from "node:path";
import type { DatePrefix, NameStyle } from "./preferences";

const MAX_BASENAME_BYTES = 200;

/**
 * "A screenshot of the Finder window" should become "finder-window", not
 * "a-of-the-finder-window", so the throat-clearing is removed as a whole phrase
 * rather than word by word.
 */
const LEAD_IN =
  /^\s*(?:(?:a|an|the)\s+)?(?:screen\s?shots?|screenshots?|screen\s?captures?|screencaptures?|images?|pictures?|photos?)\s+(?:of|showing|depicting|displaying)\s+(?:(?:a|an|the)\s+)?/iu;

/**
 * The Swift helper sanitizes its own output, but the same cleanup runs here so
 * a hand-typed or otherwise unusual title cannot produce a strange file name.
 */
function words(title: string): string[] {
  let text = title.trim().split("\n")[0] ?? "";

  // Drop a leading "Title:" / "File name:" style label.
  const colon = text.indexOf(":");
  if (colon > 0 && colon < 12) text = text.slice(colon + 1);
  text = text.replace(/^[\s"'`*_.-]+|[\s"'`*_.-]+$/gu, "");
  const trimmed = text.replace(LEAD_IN, "");
  if (trimmed.trim().length > 0) text = trimmed;

  return text
    .split(/[\s_/\\]+/u)
    .map((word) => word.replace(/[^\p{L}\p{N}&.-]/gu, "").replace(/^[.-]+|[.-]+$/gu, ""))
    .filter((word) => word.length > 0);
}

function titleCase(word: string): string {
  // Leave acronyms and things like "iPhone" or "macOS" as the model wrote them.
  if (/[A-Z]/u.test(word.slice(1))) return word;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function join(parts: string[], style: NameStyle): string {
  switch (style) {
    case "snake":
      return parts.map((w) => w.toLowerCase()).join("_");
    case "title":
      return parts.map(titleCase).join(" ");
    case "lower":
      return parts.map((w) => w.toLowerCase()).join(" ");
    case "kebab":
    default:
      return parts.map((w) => w.toLowerCase()).join("-");
  }
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function prefixFor(taken: Date, kind: DatePrefix): string {
  const date = `${taken.getFullYear()}-${pad(taken.getMonth() + 1)}-${pad(taken.getDate())}`;
  switch (kind) {
    case "date":
      return date;
    case "datetime":
      return `${date}-${pad(taken.getHours())}${pad(taken.getMinutes())}`;
    case "none":
    default:
      return "";
  }
}

/** Trims a base name to stay inside the 255-byte limit APFS enforces. */
function clampBytes(base: string): string {
  let out = base;
  while (Buffer.byteLength(out, "utf8") > MAX_BASENAME_BYTES) {
    // Drop whole words where possible rather than cutting mid-word.
    const boundary = Math.max(out.lastIndexOf("-"), out.lastIndexOf("_"), out.lastIndexOf(" "));
    out = out.slice(0, boundary > 0 ? boundary : out.length - 1);
  }
  return out;
}

export type NameOptions = {
  maxWords: number;
  nameStyle: NameStyle;
  datePrefix: DatePrefix;
  takenAt: Date;
};

/**
 * Turns a model title into a full destination path, avoiding collisions with
 * whatever is already in the folder.
 */
export function destinationFor(originalPath: string, title: string, options: NameOptions): string {
  const directory = path.dirname(originalPath);
  const extension = path.extname(originalPath).toLowerCase();

  const parts = words(title).slice(0, options.maxWords);
  const described = parts.length > 0 ? join(parts, options.nameStyle) : "untitled";
  const prefix = prefixFor(options.takenAt, options.datePrefix);
  const separator = options.nameStyle === "title" || options.nameStyle === "lower" ? " " : "-";
  const base = clampBytes(prefix ? `${prefix}${separator}${described}` : described);

  let candidate = path.join(directory, `${base}${extension}`);
  let counter = 2;
  while (candidate !== originalPath && existsSync(candidate)) {
    candidate = path.join(directory, `${base}${separator}${counter}${extension}`);
    counter += 1;
  }
  return candidate;
}
