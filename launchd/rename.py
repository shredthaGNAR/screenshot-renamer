#!/usr/bin/python3
"""Rename new macOS screenshots with Apple's on-device model.

Triggered by the nz.glen.screenshot-renamer launchd agent (WatchPaths on the
screenshot folder). Uses the same Swift helper as the Raycast extension, so the
naming, options and failure handling match it.

    rename.py               process new screenshots (what launchd runs)
    rename.py --check       show config, helper and model status
    rename.py --dry-run     show what would be renamed, change nothing
    rename.py --undo-last   put the most recent rename back
    rename.py --test-notification

Written for the system /usr/bin/python3 (3.9), standard library only.
"""

import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

HOME = Path.home()
CONFIG_PATH = Path(os.environ.get("SCREENSHOT_RENAMER_CONFIG", HOME / ".config/screenshot-renamer/config"))
STATE_DIR = Path(os.environ.get("SCREENSHOT_RENAMER_STATE", HOME / "Library/Application Support/screenshot-renamer"))
LOCK_DIR = STATE_DIR / "lock"
FAILURES_FILE = STATE_DIR / "failures.json"
PROCESSED_FILE = STATE_DIR / "processed.json"
BACKOFF_FILE = STATE_DIR / "backoff-until"
HISTORY_FILE = STATE_DIR / "history.tsv"

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".heic", ".gif", ".tiff", ".tif", ".webp"}

# macOS default screenshot names in any locale: an ISO date, a word, then a
# dotted or colon-separated time. Recent macOS puts U+202F before AM/PM, which
# Python's \s matches. A renamed file never matches, so this is also the
# "not renamed yet" marker.
DEFAULT_NAME = re.compile(r"\d{4}-\d{2}-\d{2}\s+\S+\s+\d{1,2}[.:]\d{2}[.:]\d{2}")

# "A screenshot of the Finder window" -> "Finder window". The connector word is
# required so names such as "Photo Booth" survive.
LEAD_IN = re.compile(
    r"^\s*(?:(?:a|an|the)\s+)?(?:screen\s?shots?|screenshots?|screen\s?captures?|screencaptures?"
    r"|images?|pictures?|photos?)\s+(?:of|showing|depicting|displaying)\s+(?:(?:a|an|the)\s+)?",
    re.IGNORECASE,
)

DEFAULTS = {
    "SCREENSHOTS_DIR": "",
    "MAX_WORDS": "8",
    "NAME_STYLE": "kebab",
    "DATE_PREFIX": "none",
    "ONLY_SCREENSHOTS": "1",
    "NOTIFY": "1",
    "NOTIFY_SOUND": "",
    "NOTIFY_FAILURES": "1",
    "MAX_AGE_HOURS": "24",
    "MAX_ATTEMPTS": "4",
    "BACKOFF_MINUTES": "10",
    "NAMER": "",
}

MAX_BASENAME_BYTES = 200
LOG_LIMIT_BYTES = 512 * 1024


def log(message):
    print("%s  %s" % (datetime.now().strftime("%Y-%m-%d %H:%M:%S"), message), flush=True)


# --------------------------------------------------------------------- config


def system_screenshot_folder():
    try:
        out = subprocess.run(
            ["defaults", "read", "com.apple.screencapture", "location"],
            capture_output=True, text=True, timeout=3,
        ).stdout.strip()
        if out:
            return str(Path(out).expanduser())
    except Exception:
        pass
    return str(HOME / "Desktop")


def load_config():
    config = dict(DEFAULTS)
    if CONFIG_PATH.exists():
        for raw in CONFIG_PATH.read_text().splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            if key in config:
                config[key] = value.strip().strip('"').strip("'")
    if not config["SCREENSHOTS_DIR"]:
        config["SCREENSHOTS_DIR"] = system_screenshot_folder()
    config["SCREENSHOTS_DIR"] = str(Path(config["SCREENSHOTS_DIR"]).expanduser())
    return config


def as_int(config, key, low, high):
    try:
        return max(low, min(high, int(config[key])))
    except ValueError:
        return int(DEFAULTS[key])


def enabled(config, key):
    return config[key].strip().lower() in ("1", "true", "yes", "on")


