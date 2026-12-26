// oxlint-disable effecttsgo/node-builtin-import -- Coder: esbuild script that runs outside any Effect runtime.
import { readBuildVersion } from "../../../scripts/build-info.ts";
import { build, type Plugin } from "esbuild";
import * as NodeFS from "node:fs/promises";
import { createRequire } from "node:module";
import * as NodePath from "node:path";
import { fileURLToPath } from "node:url";

const entryPoint = fileURLToPath(new URL("./bin.ts", import.meta.url));
const defaultOutputDirectory = fileURLToPath(new URL("../dist/workspace-helper", import.meta.url));
type HelperNativeTarget = "darwin-arm64" | "darwin-x64" | "linux-x64-gnu" | "win32-x64";

const nativePackagesByTarget: Record<HelperNativeTarget, readonly [fff: string, ffi: string]> = {
  "darwin-arm64": ["@ff-labs/fff-bin-darwin-arm64", "@yuuang/ffi-rs-darwin-arm64"],
  "darwin-x64": ["@ff-labs/fff-bin-darwin-x64", "@yuuang/ffi-rs-darwin-x64"],
  "linux-x64-gnu": ["@ff-labs/fff-bin-linux-x64-gnu", "@yuuang/ffi-rs-linux-x64-gnu"],
  "win32-x64": ["@ff-labs/fff-bin-win32-x64", "@yuuang/ffi-rs-win32-x64-msvc"],
};

const nodePtyPrebuildByTarget: Record<HelperNativeTarget, string> = {
  "darwin-arm64": "darwin-arm64",
  "darwin-x64": "darwin-x64",
  "linux-x64-gnu": "linux-x64",
  "win32-x64": "win32-x64",
};

function jsoncParserEsmEntry(): string {
  const requireFromServer = createRequire(
    fileURLToPath(new URL("../../server/package.json", import.meta.url)),
  );
  return NodePath.join(
    NodePath.dirname(requireFromServer.resolve("jsonc-parser/package.json")),
    "lib/esm/main.js",
  );
}

export function currentHelperNativeTarget(): HelperNativeTarget {
  if (process.platform === "darwin" && process.arch === "arm64") return "darwin-arm64";
  if (process.platform === "darwin" && process.arch === "x64") return "darwin-x64";
  if (process.platform === "linux" && process.arch === "x64") return "linux-x64-gnu";
  if (process.platform === "win32" && process.arch === "x64") return "win32-x64";
  throw new Error(`Unsupported helper build host: ${process.platform}/${process.arch}.`);
}

/**
 * As upstream's server build does: T3 always launches the user's Copilot CLI. The SDK's in-process
 * runtime is unused, and it imports koffi, which is not installed.
 */
const copilotInProcessRuntimeStub: Plugin = {
  name: "t3code:copilot-in-process-runtime",
  setup(builder) {
    builder.onLoad({ filter: /copilot-sdk[\\/]dist[\\/]ffiRuntimeHost\.js$/ }, () => ({
      contents: "export const FfiRuntimeHost = undefined;",
      loader: "js",
    }));
  },
};

/**
 * The engines BetterOffice's document exports load, as each package places them beside its code.
 * The bundle keeps those relative URLs, so the helper ships them beside `index.mjs`.
 */
const officeEngines = [
  ["@betteroffice/docx", "generated/edit/docx_edit_bg.wasm"],
  ["@betteroffice/xlsx", "generated/xlsx_wasm_bg.wasm"],
  ["@betteroffice/pptx", "generated/pptx_wasm_bg.wasm"],
] as const;

async function copyOfficeEngines(outputDirectory: string): Promise<void> {
  const bundle = await NodeFS.readFile(NodePath.join(outputDirectory, "index.mjs"), "utf8");
  await Promise.all(
    officeEngines.map(async ([packageName, engine]) => {
      if (!bundle.includes(`new URL("./${engine}", import.meta.url)`))
        throw new Error("BetterOffice changed how it locates its engines.");
      const destination = NodePath.join(outputDirectory, engine);
      await NodeFS.mkdir(NodePath.dirname(destination), { recursive: true });
      await NodeFS.copyFile(
        new URL(`../../server/node_modules/${packageName}/dist/${engine}`, import.meta.url),
        destination,
      );
    }),
  );
}

