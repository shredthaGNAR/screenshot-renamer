# Screenshot Renamer

Renames macOS screenshots to a short description of what they show, using
Apple's on-device model. Nothing leaves the Mac.

```
Screenshot 2026-09-01 at 10.55.41 AM.png  →  tivimate-dashboard-with-account-options.png
Screenshot 2026-08-31 at 10.20.06 PM.png  →  design-review-notes-with-error.png
```

Each new screenshot is renamed within a couple of seconds of being saved, and a
notification shows the new name. Names are at most 8 words, with no date unless
you ask for one.

## How it works

Apple's on-device model is only reachable from Swift, so the core is a small
Swift command-line helper, `screenshot-namer`. Two front ends drive it:

```
             ┌──────────────────────────────┐
 new file →  │ launchd agent (WatchPaths)   │──┐
             └──────────────────────────────┘  │     ┌───────────────────┐
                                               ├──→  │ screenshot-namer  │ → title
             ┌──────────────────────────────┐  │     │ (Swift helper)    │
 on demand → │ Raycast extension            │──┘     └───────────────────┘
             └──────────────────────────────┘
```

For each screenshot the helper:

1. Decodes the image and downscales it to 1400px on the long edge.
2. Runs Vision text recognition and image classification on it.
3. Asks `FoundationModels` for a title of at most 8 words. Where the installed
   framework supports image input, the screenshot itself is attached as well;
   otherwise the model works from the recognised text and labels.
4. Cleans the title up, for example turning "A screenshot of the Finder window"
   into "Finder window".

The front end then applies your name style, avoids collisions (`-2`, `-3`, …) and
renames the file. A typical screenshot takes 0.7–2 seconds.

## Requirements

- An Apple silicon Mac with **Apple Intelligence turned on**
  (System Settings → Apple Intelligence & Siri).
- macOS 26 or later to run it.
- Xcode with the **macOS 27 SDK** to build the helper (the image-input path uses
  APIs that are only in that SDK; at runtime it falls back cleanly on older
  systems).