def find_namer(config):
    candidates = []
    if config["NAMER"]:
        candidates.append(Path(config["NAMER"]).expanduser())
    here = Path(__file__).resolve().parent
    candidates += [
        here / "screenshot-namer",
        HOME / "Developer/Claude/screenshot-renamer/assets/screenshot-namer",
        HOME / ".config/raycast/extensions/screenshot-renamer/assets/screenshot-namer",
    ]
    for path in candidates:
        if path.is_file() and os.access(str(path), os.X_OK):
            return str(path)
    return None


# ---------------------------------------------------------------------- state


def read_json(path, fallback):
    try:
        return json.loads(path.read_text())
    except Exception:
        return fallback


def write_json(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value))
    tmp.replace(path)


def backoff_until():
    try:
        return float(BACKOFF_FILE.read_text().strip())
    except Exception:
        return 0.0


def acquire_lock():
    # WatchPaths fires several events per screenshot. A second run racing the
    # first would rename the same file twice, so only one runs at a time;
    # a lock older than five minutes is assumed to be left over from a crash.
    try:
        LOCK_DIR.mkdir()
        return True
    except FileExistsError:
        if time.time() - LOCK_DIR.stat().st_mtime > 300:
            LOCK_DIR.rmdir()
            try:
                LOCK_DIR.mkdir()
                return True
            except FileExistsError:
                return False
        return False


def trim_log():
    log_path = HOME / "Library/Logs/rename-screenshot.log"
    try:
        if log_path.stat().st_size > LOG_LIMIT_BYTES:
            lines = log_path.read_text(errors="replace").splitlines()[-500:]
            log_path.write_text("\n".join(lines) + "\n")
    except Exception:
        pass


# ------------------------------------------------------------------- helpers


def notify(config, title, body, sound=True):
    if not enabled(config, "NOTIFY"):
        return
    # Text goes in as arguments, never spliced into the script, so a file name
    # containing quotes cannot break or inject into the AppleScript.
    script = ["on run argv", "display notification (item 2 of argv) with title (item 1 of argv)"]
    if sound and config["NOTIFY_SOUND"]:
        script[1] += " sound name (item 3 of argv)"
    script.append("end run")
    args = ["osascript"]
    for line in script:
        args += ["-e", line]
    args += [title, body, config["NOTIFY_SOUND"]]
    try:
        subprocess.run(args, capture_output=True, timeout=10)
    except Exception as error:
        log("notification failed: %s" % error)


def infer_kind(output):
    # Older helper builds do not report a kind, so fall back to the message.
    if output.get("kind"):
        return output["kind"]
    message = output.get("error") or ""
    if output.get("available") is False:
        return "unavailable"
    if re.search(r"apple intelligence|not eligible|downloading|not ready", message, re.I):
        return "unavailable"
    if re.search(r"modelmanager|1008|generation|guardrail|inference|timed out", message, re.I):
        return "model"
    if re.search(r"no file at|could not decode|unreadable", message, re.I):
        return "image"
    return "other"


def run_namer(namer, args, timeout):
    try:
        result = subprocess.run([namer] + args, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "The on-device model timed out", "kind": "model"}
    lines = [line for line in result.stdout.strip().splitlines() if line.strip().startswith("{")]
    if not lines:
        return {"ok": False, "error": (result.stderr or result.stdout).strip()[:200] or "No output", "kind": "other"}
    try:
        output = json.loads(lines[-1])
    except ValueError:
        return {"ok": False, "error": "Unexpected helper output", "kind": "other"}
    if not output.get("ok"):
        output["kind"] = infer_kind(output)
    return output


# ----------------------------------------------------------------- formatting


def title_words(title):
    text = (title.strip().split("\n") or [""])[0]
    colon = text.find(":")
    if 0 < colon < 12:
        text = text[colon + 1:]
    text = re.sub(r"^[\s\"'`*_.-]+|[\s\"'`*_.-]+$", "", text)
    trimmed = LEAD_IN.sub("", text, count=1)
    if trimmed.strip():
        text = trimmed
    words = []
    for chunk in re.split(r"[\s_/\\]+", text):
        word = re.sub(r"[^\w&.-]", "", chunk).strip(".-")
        if word:
            words.append(word)
    return words


def title_case(word):
    # Keep "iPhone", "macOS", "GitHub" and acronyms as the model wrote them.
    if any(c.isupper() for c in word[1:]):
        return word
    return word[:1].upper() + word[1:]


def styled(words, style):
    if style == "snake":
        return "_".join(w.lower() for w in words)
    if style == "title":
        return " ".join(title_case(w) for w in words)
    if style == "lower":
        return " ".join(w.lower() for w in words)
    return "-".join(w.lower() for w in words)


