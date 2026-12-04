import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { useFileDownload } from "./useFileDownload";

const state = vi.hoisted(() => ({
  canRead: true,
  createUrl: vi.fn(async () => ({
    _tag: "Success",
    value: { relativeUrl: "/api/assets/t/a.zip" },
  })),
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return { ...gt, useGT: () => sourceGT };
});
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => state.canRead,
  readPreparedConnection: () => ({ httpBaseUrl: "https://host.example/" }) as never,
}));
vi.mock("~/state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => state.createUrl }));

const environmentId = EnvironmentId.make("env");

it("saves the host file through an attachment asset URL, and only with file access", async () => {
  const downloaded = Promise.withResolvers<void>();
  const pick = Promise.withResolvers<string | null>();
  const bridge = {
    pickFileSaveTarget: vi.fn(() => pick.promise),
    saveFileToTarget: vi.fn(async () => downloaded.resolve()),
  };
  vi.stubGlobal("window", { desktopBridge: bridge });
  vi.stubGlobal("navigator", { platform: "Win32" });
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const resolvePath = vi.fn(async () => "/repo/dist/a.zip");

  useFileDownload(environmentId)!("/repo", "a.zip", resolvePath);
  expect(bridge.pickFileSaveTarget).toHaveBeenCalledWith("a.zip");
  expect(resolvePath).not.toHaveBeenCalled();
  expect(state.createUrl).not.toHaveBeenCalled();
  pick.resolve("destination");
  await downloaded.promise;
  expect(bridge.saveFileToTarget).toHaveBeenCalledWith("destination", {
    url: "https://host.example/api/assets/t/a.zip",
  });
  expect(state.createUrl).toHaveBeenCalledWith({
    environmentId,
    input: {
      resource: {
        _tag: "draft-workspace-file",
        cwd: "/repo",
        path: "/repo/dist/a.zip",
        disposition: "attachment",
      },
    },
  });
  state.canRead = false;
  expect(useFileDownload(environmentId)).toBeNull();
});
