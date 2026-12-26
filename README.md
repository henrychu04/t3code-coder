# T3 Coder

T3 Coder is a browser interface for Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code running inside your Coder workspaces.
Start threads, review changes, run terminals, and manage repositories from a local web app while
your code, provider sessions, and history stay in the workspace.

This fork is intended for API-backed Codex, Claude Code, Pi, and Kilo Code usage, and for GitHub
Copilot with the workspace's own Copilot login. Configure API credentials inside the workspace using
your provider's configuration. Subscription-backed ChatGPT and Claude consumer plans are outside the
supported scope; T3 Coder does not provide subscription-quota or API billing dashboards.

Your computer runs only a small local gateway and the browser UI. Nothing about your projects,
conversations, or terminals is stored on the local machine — refresh the page and you are back
where you started.

## What you get

- **Projects and threads** — organize agent work by project, with pinning, snoozing, settling, and
  archiving for threads.
- **Conversation controls** — four permission modes, inline approvals, model and mode selection
  per thread, and a context meter with compaction.
- **Review** — per-turn diffs, diff comments, checkpoints, and worktree-aware branch controls.
- **GitLab merge requests** — browse and review MRs, inspect discussions and checks, manage
  reviewers and MR state, check out branches, and hand work to Claude.
- **Files** — browse, read, and edit text files in the active project, with file and content
  search.
- **Terminals** — workspace terminals attached to the thread you are working in.
- **Workspace management** — connect to Coder domains, start and stop workspaces, watch health
  and latency, and forward workspace ports to your machine.

Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code are the only agents T3 Coder drives, and they
always run inside the workspace — never on your computer. A workspace may provide any of them.

## Requirements

On the local machine (macOS for development, Windows 11 for daily use):

- Node.js 24.10 or newer
- pnpm 11.10
- Coder CLI 2.25.3

Inside each Linux Coder workspace:

- Codex, Claude Code, GitHub Copilot, Pi, or Kilo Code, already configured for API access in the workspace
- Git
- GitLab CLI (`glab`), authenticated when using GitLab merge-request features
- Nix with a configured `nixpkgs` (used once to provision a pinned Node.js runtime)

T3 Coder does not install or authenticate a provider. A missing or unauthenticated provider is
shown as unavailable while another ready provider remains usable.

## Quick start

```bash
pnpm install --frozen-lockfile --ignore-scripts
npm start
```

`npm start` prints a local URL such as `http://127.0.0.1:PORT` and opens it in your default browser.
Then:

1. Open **Settings → Environments** and add your Coder domain.
2. Choose **Sign in**. Coder prints its login URL and a hidden token prompt in the terminal running
   `npm start`; the token is handled there, never in the browser.
3. Choose **Add project** in the sidebar, pick your domain and workspace, and select a folder in
   the remote folder picker.
4. Choose an available Codex, Claude, GitHub Copilot, Pi, or Kilo Code model and start a thread.

The first connection to a workspace runs a short preflight. It verifies the workspace platform,
Git, Nix, and that at least one supported provider is present, then installs a version-matched
helper with its terminal runtime included. This may take a minute; later connections are quick.

Full walkthrough: [Install and first run](./docs/user/getting-started.md).

## Documentation

| Guide                                                                             | Covers                                                       |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| [Install and first run](./docs/user/getting-started.md)                           | Requirements, setup, and the first connection                |
| [Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code](./docs/user/providers.md) | Availability, sign-in, models, skills, and provider settings |
| [GitHub Copilot](./docs/user/providers-copilot.md)                                | Setting up Copilot, sign-in, models, permissions             |
| [Pi](./docs/user/providers-pi.md)                                                 | Setting up Pi, permission modes, extensions, skills          |
| [Kilo Code](./docs/user/providers-kilo.md)                                        | Setting up Kilo Code, models, permissions, checkpoints       |
| [Coder workspaces](./docs/user/workspaces.md)                                     | Domains, lifecycle, health, port forwards, troubleshooting   |
| [Projects and threads](./docs/user/projects-and-threads.md)                       | Organizing projects, threads, pins, snooze, archive          |
| [Working with threads](./docs/user/thread-sidebar.md)                             | Starting, ordering, settling, and finding threads            |
| [Permission modes](./docs/user/permission-modes.md)                               | How much the selected agent does on its own                  |
| [Message composer](./docs/user/composer.md)                                       | Images, files, skills, commands, stash, context              |
| [Files in question answers](./docs/user/question-attachments.md)                  | Attaching files when an agent asks a question                |
| [Files and search](./docs/user/files-and-search.md)                               | Browsing, editing, and searching project files               |
| [Images and screenshots](./docs/user/images-and-screenshots.md)                   | Pasting images and viewing agent screenshots                 |
| [Visual replies and MCP apps](./docs/user/html-renders.md)                        | Pages agents publish and interactive MCP apps                |
| [Source control](./docs/user/source-control.md)                                   | Diffs, branches, worktrees, commits, checkpoints             |
| [Terminal history](./docs/user/terminal.md)                                       | Scrollback limits and navigation                             |
| [Appearance and themes](./docs/user/appearance.md)                                | Themes, theme import, workspace themes, motion               |
| [Keyboard shortcuts](./docs/user/keybindings.md)                                  | Every shortcut and how to remap it                           |
| [Product decisions](./docs/product-differences.md)                                | What matches upstream and what changes for Coder             |

## How this differs from upstream T3 Code

T3 Coder is a Coder-only fork of the open-source [T3 Code](https://github.com/pingdotgg/t3code).
It keeps the T3 Code interface and developer workflow but specializes it for Coder-managed Linux
workspaces: no desktop or mobile apps, no hosted web or relay service, no telemetry or auto-update,
only Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code as providers, and GitLab as the only hosted source-control provider.
Git and `glab` run inside the workspace
through the existing Coder RPC connection; the local gateway never handles GitLab credentials.
Where upstream and T3 Coder share behavior, upstream's documentation is the source of truth; T3
Coder's guides adapt it and note the differences.

The complete runtime and policy boundary is documented for software-intake review in
[the architecture note](./docs/internals/coder-only.md) and
[the compliance review](./docs/compliance-review.md). See also the
[security policy](./SECURITY.md) and [third-party notices](./THIRD_PARTY_NOTICES.md).

## Building from source

This is a private-purpose fork. Review and obtain approval under your employer's software,
security, and data-handling policies before using it with work systems or data. Focused checks:

```bash
pnpm test:coder
pnpm typecheck:gateway
pnpm typecheck:helper
pnpm typecheck:server
pnpm typecheck:web
pnpm build
```

After dependencies are installed, license-notice generation uses the checked-in SPDX texts in
`third-party-licenses/spdx`; builds do not need access to `raw.githubusercontent.com`. Maintainers
adding a new license can run `pnpm licenses:sync` with network access and commit the downloaded
source text.

Contributor and agent rules live in [AGENTS.md](./AGENTS.md).