async function copyRuntimePackages(
  outputDirectory: string,
  nativeTarget: HelperNativeTarget,
): Promise<void> {
  const fffPackageJson = await NodeFS.realpath(
    fileURLToPath(
      new URL("../../server/node_modules/@ff-labs/fff-node/package.json", import.meta.url),
    ),
  );
  const requireFromFff = createRequire(fffPackageJson);
  const runtimePackages = [
    "@ff-labs/fff-node",
    "ffi-rs",
    ...nativePackagesByTarget[nativeTarget],
  ] as const;
  const packageJsonByName = new Map<string, string>([
    ["@ff-labs/fff-node", fffPackageJson],
    ...runtimePackages
      .slice(1)
      .map(
        (packageName) =>
          [packageName, requireFromFff.resolve(`${packageName}/package.json`)] as const,
      ),
  ]);

  await Promise.all(
    runtimePackages.map(async (packageName) => {
      const packageJson = packageJsonByName.get(packageName);
      if (!packageJson)
        throw new Error(`Could not resolve helper runtime package '${packageName}'.`);
      const destination = NodePath.join(outputDirectory, "node_modules", ...packageName.split("/"));
      await NodeFS.mkdir(NodePath.dirname(destination), { recursive: true });
      await NodeFS.cp(NodePath.dirname(packageJson), destination, { recursive: true });
    }),
  );

  const requireFromServer = createRequire(
    fileURLToPath(new URL("../../server/package.json", import.meta.url)),
  );
  const nodePtyPackageJson = await NodeFS.realpath(
    requireFromServer.resolve("node-pty/package.json"),
  );
  const nodePtySource = NodePath.dirname(nodePtyPackageJson);
  const nodePtyDestination = NodePath.join(outputDirectory, "node_modules", "node-pty");
  const prebuild = nodePtyPrebuildByTarget[nativeTarget];

  await NodeFS.mkdir(NodePath.join(nodePtyDestination, "prebuilds"), { recursive: true });
  await Promise.all([
    NodeFS.copyFile(nodePtyPackageJson, NodePath.join(nodePtyDestination, "package.json")),
    NodeFS.copyFile(
      NodePath.join(nodePtySource, "LICENSE"),
      NodePath.join(nodePtyDestination, "LICENSE"),
    ),
    NodeFS.cp(NodePath.join(nodePtySource, "lib"), NodePath.join(nodePtyDestination, "lib"), {
      recursive: true,
    }),
    NodeFS.cp(
      NodePath.join(nodePtySource, "prebuilds", prebuild),
      NodePath.join(nodePtyDestination, "prebuilds", prebuild),
      { recursive: true },
    ),
  ]);
}

export async function buildCoderHelper(
  outputDirectory = defaultOutputDirectory,
  nativeTarget: HelperNativeTarget = "linux-x64-gnu",
): Promise<void> {
  await NodeFS.rm(outputDirectory, { recursive: true, force: true });
  await NodeFS.mkdir(outputDirectory, { recursive: true });
  const version = readBuildVersion();
  await NodeFS.writeFile(
    NodePath.join(outputDirectory, "build-info.json"),
    JSON.stringify({ version }),
  );
  // Coder: mirror the server build. Neither the worker scripts nor Pi's extension have a source tree in the workspace.
  const sourceDir = fileURLToPath(new URL("../../server/src/", import.meta.url));
  const assets: Record<string, string> = {};
  for await (const file of NodeFS.glob("**/*.raw.{html,js,mjs,cjs}", { cwd: sourceDir })) {
    assets[file.replaceAll("\\", "/")] = await NodeFS.readFile(
      NodePath.join(sourceDir, file),
      "utf8",
    );
  }
  await build({
    define: {
      "process.env.T3_CODER_BUILD_VERSION": JSON.stringify(version),
      __T3CODE_SERVER_ASSETS__: JSON.stringify(assets),
      __T3CODE_PI_MCP_EXTENSION__: JSON.stringify(
        await NodeFS.readFile(
          new URL("../../../packages/provider-pi/src/server/mcpExtension.ts", import.meta.url),
          "utf8",
        ),
      ),
    },
    entryPoints: [entryPoint],
    outfile: NodePath.join(outputDirectory, "index.mjs"),
    bundle: true,
    external: ["@ff-labs/fff-node", "node-pty"],
    platform: "node",
    format: "esm",
    target: "node24",
    // jsonc-parser's UMD main requires its own files at runtime, which the bundle cannot follow
    // (upstream's server build aliases it the same way). esbuild resolves an alias from its working
    // directory, so point it at the server's copy.
    alias: { "jsonc-parser": jsoncParserEsmEntry() },
    plugins: [copilotInProcessRuntimeStub],
    banner: {
      js: [
        "#!/usr/bin/env node",
        'import { createRequire as __t3CreateRequire } from "node:module";',
        "const require = __t3CreateRequire(import.meta.url);",
      ].join("\n"),
    },
  });
  await copyOfficeEngines(outputDirectory);
  await copyRuntimePackages(outputDirectory, nativeTarget);
}

if (import.meta.main) {
  await buildCoderHelper();
}
