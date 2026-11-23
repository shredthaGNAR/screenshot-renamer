import { Action, ActionPanel, Alert, Color, confirmAlert, Icon, Keyboard, List, showToast, Toast } from "@raycast/api";
import { showFailureToast, usePromise } from "@raycast/utils";
import type { DescribeError } from "./lib/namer";
import { rename as renameFile } from "node:fs/promises";
import path from "node:path";
import { useState } from "react";
import {
  clearModelBackoff,
  failures as loadFailures,
  markProcessed,
  forgetRename,
  history,
  processedInodes,
  retryFailure,
  type FailureRecord,
  type RenameRecord,
} from "./lib/history";
import { probeModel } from "./lib/namer";
import { preferences } from "./lib/preferences";
import { renameScreenshot } from "./lib/rename";
import { isScreenshot, listImages, type Candidate } from "./lib/screenshots";

const VISIBLE_LIMIT = 60;

type Row = Candidate & { screenshot: boolean; processed: boolean; failure?: FailureRecord };

async function loadRows(folder: string): Promise<Row[]> {
  const [candidates, processed, failed] = await Promise.all([listImages(folder), processedInodes(), loadFailures()]);
  const visible = candidates.slice(0, VISIBLE_LIMIT);
  return Promise.all(
    visible.map(async (candidate) => ({
      ...candidate,
      screenshot: await isScreenshot(candidate.path),
      processed: processed.has(candidate.inode),
      failure: failed[candidate.inode],
    })),
  );
}

