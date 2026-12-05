// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";

import { describe, expect, it } from "@effect/vitest";

import { AGENT_OOM_SCORE_ADJ, agentScopeCommand } from "./AgentScope.ts";
import * as HostProcess from "./HostProcess.ts";

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("agentScopeCommand", () => {
  it("raises the OOM score and execs the command with its arguments in the same process", () => {
    const launch = agentScopeCommand({
      command: "/bin/sh",
      args: [
        "-c",
        'printf "%s\\n" "$$" "$(cat /proc/self/oom_score_adj)" "$@"',
        "agent",
        "a b",
        "$HOME",
      ],
    });
    const child = NodeChildProcess.spawnSync(launch.command, [...launch.args], {
      encoding: "utf8",
    });
    const [pid, score, ...args] = child.stdout.trimEnd().split("\n");
    expect(Number(pid)).toBe(child.pid);
    expect(Number(score)).toBe(AGENT_OOM_SCORE_ADJ);
    expect(args).toEqual(["a b", "$HOME"]);

    // Coder: no launcher script check; `agentScopeLauncherScript` is not carried.
  });
});

describe("agentScopeLauncherScript", () => {
  it("runs under the shell the command resolved, not a hardcoded /bin/sh", () => {
    const shell = "/data/data/com.termux/files/usr/bin/sh";
    const command = "/data/data/com.termux/files/usr/bin/chromium";
    const scope = {
      systemdRun: "/usr/bin/systemd-run",
      slice: "app.slice",
      unit: "preview.scope",
      runtimeDir: "/run/user/1000",
      options: [],
    };
    for (const launch of [
      agentScopeCommand({ command, args: [], shell }),
      agentScopeCommand({ command, args: [], shell, scope }),
    ]) {
      expect(agentScopeLauncherScript(launch).split("\n")[0]).toBe(`#!${shell}`);
    }
  });
});
