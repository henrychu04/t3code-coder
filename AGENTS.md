# T3 Coder

T3 Coder is a Coder-only browser fork of T3 Code: upstream's projects, threads, review, terminals,
and files for Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code running inside Linux Coder
workspaces. The local machine is a corporate Windows 11 laptop with endpoint security, so every
boundary below is about what runs on, listens on, or leaves that machine. Product scope otherwise
follows upstream.

Use the global `karpathy-guidelines` skill. Read `docs/internals/coder-only.md` before changing the
runtime boundary or syncing upstream.

## What runs on the laptop

- A Node gateway (`apps/coder-gateway`) listening on one `127.0.0.1` port.
- The installed Coder CLI, which the gateway spawns as foreground child processes.
- A browser the user points at the gateway's loopback URL.
- On disk: the checkout and its build output (the web client and a Linux helper bundle that is
  never run locally), `config.json` and `gateway-port` in the T3 Coder config directory, and
  Coder's own per-deployment `--global-config` directories beside them.
- Nothing else, apart from the browser's own storage and cache and files the user saves through its
  downloads. Attachments stream from gateway memory; the gateway stages nothing on disk.
- Hosts: Windows 11 in production, macOS for development; use Node platform APIs for local paths.

## Boundaries

1. The gateway binds IPv4 loopback only, checks the exact Host and Origin, sends no CORS headers,
   has no application token, and reuses its saved port when free.
2. The installed Coder CLI is the only process that leaves the laptop. Spawn it with argument
   arrays, `shell: false`, and `--no-version-warning` on every invocation; no OpenSSH or other client.
3. No relay, Tailscale, Cloudflare, OAuth, Electron, mobile, hosted web, auto-update, T3-owned
   telemetry or trace export, WSL, generic user-facing SSH, reverse forwarding, or arbitrary tunnels.
   The web client contacts no service of its own; linked content (Markdown images and videos, link
   favicons, GitLab avatars) loads from its own host as on upstream. The gateway may route a T3
   tool call, and carry a thread handoff's bundle, between two workspace helpers it holds; that
   is local stdio-to-stdio routing, not a relay.
4. Port forwards are foreground `coder port-forward` processes bound to `127.0.0.1`, built from
   structured fields only; stop only the exact child process captured at spawn.
5. Coder owns authentication: never ask for, read, copy, log, or persist Coder tokens. GitLab and
   provider credentials stay in the workspace. Upstream's agent secret request card stays as is.
6. The workspace helper runs in the foreground over `coder ssh` and speaks newline-delimited RPC
   over stdio. T3 tools reach agents over the workspace file bridge, never an MCP server, because
   work Claude Code and Codex policies block custom MCP servers. The gateway subscribes to each
   helper's hub outbox and forwards calls between connected helpers per workspace link rules. A
   hub transfer (a handoff's git bundle or No project folder) moves in
   `CODER_HUB_TRANSFER_CHUNK_BYTES` chunks through gateway memory, at most
   `CODER_HUB_TRANSFER_MAX_BYTES`, only over a link rule, and is refused when the target is not
   connected.
7. Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code are the only providers; they exist only in
   the workspace, and T3 never probes for or launches a local provider. GitHub Copilot runs through
   upstream's SDK driver, which spawns the user's `copilot` command there over stdio: no TCP or
   in-process runtime, install, or T3-started sign-in. Kilo Code runs through upstream's ACP Registry
   driver from its local `kilo acp` command only: no registry index, installs, or agent sign-in.
   Carry no other provider driver or package.
8. No provider binary is bundled on the laptop; the Anthropic Agent SDK stays type-only. The Copilot
   SDK's JavaScript runs only in the helper bundle, and its native packages (`koffi` and the
   per-platform runtimes) are never installed.
9. Durable application state stays in the workspace, which remains the source of truth. Local
   persistence outside the browser is limited to non-secret deployment URLs, Coder executable
   paths, workspace targets, port-forward rules, workspace link rules, and the last gateway port.
   The browser may store and cache what upstream does, but never credentials.
10. GitLab is the only hosted source-control provider; Git and `glab` run only in the workspace.
11. The branch policy below is part of the boundary.

Product cuts kept on purpose, documented in `docs/internals/coder-only.md`: composer attachments
are the only laptop-to-workspace upload, and upstream's `html_preview` and its headless browser are
not carried (work workspaces cannot obtain a browser).

## Provider scope

Codex, Claude Code, Pi, and Kilo Code with API-backed usage only, configured in the workspace (Pi's
lives in `~/.pi/agent`; Kilo Code keeps its own configuration there too), and GitHub Copilot with
the workspace's own Copilot login (saved or `gh`, GitHub Enterprise Cloud included), its
`COPILOT_GITHUB_TOKEN`, or the user's own models. Do not add local credential entry, provider
sign-in, subscription dashboards, plan windows, or account management. Provider readiness,
authentication status, context and token usage, and rate-limit errors stay.

