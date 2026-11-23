import { environment } from "@raycast/api";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const BINARY = path.join(environment.assetsPath, "screenshot-namer");

/**
 * How a failure should be handled.
 * - `unavailable`: Apple Intelligence is off or this Mac is ineligible. Only
 *   the user can fix it, so stop working and say so.
 * - `model`: the model reported itself available but generation failed anyway.
 *   This is the ModelManagerError 1008 case that stalled the watcher for a
 *   whole evening. Transient — back off, then retry.
 * - `image`/`other`: this one file is the problem. Skip it, keep going.
 */
export type FailureKind = "unavailable" | "model" | "image" | "other";

export class DescribeError extends Error {
  readonly kind: FailureKind;

  constructor(message: string, kind: FailureKind) {
    super(message);
    this.name = "DescribeError";
    this.kind = kind;
  }

  /** Whether retrying this same file later stands a chance of succeeding. */
  get transient(): boolean {
    return this.kind === "model" || this.kind === "unavailable";
  }
}

type HelperOutput = {
  ok: boolean;
  title?: string;
  source?: string;
  ocrCharacters?: number;
  durationMs?: number;
  error?: string;
  available?: boolean;
  kind?: FailureKind;
};

/**
 * Older builds of the helper do not report a `kind`, so fall back to reading the
 * message. Keeping this means the extension still degrades correctly if the
 * Swift helper has not been rebuilt yet.
 */
function inferKind(output: HelperOutput): FailureKind {
  if (output.kind) return output.kind;
  const message = output.error ?? "";
  if (output.available === false) return "unavailable";
  if (/apple intelligence|not eligible|downloading|not ready/i.test(message)) return "unavailable";
  if (/modelmanager|1008|generation|guardrail|inference/i.test(message)) return "model";
  if (/no file at|could not decode|unreadable/i.test(message)) return "image";
  return "other";
}

function helperPath(): string {
  if (!existsSync(BINARY)) {
    throw new DescribeError(
      "The screenshot-namer helper is missing from the extension assets. Run `npm run build:swift` and reload the extension.",
      "other",
    );
  }
  // Raycast does not always preserve the executable bit when copying assets.
  if ((statSync(BINARY).mode & 0o111) === 0) {
    chmodSync(BINARY, 0o755);
  }
  return BINARY;
}

async function invoke(args: string[], timeout: number): Promise<HelperOutput> {
  let stdout = "";
  try {
    ({ stdout } = await run(helperPath(), args, { timeout, maxBuffer: 1024 * 1024 }));
  } catch (error) {
    // The helper reports its own failures as JSON on stdout with a non-zero
    // exit code, so prefer that over the raw spawn error.
    const withOutput = error as { stdout?: string; killed?: boolean; message?: string };
    if (withOutput.killed) {
      throw new DescribeError("The on-device model took too long to answer.", "model");
    }
    if (!withOutput.stdout) {
      throw new DescribeError(withOutput.message ?? "The screenshot-namer helper failed to run.", "other");
    }
    stdout = withOutput.stdout;
  }

  // The helper can emit framework chatter on stdout before its JSON, so take
  // the last line rather than the whole stream.
  const line = stdout.trim().split("\n").pop() ?? "";
  try {
    return JSON.parse(line) as HelperOutput;
  } catch {
    throw new DescribeError(`Unexpected output from the helper: ${stdout.trim().slice(0, 200)}`, "other");
  }
}

export type ModelStatus = { ok: true } | { ok: false; kind: FailureKind; message: string };

/**
 * Asks the helper to actually generate something rather than just reading
 * `SystemLanguageModel.availability`. The availability flag reported
 * `.available` for hours while every real call failed, which is precisely how
 * the watcher came to sit there doing nothing, so "available" is not trusted
 * unless a real generation succeeds.
 */
export async function probeModel(): Promise<ModelStatus> {
  try {
    const result = await invoke(["--probe"], 30_000);
    if (result.ok) return { ok: true };
    return { ok: false, kind: inferKind(result), message: result.error ?? "The on-device model is unavailable." };
  } catch (error) {
    const failure = error as DescribeError;
    return { ok: false, kind: failure.kind ?? "other", message: failure.message };
  }
}

export type Description = {
  title: string;
  source: string;
  durationMs: number;
};

export async function describe(imagePath: string, maxWords: number): Promise<Description> {
  const result = await invoke(["--image", imagePath, "--max-words", String(maxWords)], 90_000);
  if (!result.ok || !result.title) {
    throw new DescribeError(result.error ?? "The on-device model did not return a title.", inferKind(result));
  }
  return {
    title: result.title,
    source: result.source ?? "on-device-model",
    durationMs: result.durationMs ?? 0,
  };
}
