# T3 Coder User Guide

Welcome to T3 Coder. This guide explains how T3 Coder works, what you need before starting, what to expect, and where to find documentation for every feature. T3 Coder is adapted from [T3 Code](https://github.com/pingdotgg/t3code); shared features work as they do there.

## How T3 Coder works

T3 Coder gives the coding agents installed in your Linux Coder workspaces one fast, unified interface in your browser. A small gateway runs on your computer, listens only on `127.0.0.1`, and reaches each workspace through the Coder CLI you already use.

### Core concepts

- **Workspace vs. browser**: The T3 Coder helper runs in each connected [Coder workspace](./workspaces.md), next to your code and provider CLIs. Threads, settings, and history live there. Your browser is the client, connected to one or more workspaces through the local gateway.
- **T3 Coder is not a harness**: It drives the agents installed in the workspace—Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code. You can switch providers or models mid-thread and even let one agent delegate tasks to another.
- **Projects**: A project points to a folder in a workspace (a single Git repo, a [multi-repo folder](./multi-repo-projects.md), or a plain folder). You can also start scratch threads [without a project](./thread-sidebar.md#start-without-a-project).
- **Threads & Worktrees**: Each task gets its own **thread**. Run a thread in the project's main checkout, or choose **New worktree** to give it an isolated Git branch and working directory so multiple agents can work in parallel without stepping on each other.
- **Permission modes**: Control per thread whether an agent asks before acting (**Supervised**), auto-approves file edits (**Auto-accept edits**), uses provider auto-review (**Auto**), or runs without prompts (**Full access**).

## Prerequisites and expectations

- **Providers live in the workspace**: Install and configure at least one provider (with API-backed access) in the Coder workspace before starting a thread. T3 Coder never installs providers or asks for their credentials.
- **Coder owns sign-in**: The Coder CLI on your computer must already be signed in to your deployment. T3 Coder never asks for, reads, or stores Coder tokens.
- **The workspace must be running**: If a workspace stops or disconnects, its agents pause until T3 Coder connects again.
- **Git is optional but unlocks the best features**: Branching, isolated worktrees, turn diffs, and merge requests require a Git repository (and a `glab` login in the workspace for GitLab merge requests and issues).
- **Browser vs. workspace settings**: Appearance, keybinding preferences, and saved merge request views live per browser; provider configs, thread rules, worktree cleanup, and scheduled tasks live in each workspace (with per-project overrides).

## Quickstart

1. **Install T3 Coder** on your computer and start the gateway ([Install and first run](./getting-started.md)).
2. **Connect a Coder workspace** ([Coder workspaces](./workspaces.md)).
3. **Set up at least one agent** in the workspace and enable it in **Settings → Providers** ([Providers](./providers.md)).
4. **Open or clone a project** and start a thread ([Working with threads](./thread-sidebar.md)).

---

## Documentation index

### Getting started

- [Install and first run](./getting-started.md) — Installing T3 Coder, starting the gateway, and connecting.
- [Coder workspaces](./workspaces.md) — Deployments, workspaces, port forwarding, and linked workspaces.
- [Projects and threads](./projects-and-threads.md) — Projects, new threads, and thread states.
- [Threads from older T3 Coder versions](./thread-migration.md) — Database migration and recovery copies.

### Everyday workflow

- [Working with threads](./thread-sidebar.md) — Starting threads, scratch threads, pinning, settling, snoozing, archiving, and side chats.
- [Messages and context](./composer.md) — Composer formatting, attachments, queueing/steering, `@` threads/models, `#` merge requests, stash, and rewind.
- [Permission modes](./permission-modes.md) — Supervised, Auto-accept edits, Auto, Full access, and provider differences.
- [Diffs and workspace files](./diffs.md) — Turn diffs, branch comparisons, commits view, file editor, and inline review comments.
- [Files and search](./files-and-search.md) — Browsing and searching workspace files.
- [Source control](./source-control.md) — Git in the workspace, GitLab merge requests, issues, review guides, and linked items.
- [Activity log](./activity-log.md) — Inspecting tool calls, hiding work logs / Zen mode, and screen reader announcements.
- [Subagents and delegation](./subagents.md) — Parallel T3-delegated and provider-native subagents.
- [Context in portable handoffs](./portable-handoffs.md) — How conversation context transfers across provider switches and forks.
- [Files in question answers](./question-attachments.md) — Attaching files and images when answering agent questions.
- [Terminal](./terminal.md) — Workspace terminals, scrollback limits, custom shells, and fish config.

### Media

- [Images and screenshots](./images-and-screenshots.md) — Viewing images and screenshots agents produce.
- [Visual replies and MCP apps](./html-renders.md) — Inline HTML charts/diagrams/mockups and interactive MCP Apps.

### Projects, automation & customization

- [Settings](./settings.md) — Composer, background activity, restart recovery, notifications, and provider presentation.
- [Settings and project overrides](./project-settings.md) — Scope inheritance, worktree cleanup, and scheduled tasks.
- [Project configuration (`t3.json`) and actions](./t3-json.md) — Checked-in repo config, setup/dev/settle scripts, and schema reference.
- [Projects with several repositories](./multi-repo-projects.md) — Multi-repo folders, external folders, submodules, and custom worktree layouts.
- [Workflows](./workflows.md) — Durable multi-stage TypeScript workflows (Labs) with schedules, GitLab triggers, and approvals.
- [MCP servers and skills](./tools.md) — Adding MCP servers to agent sessions and hiding skills, in the workspace's `settings.json`.
- [Appearance and themes](./appearance.md) — Built-in themes, custom palettes/CSS, background images, LaTeX math, and workspace themes.
- [Keybindings](./keybindings.md) — Shortcuts, `keybindings.json` syntax, and `when` conditions.
- [Keyboard focus](./keyboard-focus.md) — Full keyboard workspace navigation (`F6`, sidebar, and settings).

### Providers

- [Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code](./providers.md) — Provider setup in the workspace, readiness, and models.
- [Pi](./providers-pi.md) — Pi in the workspace, extensions, and permissions.
- [GitHub Copilot](./providers-copilot.md) — Copilot CLI setup, existing and Enterprise logins, and models.
- [Kilo Code](./providers-kilo.md) — Kilo Code through its local `kilo acp` command.

### Reference

- [Open source licenses](./open-source-licenses.md) — Third-party license and attribution notices.