- Node.js 22+ and [Raycast](https://raycast.com) for the Raycast extension.

## Installation

```bash
git clone https://github.com/shredthaGNAR/screenshot-renamer.git
cd screenshot-renamer
npm install
```

There are two ways to trigger renaming. The launchd watcher is the recommended
automatic one; the Raycast extension adds on-demand commands. Use one of them
for automatic renaming, not both, or they will race for the same files.

### Option A: launchd watcher (recommended)

```bash
npm run install:agent
```

This builds the helper and installs:

| Path | What it is |
| --- | --- |
| `~/Library/LaunchAgents/nz.glen.screenshot-renamer.plist` | agent watching your screenshot folder |
| `~/Library/Scripts/rename-new-screenshots.sh` | small script the agent runs |
| `~/Library/Scripts/screenshot-renamer/rename.py` | the renamer |
| `~/Library/Scripts/screenshot-renamer/screenshot-namer` | the Swift helper |
| `~/.config/screenshot-renamer/config` | your settings |

It reacts as soon as a file lands, and it works whether or not Raycast is
running. The installer ends with a status check; the model should show as `OK`.

### Option B: Raycast extension

```bash
npm run build:swift
npm run dev
```

`npm run dev` loads the extension into Raycast. Run **Watch Screenshots** from
Raycast once: Raycast only starts background commands after they have been run
by hand. If you use the launchd watcher, turn off **Background Watcher** in the
extension's preferences instead.

## Configuration

### launchd watcher

Edit `~/.config/screenshot-renamer/config`. It is read on every run, so changes
apply to the next screenshot without restarting anything.

| Setting | Default | Meaning |
| --- | --- | --- |
| `SCREENSHOTS_DIR` | system setting | Folder to watch. If you change it, also change `WatchPaths` in the plist. |
| `MAX_WORDS` | `8` | Maximum words in a name (1–12). |
| `NAME_STYLE` | `kebab` | `kebab`, `snake`, `title` or `lower` (see below). |
| `DATE_PREFIX` | `none` | `none`, `date` (`2026-11-12-…`) or `datetime` (`2026-11-12-2153-…`). |
| `ONLY_SCREENSHOTS` | `1` | `1` renames only default-named screenshots; `0` renames any new image. |
| `NOTIFY` | `1` | Notification with the new name after each rename. |
| `NOTIFY_SOUND` | empty | Optional sound such as `Glass`, `Ping` or `Pop`. |
| `NOTIFY_FAILURES` | `1` | Also notify when the model is unavailable or a file can't be named. |
| `MAX_AGE_HOURS` | `24` | Ignore screenshots older than this, so an old backlog is left alone. |
| `MAX_ATTEMPTS` | `4` | Give up on a single file after this many failures. |
| `BACKOFF_MINUTES` | `10` | How long to pause when Apple Intelligence fails. |
| `NAMER` | auto | Path to the helper, if it isn't in one of the usual places. |

Name styles:

```
kebab   tivimate-dashboard-with-account-options.png
snake   tivimate_dashboard_with_account_options.png
title   TiviMate Dashboard With Account Options.png
lower   tivimate dashboard with account options.png
```

### Raycast extension

The same naming options (folder, words in name, name style, date prefix, scope,
notifications) are in the extension's preferences in Raycast.

## Usage

### launchd watcher

Take a screenshot as usual. A notification titled **Screenshot Renamed** shows
the new name.

```bash
python3 ~/Library/Scripts/screenshot-renamer/rename.py --check              # settings, helper and model status
python3 ~/Library/Scripts/screenshot-renamer/rename.py --dry-run            # list what would be renamed
python3 ~/Library/Scripts/screenshot-renamer/rename.py --undo-last          # restore the most recent rename
python3 ~/Library/Scripts/screenshot-renamer/rename.py --test-notification  # check notifications work
```

### Raycast commands

| Command | What it does |
| --- | --- |
| **Rename Screenshots** | Lists recent screenshots with previews. Rename one, rename all unnamed (`⌘⇧↵`), undo renames, and see model status and files that need attention. |
| **Rename Selected Screenshots** | Renames the images selected in Finder. |
| **Watch Screenshots** | Optional background watcher that checks every 30 seconds. |

## When Apple Intelligence misbehaves

The on-device model sometimes reports itself available while every request
fails with `ModelManagerError 1008`. Both front ends handle failures the same way:

| Failure | Meaning | What happens |
| --- | --- | --- |
| `unavailable` | Apple Intelligence is off, or the Mac isn't eligible | Stops and tells you why. |
| `model` | The model service is failing right now | Pauses, notifies once, retries with a cheap check, then resumes on its own. |
| `image` / `other` | This one file can't be described | Retried, then skipped after `MAX_ATTEMPTS`, with a notification. |

A model outage is never counted against an individual file, so a long outage
doesn't cause your screenshots to be given up on.

## Troubleshooting

**Nothing gets renamed.** Run `rename.py --check`. If the model shows as
failing, check that Apple Intelligence is on; a restart usually clears error
1008. The log is `~/Library/Logs/rename-screenshot.log`.

**No notifications.** macOS credits notifications from scripts to
**Script Editor**. Allow it in System Settings → Notifications, then run
`rename.py --test-notification`.

**Is the agent running?**

```bash
launchctl print gui/$(id -u)/nz.glen.screenshot-renamer
```

**Turn the agent off** (and back on with `launchctl enable` plus
`launchctl bootstrap`):

```bash
launchctl bootout gui/$(id -u)/nz.glen.screenshot-renamer
launchctl disable gui/$(id -u)/nz.glen.screenshot-renamer
```

**Permission prompts.** If your screenshot folder is `~/Desktop`, `~/Documents`
or `~/Downloads`, macOS asks for access the first time.

## Privacy

Everything runs on your Mac: Vision and the language model are both on-device,
and no image or text is sent anywhere.

File names are made from what's on screen, though. A screenshot of a password,
an API key or a private message can put that text into a file name, which is
easier to see and more likely to be synced than the image's contents. Keep
`ONLY_SCREENSHOTS=1`, and pause the watcher if you often screenshot sensitive
things.

## Project layout

```
swift/       Swift helper: Vision OCR + labels, FoundationModels, title cleanup
launchd/     launchd watcher: renamer, installer, plist template, config example
src/         Raycast extension (TypeScript + React)
assets/      extension icon; the built helper is copied here (not committed)
```

## Development

```bash
npm run build:swift   # build the helper into assets/
npm run build         # helper + Raycast extension
npm run lint          # ESLint + Prettier
```

`ray lint` reports `Invalid author` until `author` in `package.json` is set to a
real Raycast username. That only matters for publishing to the Raycast Store.

## License

MIT. See [LICENSE](LICENSE).
