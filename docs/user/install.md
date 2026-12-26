# Install and first connection

T3 Coder runs a local browser interface for agents and projects that live in Linux Coder
workspaces.

## Requirements

The local computer needs:

- Windows 11 for production use, or macOS for development and testing
- Node.js 24.10 or newer
- pnpm 11.10
- Coder CLI 2.25.3

The Coder workspace needs:

- Linux x86-64
- Git, Nix, `tar`, `sha256sum`, `head`, and the standard Linux `script` utility
- Codex, Claude Code, GitHub Copilot, Pi, or Kilo Code on `PATH`

The workspace template is expected to provide the agent CLI. T3 Coder does not install or
authenticate Codex, Claude Code, GitHub Copilot, Pi, or Kilo Code.

## Start the local app

```bash
pnpm install --frozen-lockfile --ignore-scripts
npm start
```

T3 Coder prints an ephemeral `127.0.0.1` URL and opens it in your default browser.

## Connect to Coder

1. Open **Settings → Environments**.
2. Add the Coder domain. Use an explicit Coder executable path only when `coder` is not on the
   local `PATH`.
3. Select **Sign in**.
4. Complete Coder's login flow in the terminal running T3 Coder.

Coder owns this authentication. T3 Coder never asks for the token in its browser interface.

## Add a project

1. Select **Add project** in the sidebar.
2. Choose the Coder domain and workspace.
3. Browse to the Linux folder containing the project.
4. Confirm the project.

The first connection checks that the workspace meets the product requirements and prepares the
matching workspace helper. It may take longer while the pinned Node.js runtime is prepared through
the workspace's Nix configuration. This does not replace the workspace's normal Node.js version.

T3 Coder does not implicitly start a stopped workspace. Start it from the workspace controls, then
connect again.

## Confirm an agent is ready

The model picker shows models only from ready providers. If the provider you want is installed but
not authenticated, open a workspace terminal and run:

```bash
codex login
```

or:

```bash
claude auth login
```

For GitHub Copilot, run `copilot login` once; see [GitHub Copilot](./providers-copilot.md).
For Pi, run `pi` once and finish its API-key setup; see [Pi](./providers-pi.md).
For Kilo Code, run `kilo` once and finish its sign-in; see [Kilo Code](./providers-kilo.md).

Reconnect to the workspace after authentication so T3 Coder can read the updated provider status.
A workspace can use any combination of Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code.

T3 Coder warns when a workspace provider version has known compatibility problems with this
release. **Settings → Providers** shows the recommended version or range; update the CLI in the
workspace the same way you installed it. An unlisted version is unverified.

### Provider check timeouts

If a provider works in its CLI but T3 Coder reports a timeout while checking it, allow more time in
the workspace environment the helper starts in, such as the workspace template's agent environment,
then reconnect the workspace. For example, `T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` and
`T3CODE_CLAUDE_PROBE_TIMEOUT_MS=60000` give Codex and Claude readiness checks 60 seconds.

Each variable extends that provider's readiness-probe deadlines; a phase whose default is already
longer keeps its default. Providers with several phases can take longer than one deadline in total.
Values must be whole milliseconds no greater than 2147483647; unset or invalid values keep the
defaults.

| Provider       | Environment variable                   |
| -------------- | -------------------------------------- |
| Codex          | `T3CODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude         | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| GitHub Copilot | `T3CODE_COPILOT_PROBE_TIMEOUT_MS`      |
| Pi             | `T3CODE_PI_PROBE_TIMEOUT_MS`           |
| Kilo Code      | `T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

Longer deadlines also take longer to report a stalled check. These overrides cover readiness and
discovery; turn execution and shutdown limits keep their existing behavior.

## Next steps

- [Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code](./providers.md)
- [Pi](./providers-pi.md)
- [GitHub Copilot](./providers-copilot.md)
- [Kilo Code](./providers-kilo.md)
- [Access modes](./permission-modes.md)
- [Coder workspaces](./workspaces.md)