## Branch policy

- `origin/main` is a protected, commit-for-commit mirror of `upstream/main` with no fork commits.
  Only an authorized mirror sync may move it to the verified upstream commit (temporary bypass).
- `coder-only` is the default and integration branch. Every fork change and upstream sync reaches it
  through a pull request; merge `upstream/main` into a branch based on `coder-only` and adapt there.
- Verify a pull request's base branch explicitly before creating or merging it.
- If an upstream sync would remove fork-specific behavior, stop and tell the user first.

## Code layout

- `apps/coder-gateway`: loopback HTTP/static server, configuration UI endpoints, and WebSocket to
  helper-stdio bridge.
- `packages/coder-cli`: validated non-secret profiles, Coder command construction, helper install
  over `coder ssh` stdin, helper connection lifecycle, and foreground port-forward lifecycle.
- `apps/coder-helper`: bundled Linux stdio entry point.
- `apps/server`: workspace-owned orchestration, provider adapters (Codex and Claude here; the others
  in their packages), persistence, terminal, filesystem, and repository-local VCS implementation.
- `packages/effect-acp`, `packages/provider-acp`, `packages/provider-acp-registry`: upstream's ACP
  protocol, generic ACP adapter, and ACP Registry driver, limited to Kilo Code's local command.
- `packages/provider-copilot`: upstream's GitHub Copilot SDK driver for the workspace's own CLI.
- `apps/web`: browser client and Coder deployment/workspace manager.
- `packages/contracts`, `packages/client-runtime`, `packages/shared`: typed wire and shared runtime
  logic retained by the web/helper pair, including the named byte limits.
- `packages/source-control-core`, `packages/source-control-gitlab`, `packages/source-control-testing`:
  upstream's source-control contracts, the GitLab driver, and its test host.
- `packages/terminal-ghostty`: upstream's Ghostty terminal surface and its WebAssembly build, which
  `apps/web` hosts.

## Verification

Use the smallest relevant checks. Do not run repository-wide legacy suites.

```bash
pnpm test:coder
pnpm check
pnpm typecheck:gateway
pnpm typecheck:helper
pnpm typecheck:server
pnpm typecheck:web
pnpm --filter @t3tools/contracts typecheck
pnpm --filter @t3tools/shared typecheck
pnpm --filter @t3tools/client-runtime typecheck
pnpm --filter @t3tools/coder-cli typecheck
pnpm --filter @t3tools/provider-core --filter @t3tools/provider-copilot --filter @t3tools/provider-pi --filter @t3tools/provider-testing typecheck
pnpm --filter effect-acp --filter @t3tools/provider-acp --filter @t3tools/provider-acp-registry typecheck
pnpm --filter @t3tools/source-control-core --filter @t3tools/source-control-gitlab --filter @t3tools/source-control-testing typecheck
pnpm --filter @t3tools/terminal-ghostty typecheck
pnpm build
```

`pnpm check` runs format, lint, and type checks over every package in one pass; the Effect rules run
only there. `pnpm test:coder` includes upstream's web `browser` Vitest project, which runs headless
Chromium through Playwright on the development machine; install it once with
`pnpm --filter @t3tools/web exec playwright install chromium`. Backend boundary changes need focused
tests; `apps/coder-gateway/src/boundaryGuard.test.ts` checks the gateway's URLs, connections, and
spawn targets. Apart from that test project, do not launch browsers or use computer-control tooling
without explicit user permission. Do not test against or modify `~/.t3/userdata`.

## Working practices

- Upstream is the source of truth for shared product behavior and its docs (`docs/user/` in
  `pingdotgg/t3code`). Port upstream's code rather than re-deriving it, and leave upstream bugs
  unfixed unless they break a boundary above.
- Mark every fork delta in upstream code with a `Coder:` comment and list it in the upstream seams
  of `docs/internals/coder-only.md`; a difference not listed there is drift to remove.
- Run upstream syncs by the checklist in `docs/internals/sync.md`.
- Track known bugs, including upstream ones the fork carries a fix for or waits on, as GitHub
  issues on `henrychu04/t3code-coder` (labels `upstream`, `needs-live-check`, `flaky-test`). A PR
  that fixes one says `Fixes #N`; when upstream fixes one, close it with the upstream commit. The
  repository is public: keep work-specific details out of issues.
- Keep byte limits as named constants with a one-line reason; docs refer to the constant.
- A fresh worktree has no `node_modules`; when the lockfile is unchanged, run
  `pnpm install --frozen-lockfile` there (it links from the pnpm store and does not duplicate
  packages). Symlinking another worktree's tree is safe only while the lockfiles are identical.
- Prefer `rg`/`rg --files`. Preserve unrelated user changes and avoid destructive Git commands.
- Never kill processes by pattern; stop only a PID captured at spawn.
- Never commit plans, scratch notes, local state, secrets, credentials, or build output, and do
  not create a pull request unless explicitly requested.