def destination_for(path, title, config, taken):
    style = config["NAME_STYLE"] if config["NAME_STYLE"] in ("kebab", "snake", "title", "lower") else "kebab"
    words = title_words(title)[: as_int(config, "MAX_WORDS", 1, 12)]
    described = styled(words, style) if words else "untitled"
    separator = " " if style in ("title", "lower") else "-"

    prefix = ""
    if config["DATE_PREFIX"] == "date":
        prefix = taken.strftime("%Y-%m-%d")
    elif config["DATE_PREFIX"] == "datetime":
        prefix = taken.strftime("%Y-%m-%d-%H%M")
    base = (prefix + separator + described) if prefix else described

    # APFS allows 255 bytes; leave room for a counter and the extension.
    while len(base.encode("utf-8")) > MAX_BASENAME_BYTES:
        cut = max(base.rfind("-"), base.rfind("_"), base.rfind(" "))
        base = base[:cut] if cut > 0 else base[:-1]

    extension = path.suffix.lower()
    candidate = path.with_name(base + extension)
    counter = 2
    while candidate != path and candidate.exists():
        candidate = path.with_name("%s%s%d%s" % (base, separator, counter, extension))
        counter += 1
    return candidate


# ------------------------------------------------------------------ discovery


def candidates(config, processed, failures, attempted):
    folder = Path(config["SCREENSHOTS_DIR"])
    max_age = as_int(config, "MAX_AGE_HOURS", 1, 24 * 365) * 3600
    only_screenshots = enabled(config, "ONLY_SCREENSHOTS")
    now = time.time()
    found = []
    try:
        entries = list(folder.iterdir())
    except OSError as error:
        log("cannot read %s: %s" % (folder, error))
        return []
    for path in entries:
        name = path.name
        if name.startswith(".") or path.suffix.lower() not in IMAGE_EXTENSIONS:
            continue
        try:
            info = path.stat()
        except OSError:
            continue
        inode = str(info.st_ino)
        if inode in attempted or inode in processed:
            continue
        if failures.get(inode, {}).get("exhausted"):
            continue
        if only_screenshots and not DEFAULT_NAME.search(name):
            continue
        if now - info.st_birthtime > max_age:
            continue
        # screencapture writes in one go, but give it a moment to settle.
        if info.st_size == 0 or now - info.st_mtime < 1.5:
            continue
        found.append((info.st_birthtime, path, inode))
    found.sort()
    return found


# ---------------------------------------------------------------------- main


