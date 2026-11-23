# Screenshot Renamer Changelog

## [Initial Version] - 2026-09-01

- Background watcher that renames new screenshots using Apple's on-device model.
- On-demand list view with previews, batch renaming, and undo.
- Renames the current Finder selection.
- Name style, word count, date prefix, and scope preferences.

## [Reliability fixes] - 2026-09-20

- Fixed the watcher stalling silently when the on-device model reported itself
  available but failed every generation with `ModelManagerError 1008`.
- The availability probe now performs a real generation instead of trusting
  `SystemLanguageModel.availability`.
- Failures are classified as `unavailable`, `model`, `image` or `other`, with a
  10-minute global backoff for model-level problems and a 4-attempt cap per file.
- A model outage no longer counts against an individual file's attempt budget.
- Added a Status row and a Needs Attention section to the list view, so a stall
  is visible with the underlying error and a Try Again action.
- The watcher now shows one HUD per tick, after writing its status, instead of
  one per renamed file mid-loop.

## [launchd watcher] - 2026-11-12

- Added a launchd `WatchPaths` renamer (`launchd/`) that uses the same Swift
  helper as the extension, replacing a Shortcut-based script that added a date
  prefix. Same naming options, no date by default.
- Notification with the new name after each rename; optional sound.
- Same failure handling as the extension: model outages pause the whole
  renamer and auto-resume, bad files are given up on after N attempts.
- `--check`, `--dry-run`, `--undo-last` and `--test-notification` commands.