function relative(date: Date): string {
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86_400)}d ago`;
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function Command() {
  const prefs = preferences();
  const [showingDetail, setShowingDetail] = useState(false);
  const [busy, setBusy] = useState<string | undefined>(undefined);

  const availability = usePromise(async () => {
    const status = await probeModel();
    return status.ok ? undefined : status;
  });

  const files = usePromise(loadRows, [prefs.folder]);
  const renames = usePromise(history);

  async function runRename(row: Row) {
    setBusy(row.path);
    // A manual rename is an explicit request, so clear any give-up state first.
    await Promise.all([retryFailure(row.inode), clearModelBackoff()]);
    const toast = await showToast({ style: Toast.Style.Animated, title: `Naming ${row.name}` });
    try {
      const outcome = await renameScreenshot(row.path, prefs);
      if (outcome.status === "renamed") {
        toast.style = Toast.Style.Success;
        toast.title = path.basename(outcome.record.to);
        toast.message = `${outcome.source} · ${outcome.durationMs} ms`;
      } else if (outcome.status === "unchanged") {
        toast.style = Toast.Style.Success;
        toast.title = "Name already matched";
      } else {
        throw outcome.error;
      }
      await Promise.all([files.revalidate(), renames.revalidate()]);
    } catch (error) {
      const failure = error as DescribeError;
      toast.style = Toast.Style.Failure;
      toast.title =
        failure.kind === "unavailable"
          ? "On-device model unavailable"
          : failure.kind === "model"
            ? "The model failed on this image"
            : "Could not rename";
      toast.message = failure.message;
      await availability.revalidate();
    } finally {
      setBusy(undefined);
    }
  }

  async function runRenameAll(rows: Row[]) {
    const targets = rows.filter((row) => row.screenshot && !row.processed);
    await clearModelBackoff();
    if (targets.length === 0) {
      await showToast({ style: Toast.Style.Success, title: "Nothing left to rename" });
      return;
    }
    const confirmed = await confirmAlert({
      title: `Rename ${targets.length} screenshot${targets.length === 1 ? "" : "s"}?`,
      message: "Each one is described by Apple's on-device model. You can undo from this list.",
      primaryAction: { title: "Rename", style: Alert.ActionStyle.Default },
    });
    if (!confirmed) return;

    const toast = await showToast({ style: Toast.Style.Animated, title: "Renaming screenshots" });
    let done = 0;
    let failed = 0;
    let stoppedBy: string | undefined;
    for (const [index, row] of targets.entries()) {
      toast.message = `${index + 1} of ${targets.length}: ${row.name}`;
      await retryFailure(row.inode);
      const outcome = await renameScreenshot(row.path, prefs);
      if (outcome.status === "renamed") done += 1;
      else if (outcome.status === "failed") {
        failed += 1;
        // The model being down will fail every remaining file identically.
        if (outcome.kind === "unavailable" || outcome.kind === "model") {
          stoppedBy = outcome.error.message;
          break;
        }
      }
    }
    toast.style = failed > 0 ? Toast.Style.Failure : Toast.Style.Success;
    toast.title = failed > 0 ? `Renamed ${done}, ${failed} failed` : `Renamed ${done}`;
    toast.message = stoppedBy;
    await Promise.all([files.revalidate(), renames.revalidate(), availability.revalidate()]);
  }

  async function undo(record: RenameRecord) {
    try {
      await renameFile(record.to, record.from);
      await forgetRename(record);
      await showToast({ style: Toast.Style.Success, title: `Restored ${path.basename(record.from)}` });
      await Promise.all([files.revalidate(), renames.revalidate()]);
    } catch (error) {
      await showFailureToast(error, { title: "Could not undo" });
    }
  }

  const rows = files.data ?? [];
  const stuck = rows.filter((row) => row.failure?.exhausted);

  return (
    <List
      isLoading={files.isLoading || availability.isLoading || busy !== undefined}
      isShowingDetail={showingDetail}
      searchBarPlaceholder="Search screenshots"
    >
      {availability.data ? (
        <List.Section title="Status">
          <List.Item
            icon={{ source: Icon.ExclamationMark, tintColor: Color.Red }}
            title={
              availability.data.kind === "unavailable"
                ? "Apple Intelligence is unavailable"
                : "The on-device model is failing"
            }
            subtitle={availability.data.message}
            accessories={[{ tag: { value: availability.data.kind, color: Color.Red } }]}
            actions={
              <ActionPanel>
                <Action
                  title="Check Again"
                  icon={Icon.ArrowClockwise}
                  onAction={async () => {
                    await clearModelBackoff();
                    await availability.revalidate();
                  }}
                />
                <Action.Open title="Open System Settings" target="x-apple.systempreferences:" />
                <Action.CopyToClipboard title="Copy Error" content={availability.data.message} />
              </ActionPanel>
            }
          />
        </List.Section>
      ) : null}

      <List.Section title={prefs.folder} subtitle={`${rows.length} image${rows.length === 1 ? "" : "s"}`}>
        {rows.map((row) => (
          <List.Item
            key={row.inode}
            icon={{ fileIcon: row.path }}
            title={row.name}
            subtitle={showingDetail ? undefined : relative(row.takenAt)}
            accessories={
              showingDetail
                ? undefined
                : [
                    row.processed
                      ? { icon: { source: Icon.CheckCircle, tintColor: Color.Green }, tooltip: "Already renamed" }
                      : row.screenshot
                        ? { icon: Icon.Camera, tooltip: "Screenshot" }
                        : { icon: Icon.Image, tooltip: "Not a screenshot" },
                  ]
            }
            detail={
              <List.Item.Detail
                markdown={`![${row.name}](${encodeURI(`file://${row.path}`)})`}
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.Label title="Name" text={row.name} />
                    <List.Item.Detail.Metadata.Label title="Taken" text={row.takenAt.toLocaleString()} />
                    <List.Item.Detail.Metadata.Label title="Size" text={humanSize(row.size)} />
                    <List.Item.Detail.Metadata.Label title="Kind" text={row.screenshot ? "Screenshot" : "Image"} />
                    <List.Item.Detail.Metadata.Label
                      title="Status"
                      text={row.processed ? "Renamed by this extension" : "Not renamed yet"}
                    />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={
              <ActionPanel>
                <ActionPanel.Section>
                  <Action title="Rename with On-Device Model" icon={Icon.Wand} onAction={() => runRename(row)} />
                  <Action
                    title="Rename All Unnamed Screenshots"
                    icon={Icon.Stars}
                    shortcut={{ modifiers: ["cmd", "shift"], key: "return" }}
                    onAction={() => runRenameAll(rows)}
                  />
                </ActionPanel.Section>
                <ActionPanel.Section>
                  <Action
                    title={showingDetail ? "Hide Preview" : "Show Preview"}
                    icon={Icon.Eye}
                    shortcut={{ modifiers: ["cmd"], key: "d" }}
                    onAction={() => setShowingDetail((value) => !value)}
                  />
                  <Action.ShowInFinder path={row.path} />
                  <Action.Open title="Open in Preview" target={row.path} application="Preview" />
                  <Action.CopyToClipboard
                    title="Copy Name"
                    content={row.name}
                    shortcut={Keyboard.Shortcut.Common.Copy}
                  />
                  <Action
                    title="Reload"
                    icon={Icon.ArrowClockwise}
                    shortcut={Keyboard.Shortcut.Common.Refresh}
                    onAction={() => files.revalidate()}
                  />
                </ActionPanel.Section>
              </ActionPanel>
            }
          />
        ))}
      </List.Section>

      <List.Section title="Needs Attention" subtitle={stuck.length > 0 ? `${stuck.length}` : undefined}>
        {stuck.map((row) => (
          <List.Item
            key={`stuck-${row.inode}`}
            icon={{ source: Icon.Warning, tintColor: Color.Orange }}
            title={row.name}
            subtitle={row.failure?.message}
            accessories={[{ text: `${row.failure?.attempts ?? 0} attempts` }]}
            actions={
              <ActionPanel>
                <Action title="Try Again" icon={Icon.ArrowClockwise} onAction={() => runRename(row)} />
                <Action.ShowInFinder path={row.path} />
                <Action.CopyToClipboard title="Copy Error" content={row.failure?.message ?? ""} />
                <Action
                  title="Stop Tracking This File"
                  icon={Icon.Check}
                  onAction={async () => {
                    await markProcessed([row.inode]);
                    await files.revalidate();
                  }}
                />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>

      <List.Section title="Recent Renames">
        {(renames.data ?? []).map((record) => (
          <List.Item
            key={`${record.at}-${record.to}`}
            icon={Icon.Clock}
            title={path.basename(record.to)}
            subtitle={`was ${path.basename(record.from)}`}
            accessories={[{ text: relative(new Date(record.at)) }]}
            actions={
              <ActionPanel>
                <Action title="Undo This Rename" icon={Icon.Undo} onAction={() => undo(record)} />
                <Action.ShowInFinder path={record.to} />
                <Action.CopyToClipboard title="Copy Name" content={path.basename(record.to)} />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>

      <List.EmptyView
        icon={Icon.Camera}
        title="No images found"
        description={`Nothing to rename in ${prefs.folder}.`}
      />
    </List>
  );
}
