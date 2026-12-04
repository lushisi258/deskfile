// @effect-diagnostics nodeBuiltinImport:off -- Electron writes downloads directly beside their user-selected destination.
import { randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import { AssetCreateUrlResult, DesktopFileSaveSource } from "@t3tools/contracts";
import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

class FileSaveError extends Schema.TaggedError<FileSaveError>()("FileSaveError", {
  message: Schema.String,
}) {}

const targets = new WeakMap<Electron.WebContents, Map<string, string>>();
const isAssetPath = Schema.is(AssetCreateUrlResult.fields.relativeUrl);

function suggestedName(name: string): string {
  // Files from a remote workspace may have names that cannot be saved on Windows.
  const basename = path.win32
    .basename(name)
    .replace(/[<>:"|?*\u0000-\u001f]/gu, "_")
    .replace(/[ .]+$/u, "");
  if (!basename) return "download";
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(basename)
    ? "_" + basename
    : basename;
}

export const pickFileSaveTarget = makeIpcMethod({
  channel: IpcChannels.PICK_FILE_SAVE_TARGET_CHANNEL,
  payload: Schema.String,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.fileSave.pick")(function* (name) {
    // DesktopIpc accepts only invocations from this window's own main frame.
    const owner = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (Option.isNone(owner)) return null;
    const contents = owner.value.webContents;
    const selection = yield* Effect.tryPromise({
      try: () => Electron.dialog.showSaveDialog(owner.value, { defaultPath: suggestedName(name) }),
      catch: () => new FileSaveError({ message: "Could not open the save dialog." }),
    });
    if (selection.canceled || !selection.filePath || contents.isDestroyed()) return null;
    const token = randomUUID();
    const pending = targets.get(contents) ?? new Map<string, string>();
    pending.set(token, selection.filePath);
    targets.set(contents, pending);
    return token;
  }),
});

async function downloadStream(session: Electron.Session, source: DesktopFileSaveSource) {
  if ("data" in source) return [source.data];
  const url = URL.parse(source.url);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !isAssetPath(url.pathname)
  ) {
    throw new FileSaveError({ message: "Invalid file download URL." });
  }
  const response = await session.fetch(url.href, { credentials: "include", redirect: "error" });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new FileSaveError({ message: `File download failed (HTTP ${response.status}).` });
  }
  return response.body;
}

async function saveToDisk(
  destination: string,
  session: Electron.Session,
  source: DesktopFileSaveSource,
) {
  // Keep the existing destination in place until the complete response has been written and closed.
  const temporary = path.join(path.dirname(destination), `.t3-${randomUUID()}.part`);
  const file = await open(temporary, "wx", 0o600);
  try {
    const stream = await downloadStream(session, source);
    await pipeline(stream, file.createWriteStream());
    await rename(temporary, destination);
  } finally {
    await file.close();
    await rm(temporary, { force: true });
  }
}

export const saveFileToTarget = makeIpcMethod({
  channel: IpcChannels.SAVE_FILE_TO_TARGET_CHANNEL,
  payload: Schema.Struct({ target: Schema.String, source: DesktopFileSaveSource }),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.fileSave.write")(function* ({ target, source }) {
    const owner = yield* (yield* ElectronWindow.ElectronWindow).main;
    const contents = Option.getOrNull(owner)?.webContents;
    const pending = contents && targets.get(contents);
    const destination = pending?.get(target);
    if (!destination || !contents || !pending)
      return yield* new FileSaveError({ message: "Save target expired." });
    pending.delete(target);
    yield* Effect.tryPromise({
      try: () => saveToDisk(destination, contents.session, source),
      catch: (error) =>
        error instanceof FileSaveError
          ? error
          : new FileSaveError({
              message: "Could not finish the download. Check the connection and destination.",
            }),
    });
  }),
});

export const discardFileSaveTarget = makeIpcMethod({
  channel: IpcChannels.DISCARD_FILE_SAVE_TARGET_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.fileSave.discard")(function* (target) {
    const owner = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (Option.isSome(owner)) targets.get(owner.value.webContents)?.delete(target);
  }),
});
