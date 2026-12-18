// oxlint-disable effecttsgo/node-builtin-import -- Coder: the CLI entry point reads its static files with Node fs.
// oxlint-disable effecttsgo/any-unknown-in-error-context -- Coder: the entry point runs the gateway whose route errors stay untyped (rendered by message).
import { readFile } from "node:fs/promises";
// oxlint-disable effecttsgo/node-builtin-import -- Coder: the gateway is a plain Node process on the laptop
import { spawn } from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Effect from "effect/Effect";
import { buildBrowserOpenInvocation } from "@t3tools/coder-cli/command";
import { resolveCoderConfigPath } from "@t3tools/coder-cli/configPath";
import { makeLocalCoderGateway } from "./server.ts";

const main = Effect.gen(function* () {
  const configPath = resolveCoderConfigPath({
    platform: process.platform,
    homeDirectory: NodeOS.homedir(),
    environment: process.env,
  });
  const gateway = yield* makeLocalCoderGateway({
    configPath,
    portPath: NodePath.join(NodePath.dirname(configPath), "gateway-port"),
    staticDir: fileURLToPath(new URL("../../web/dist", import.meta.url)),
    helperBundlePath: fileURLToPath(
      new URL("../../coder-helper/dist/workspace-helper", import.meta.url),
    ),
  });
  const version = yield* Effect.promise(() =>
    readFile(
      new URL("../../coder-helper/dist/workspace-helper/build-info.json", import.meta.url),
      "utf8",
    )
      .then((raw) => (JSON.parse(raw) as { version: string }).version)
      .catch(() => "development"),
  );
  yield* Effect.sync(() =>
    process.stdout.write(`T3 Coder ${version} listening on ${gateway.url}\n`),
  );

  if (process.argv.includes("--open-browser")) {
    yield* Effect.sync(() => {
      const browser = buildBrowserOpenInvocation(process.platform, gateway.url);
      const browserProcess = spawn(browser.executable, browser.args, {
        shell: false,
        stdio: "ignore",
        windowsHide: true,
        detached: true,
      });
      browserProcess.once("error", () => undefined);
      browserProcess.unref();
    });
  }

  return yield* Effect.never;
}).pipe(Effect.scoped);

NodeRuntime.runMain(main);
