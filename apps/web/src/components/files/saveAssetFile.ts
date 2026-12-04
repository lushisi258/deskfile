import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { isWindowsPlatform } from "~/lib/utils";

import { downloadBlob, fetchMediaBlob } from "../media/mediaContent";

/** Request a fresh signed URL only after the Windows user chooses a destination. */
export async function saveAssetFile(
  path: string,
  resolveSource: () => Blob | Promise<Blob | string | null>,
  browserDownload: "blob" | "link" = "blob",
): Promise<void> {
  const name = path.split(/[\\/]/).at(-1) || path;
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const desktop =
    bridge?.pickFileSaveTarget && isWindowsPlatform(navigator.platform) ? bridge : null;
  const getSource = async () => {
    const source = await resolveSource();
    if (source === null) throw new Error(m(msg("Reconnect to the environment and try again.")));
    return source;
  };
  if (desktop) {
    const target = await desktop.pickFileSaveTarget(name);
    if (target === null) return;
    try {
      const source = await getSource();
      await desktop.saveFileToTarget(
        target,
        typeof source === "string"
          ? { url: source }
          : { data: new Uint8Array(await source.arrayBuffer()) },
      );
    } catch (error) {
      await desktop.discardFileSaveTarget(target);
      throw error;
    }
    return;
  }

  const source = await getSource();
  if (typeof source === "string" && browserDownload === "link") {
    const anchor = document.createElement("a");
    anchor.href = source;
    anchor.download = name;
    anchor.click();
    return;
  }
  downloadBlob(typeof source === "string" ? await fetchMediaBlob(source) : source, name);
}