def process(config, namer, dry_run=False):
    STATE_DIR.mkdir(parents=True, exist_ok=True)

    until = backoff_until()
    if not dry_run and time.time() < until:
        status = run_namer(namer, ["--probe"], 30)
        if not status.get("ok"):
            log("model still failing, paused for %d more min: %s"
                % (max(1, (until - time.time()) // 60), status.get("error")))
            return
        BACKOFF_FILE.unlink()
        log("model recovered, resuming")

    processed = set(read_json(PROCESSED_FILE, []))
    failures = read_json(FAILURES_FILE, {})
    attempted = set()
    renamed = []
    max_words = str(as_int(config, "MAX_WORDS", 1, 12))
    max_attempts = as_int(config, "MAX_ATTEMPTS", 1, 50)

    # Loop so screenshots landing while the model is busy are still picked up
    # in this run instead of waiting for the next launchd event.
    while True:
        batch = candidates(config, processed, failures, attempted)
        if not batch:
            break
        for taken, path, inode in batch:
            attempted.add(inode)
            if not path.exists():
                continue
            if dry_run:
                log("would rename: %s" % path.name)
                continue

            output = run_namer(namer, ["--image", str(path), "--max-words", max_words], 90)

            if output.get("ok") and output.get("title"):
                destination = destination_for(path, output["title"], config, datetime.fromtimestamp(taken))
                if destination != path:
                    try:
                        os.rename(str(path), str(destination))
                    except OSError as error:
                        log("rename failed for %s: %s" % (path.name, error))
                        continue
                    with HISTORY_FILE.open("a") as history:
                        history.write("%d\t%s\t%s\n" % (time.time(), path, destination))
                    renamed.append(destination.name)
                    log("renamed %s -> %s (%s ms)" % (path.name, destination.name, output.get("durationMs", "?")))
                processed.add(inode)
                failures.pop(inode, None)
                continue

            kind = output.get("kind", "other")
            message = output.get("error") or "unknown error"

            if kind in ("model", "unavailable"):
                # Every remaining file would fail the same way, and it is not
                # this file's fault, so pause the whole renamer instead.
                minutes = as_int(config, "BACKOFF_MINUTES", 1, 24 * 60)
                BACKOFF_FILE.write_text(str(time.time() + minutes * 60))
                log("model error (%s), pausing %d min: %s" % (kind, minutes, message))
                if enabled(config, "NOTIFY_FAILURES"):
                    notify(config, "Screenshot Renamer paused",
                           "Apple Intelligence is unavailable. Retrying in %d minutes." % minutes, sound=False)
                write_json(PROCESSED_FILE, sorted(processed)[-1000:])
                write_json(FAILURES_FILE, failures)
                announce(config, renamed)
                return

            entry = failures.get(inode, {"attempts": 0})
            entry.update(attempts=entry["attempts"] + 1, file=path.name, error=message, kind=kind, at=time.time())
            entry["exhausted"] = entry["attempts"] >= max_attempts
            failures[inode] = entry
            log("could not name %s (attempt %d/%d): %s" % (path.name, entry["attempts"], max_attempts, message))
            if entry["exhausted"]:
                processed.add(inode)
                if enabled(config, "NOTIFY_FAILURES"):
                    notify(config, "Could not rename screenshot", "%s: %s" % (path.name, message), sound=False)

    if not dry_run:
        write_json(PROCESSED_FILE, sorted(processed)[-1000:])
        write_json(FAILURES_FILE, failures)
        announce(config, renamed)


def announce(config, renamed):
    if not renamed:
        return
    if len(renamed) <= 3:
        for name in renamed:
            notify(config, "Screenshot Renamed", name)
    else:
        notify(config, "Renamed %d screenshots" % len(renamed), ", ".join(renamed[:3]) + ", ...")


def undo_last(config):
    try:
        lines = HISTORY_FILE.read_text().splitlines()
    except OSError:
        lines = []
    if not lines:
        print("Nothing to undo.")
        return 1
    _, original, current = lines[-1].split("\t")
    if not Path(current).exists():
        print("Cannot undo: %s no longer exists." % current)
        return 1
    if Path(original).exists():
        print("Cannot undo: %s is already taken." % original)
        return 1
    os.rename(current, original)
    HISTORY_FILE.write_text("".join(line + "\n" for line in lines[:-1]))
    print("Restored %s" % Path(original).name)
    # Do not let the watcher immediately rename it again.
    processed = set(read_json(PROCESSED_FILE, []))
    processed.add(str(Path(original).stat().st_ino))
    write_json(PROCESSED_FILE, sorted(processed)[-1000:])
    return 0


def check(config, namer):
    print("config file   %s%s" % (CONFIG_PATH, "" if CONFIG_PATH.exists() else "  (missing, using defaults)"))
    for key in DEFAULTS:
        print("  %-16s %s" % (key, config[key]))
    print("helper        %s" % (namer or "NOT FOUND"))
    if not namer:
        return 1
    status = run_namer(namer, ["--probe"], 30)
    print("model         %s" % ("OK" if status.get("ok") else "FAILING (%s): %s" % (status.get("kind"), status.get("error"))))
    until = backoff_until()
    if until > time.time():
        print("backoff       paused until %s" % datetime.fromtimestamp(until).strftime("%H:%M:%S"))
    exhausted = [v for v in read_json(FAILURES_FILE, {}).values() if v.get("exhausted")]
    print("given up on   %d file(s)" % len(exhausted))
    for entry in exhausted[-5:]:
        print("  %s: %s" % (entry.get("file"), entry.get("error")))
    return 0 if status.get("ok") else 1


def main(argv):
    config = load_config()
    namer = find_namer(config)

    if "--check" in argv:
        return check(config, namer)
    if "--undo-last" in argv:
        return undo_last(config)
    if "--test-notification" in argv:
        notify(config, "Screenshot Renamed", "example-renamed-screenshot.png")
        return 0

    STATE_DIR.mkdir(parents=True, exist_ok=True)
    trim_log()
    if not namer:
        log("screenshot-namer helper not found; run the install script")
        return 1
    if not acquire_lock():
        return 0
    try:
        if "--dry-run" not in argv:
            time.sleep(2)
        process(config, namer, dry_run="--dry-run" in argv)
    finally:
        try:
            LOCK_DIR.rmdir()
        except OSError:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
