import { expect, it, vi } from "vite-plus/test";

import { saveAssetFile } from "./saveAssetFile";

function windowsDesktop() {
  const desktop = {
    pickFileSaveTarget: vi.fn<() => Promise<string | null>>().mockResolvedValue("target"),
    saveFileToTarget: vi.fn(async () => {}),
    discardFileSaveTarget: vi.fn(async () => {}),
  };
  vi.stubGlobal("window", { desktopBridge: desktop });
  vi.stubGlobal("navigator", { platform: "Win32" });
  return { ...desktop, [Symbol.dispose]: () => vi.unstubAllGlobals() };
}

it("does not request an asset when the Windows save dialog is cancelled", async () => {
  using desktop = windowsDesktop();
  desktop.pickFileSaveTarget.mockResolvedValue(null);
  const resolveSource = vi.fn(async () => "https://example.com/api/assets/t/file");
  await saveAssetFile("C:\\工作区\\测试 文件.html", resolveSource);
  expect(desktop.pickFileSaveTarget).toHaveBeenCalledWith("测试 文件.html");
  expect(resolveSource).not.toHaveBeenCalled();
  expect(desktop.saveFileToTarget).not.toHaveBeenCalled();
});

it("writes a local draft attachment without a network request", async () => {
  using desktop = windowsDesktop();
  using fetch = vi.spyOn(globalThis, "fetch");
  const bytes = new Uint8Array([0, 128, 255]);
  await saveAssetFile("draft.bin", () => new Blob([bytes]));
  expect(desktop.saveFileToTarget).toHaveBeenCalledWith("target", { data: bytes });
  expect(fetch).not.toHaveBeenCalled();
});

it("releases the chosen destination if the signed URL is unavailable", async () => {
  using desktop = windowsDesktop();
  await expect(saveAssetFile("file.txt", async () => null)).rejects.toThrow("Reconnect");
  expect(desktop.discardFileSaveTarget).toHaveBeenCalledWith("target");
  expect(desktop.saveFileToTarget).not.toHaveBeenCalled();
});
