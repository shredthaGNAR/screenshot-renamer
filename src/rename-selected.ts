import { showHUD, showToast, Toast } from "@raycast/api";
import path from "node:path";
import { preferences } from "./lib/preferences";
import { renameScreenshot } from "./lib/rename";
import { finderSelection, isImage } from "./lib/screenshots";

export default async function Command() {
  const prefs = preferences();

  let selection: string[];
  try {
    selection = (await finderSelection()).filter(isImage);
  } catch (error) {
    await showHUD(`Could not read the Finder selection: ${(error as Error).message}`);
    return;
  }

  if (selection.length === 0) {
    await showHUD("Select one or more images in Finder first");
    return;
  }

  const toast = await showToast({
    style: Toast.Style.Animated,
    title: `Naming ${selection.length} image${selection.length === 1 ? "" : "s"}`,
  });

  let renamed = 0;
  const failures: string[] = [];

  for (const [index, filePath] of selection.entries()) {
    toast.message = `${index + 1} of ${selection.length}: ${path.basename(filePath)}`;
    const outcome = await renameScreenshot(filePath, prefs);

    if (outcome.status === "renamed") {
      renamed += 1;
    } else if (outcome.status === "failed") {
      // The model being down affects every remaining file, so stop rather than
      // grind through the selection collecting the same error each time.
      if (outcome.kind === "unavailable" || outcome.kind === "model") {
        toast.style = Toast.Style.Failure;
        toast.title = renamed > 0 ? `Renamed ${renamed}, then the model failed` : "On-device model unavailable";
        toast.message = outcome.error.message;
        return;
      }
      failures.push(path.basename(filePath));
    }
  }

  if (failures.length === 0) {
    toast.style = Toast.Style.Success;
    toast.title = `Renamed ${renamed} of ${selection.length}`;
    toast.message = undefined;
  } else {
    toast.style = Toast.Style.Failure;
    toast.title = `Renamed ${renamed}, ${failures.length} failed`;
    toast.message = failures.slice(0, 3).join(", ");
  }
}
