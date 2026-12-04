// @effect-diagnostics nodeBuiltinImport:off -- Exercise the download writer against real OS files.
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const { showSaveDialog } = vi.hoisted(() => ({ showSaveDialog: vi.fn() }));
vi.mock("electron", () => ({ dialog: { showSaveDialog } }));

import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { discardFileSaveTarget, pickFileSaveTarget, saveFileToTarget } from "./fileSave.ts";

const assetUrl = "https://host.example/api/assets/token.sig/file.txt";

function windowClient() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const owner = {
    webContents: { session: { fetch }, isDestroyed: () => false },
  } as unknown as Electron.BrowserWindow;
  const layer = Layer.mock(ElectronWindow.ElectronWindow, { main: Effect.succeedSome(owner) });
  const run = <A, E>(effect: Effect.Effect<A, E, ElectronWindow.ElectronWindow>) =>
    Effect.runPromise(Effect.provide(effect, layer));
  return {
    fetch,
    pick: (name = "subdir/中文 文档.txt") => run(pickFileSaveTarget.handler(name)),
    save: (target: unknown, source = { url: assetUrl } as { url: string } | { data: Uint8Array }) =>
      run(saveFileToTarget.handler({ target, source })),
    discard: (target: unknown) => run(discardFileSaveTarget.handler(target)),
  };
}

describe("desktop file saves", () => {
  let directory: string;
  let destination: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "t3-save-"));
    destination = join(directory, "chosen.txt");
    showSaveDialog.mockReset().mockResolvedValue({ canceled: false, filePath: destination });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("opens Save As with the basename before making any request, and accepts cancellation", async () => {
    const client = windowClient();
    showSaveDialog.mockResolvedValue({ canceled: true });
    expect(await client.pick()).toBeNull();
    expect(showSaveDialog).toHaveBeenCalledWith(expect.anything(), {
      defaultPath: "中文 文档.txt",
    });
    expect(client.fetch).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual([]);
  });

  it("replaces the destination after the body ends, and consumes the token", async () => {
    const client = windowClient();
    await writeFile(destination, "original");
    const target = await client.pick();
    const started = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    const response = new Response(
      new ReadableStream({
        async pull(controller) {
          controller.enqueue(new Uint8Array([1, 2]));
          started.resolve();
          await finished.promise;
          controller.enqueue(new Uint8Array([3]));
          controller.close();
        },
      }),
    );
    client.fetch.mockResolvedValue(response);
    const saving = client.save(target);
    await started.promise;
    try {
      expect(await readFile(destination, "utf8")).toBe("original");
    } finally {
      finished.resolve();
      await saving;
    }
    expect(await readFile(destination)).toEqual(Buffer.from([1, 2, 3]));
    expect(await readdir(directory)).toEqual(["chosen.txt"]);
    await expect(client.save(target)).rejects.toThrow();
    expect(client.fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves an existing file when a download is interrupted", async () => {
    const client = windowClient();
    const target = await client.pick();
    await writeFile(destination, "original");
    let first = true;
    client.fetch.mockResolvedValue(
      new Response(
        new ReadableStream({
          pull(controller) {
            if (first) {
              first = false;
              controller.enqueue(new Uint8Array([1]));
            } else {
              controller.error(new Error("Connection closed"));
            }
          },
        }),
      ),
    );
    await expect(client.save(target)).rejects.toThrow();
    expect(await readFile(destination, "utf8")).toBe("original");
    expect(await readdir(directory)).toEqual(["chosen.txt"]);
  });

  it("accepts an empty local attachment and restricts a target to its originating window", async () => {
    const client = windowClient();
    const other = windowClient();
    const target = await client.pick();
    await expect(other.save(target)).rejects.toThrow();
    await client.save(target, { data: new Uint8Array() });
    expect(await readFile(destination)).toHaveLength(0);
    expect(client.fetch).not.toHaveBeenCalled();
  });

  it("discards unused targets and rejects non-asset URLs before sending a request", async () => {
    const client = windowClient();
    const first = await client.pick();
    await client.discard(first);
    await expect(client.save(first)).rejects.toThrow();
    for (const url of ["https://host.example/api/other", "file:///api/assets/token.sig/file.txt"]) {
      await expect(client.save(await client.pick(), { url })).rejects.toThrow();
    }
    expect(client.fetch).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual([]);
  });
});
