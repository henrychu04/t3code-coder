import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, part, plural, useGT, useMessages } from "gt-react";

import { resolveAssetUrl } from "~/assets/assetUrls";

import { assetEnvironment } from "~/state/assets";
import { readPreparedConnection, useEnvironmentScope } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import { downloadMedia } from "../media/mediaContent";
import { toastManager } from "../ui/toast";

export function useFileDownload(environmentId: EnvironmentId | null) {
  const m = useMessages();
  const gt = useGT();
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  if (!canReadFiles || environmentId === null) return null;
  // Coder: upstream's useFileUrl, whose other user is the desktop app's Copy file.
  const fileUrl = async (cwd: string, path: string) => {
    const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
    if (!httpBaseUrl) throw new Error(gt`Reconnect to the environment and try again.`);
    const result = await createUrl({
      environmentId,
      input: { resource: { _tag: "draft-workspace-file", cwd, path, disposition: "attachment" } },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    const url = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
    if (!url) throw new Error(gt`The file could not be loaded. Try again.`);
    return url;
  };
  return (cwd: string, filePath: string | Promise<string> | readonly string[]) => {
    const files = [filePath].flat();
    const count = files.length;
    const failed: string[] = [];
    // Coder: every workspace is remote, so progress shows at once.
    const progressToast = toastManager.add({
      type: "loading",
      title:
        count > 1
          ? gt`${plural({ count }, { one: part`Downloading ${{ count }} file…`, other: part`Downloading ${{ count }} files…` })}`
          : m(msg("Downloading file…")),
    });
    return (async () => {
      let error: unknown;
      for (const [index, file] of files.entries()) {
        // Browsers drop downloads that start back to back.
        if (index > 0) await new Promise((resolve) => setTimeout(resolve, 100));
        const path = await file;
        const name = path.split(/[\\/]/).at(-1) || path;
        try {
          await downloadMedia(await fileUrl(cwd, path), name);
        } catch (cause) {
          if (failed.length === 0) error = cause;
          failed.push(name);
        }
      }
      if (failed.length > 0) throw error;
      toastManager.close(progressToast);
    })().catch((cause: unknown) =>
      toastManager.add({
        id: progressToast,
        type: "error",
        title:
          count > 1
            ? gt`Could not download ${{ name: failed.slice(0, 3).join(", ") + (failed.length > 3 ? "…" : "") }}`
            : gt`Could not download file`,
        description: thrownErrorMessage(cause, m) ?? gt`Please try again.`,
      }),
    );
  };
}
