# Settings and project overrides

The workspace and project menus in the Settings breadcrumb choose where changes apply.
They start at **All workspaces** and **All projects** and stay selected when you change categories
or search for a setting. Choose one workspace to edit it, or leave **All workspaces** to edit the
selected connected workspaces together. Offline workspaces keep their current settings; this is a
bulk edit, not a synchronized global default.

Choose a project to override settings for its checkouts in the selected workspaces. A layers icon
beside each scoped setting shows the built-in default, workspace value, and project override.
Open it to inspect those values in each workspace. Reset a project override to inherit again.
Settings that do not support project overrides become read-only while a project is selected.

Rows show **Mixed** when selected targets disagree. Changing a value applies the edited setting to
the selected connected targets. When action lists differ, adding an action preserves each workspace’s existing list.
Failed action saves retain the editor draft for retry. A model is saved only on the workspaces that
have it. Where workspaces disagree, the layers menu groups them by value; **Apply to all** copies a
group's value to every other connected workspace.

Changing a workspace value preserves project overrides. The layers menu lists projects that
have overrides: select one to open its scope, or choose **Reset all** to make those projects inherit
that setting again. Browser preferences such as appearance ignore the workspace/project selection.
Provider settings show one workspace at a time, using the active workspace until you pick another.
Appearance and Coder connections hide these scope menus because their controls do not use project scope.

With a project selected, a provider's switch in **Settings → Providers** turns it on or off for
that project only, in either direction: a provider off in the workspace can be used in one project,
and one on everywhere can be kept out of another. That project's model pickers follow the switch,
and no new turn there can start on a provider it turned off, including queued messages and
follow-ups from delegated tasks. A turn already running when the switch flips finishes. A delegated
task's result still lands in its parent thread, which sees it on its next turn. Reset returns the project to the
workspace's setting. Every other provider setting stays per workspace.

Use **Search settings** in the sidebar to find a control by name or keyword. Press `/` outside a
text field or dialog to focus search, use the arrow keys to choose a result, and press Enter to
open it. Escape clears the search before leaving Settings. Search results preserve the selected
workspace, project, and checkout.

## Projects with several repositories

A project covers every repository inside its folder, and any folder you add under **Settings →
Projects → Repositories**; see [Projects with several repositories](multi-repo-projects.md).

## Pin and archive projects

Pinned projects come first in the project pickers: the project picker on a new thread, the
new-thread list, the command palette, and the sidebar project filter. In the boring sidebar, pinned projects get the top
folders, even with no active threads. Pin or unpin a project from its row in any of those lists,
or press the thread pin shortcut (`mod+shift+p` by default) on the highlighted row. **Pin
project** in the command palette and **Settings → Projects** work too. A list keeps its order
while it is open, so a new pin moves up the next time you open it.

Archive a project you are done with in **Settings → Projects**. It leaves the project pickers.
Its threads, settings, and files stay as they are, and archived projects still show in the
Settings project list, marked **Archived**. Choose one there and select **Unarchive** to bring it
back.

A project on several machines must have every machine connected to pin or archive it.

## Project details

Open the project picker in the sidebar and select the project's settings button, or use
**Project settings** in a new-thread header. The settings sidebar stays visible with **Projects**
selected. This category appears while a project is selected and holds its name, icon, actions,
checkouts, and removal controls. The breadcrumb selects the workspace, project, and checkout;
choose **All checkouts** to edit the selected project group.

The name saves when you leave its field or press Enter. Group edits apply to the selected
checkouts; all selected workspaces must be connected for name and icon changes. Model, permissions,
and checkout defaults live in **General**. Automatic pull and merge preferences live in
**Source control & issues**. Those same controls edit project overrides while a project is selected.

## Default merge method

Choose **Default merge method** to prefer merge, squash, or rebase for this project's GitLab
merge requests. This setting saves immediately in the selected Coder workspace. Choose
**Last used in this workspace** to clear the project override.

The merge-request panel uses your current selection, then the project default, then the last
method selected in that workspace. If GitLab disallows a method, the panel selects an allowed
one. Choosing a default does not merge a request or bypass GitLab permissions.

Settings a repository can also declare in `t3.json`, such as the checkout mode for new threads,
resolve in one order: a project override, then the workspace setting, then `t3.json`, then the
built-in default. Leave a setting on **Inherit** to let the next tier decide.

New worktrees initialize git submodules recursively from submodules already available in the
workspace. If that step is slow because the repository declares many nested submodules, set
**Submodules** in **Settings → Worktrees** under Advanced (with the project selected to override it there) to
**Top level only** to stop at the ones the repository declares itself, or **Skip** to leave them
for a setup script. It resolves in the same order: a `"worktreeSubmodules"` value in the `t3.json`
of the branch being checked out applies when the project and workspace are both on **Inherit**.

New worktrees check out every file. For a large repository, set `"worktreeSparsePatternsPath"` in
`t3.json` to a repository-relative file of git sparse-checkout patterns in non-cone syntax. New
worktrees then check out only the matching files, before any other file is written. Both files are
read from the branch being checked out, so the patterns can leave out `t3.json` and `.gitmodules`.
If the pattern file is missing, creating the worktree fails instead of checking out everything.
Submodules still follow **Submodules** above, also under excluded paths; set it to **Skip** to leave
them empty. The first sparse worktree turns on Git's `extensions.worktreeConfig` for the repository.
This needs Git 2.35 or newer.

To start new threads sooner, turn on **Settings → Worktrees → Fast worktree checkout** (under
**Advanced**). The worktree is then prepared in the workspace while you type the first message, and
deleted after five minutes if you don't send.

A project folder that sits inside a repository without being committed to it can't start a
worktree; T3 Coder names that repository's root instead of checking out the whole parent tree. Add
the repository root as the project, or run `git init` in the folder and create an initial commit.

Choose **Monogram** in the icon picker to set one or two letters or numbers and a color.

When no image is found, web and desktop show a two-character monogram with a color
from the icon palette, derived from the saved project name. For example, `Nebula` becomes `NA`,
`Silver Orchard` becomes `SO`, and `M7 Forge` becomes `M7`. A name that starts with a Chinese,
Japanese, or Korean character uses only that character, so `健康顾问` becomes `健`.

## Keep the default branch current

Enable **Automatically pull** to keep the default-branch checkout up to date with its configured
upstream. T3 Coder only pulls when it can fast-forward and the checkout has no changed files,
untracked files, or local commits. An ignored file that the new commits would replace also blocks
it. It skips checkouts on another branch or without an upstream.
Resolve local work yourself before automatic pulls can resume.

## Scheduled tasks

Create and edit scheduled tasks in **Settings → Scheduled tasks**. They run in the workspace.

- **Delivery** applies when runs continue a conversation in one thread. **Queue**, the default, waits
  for the current turn to finish. **Steer or start** sends the prompt to the active turn when the
  agent can accept it without interrupting work, and queues it during approvals, questions,
  compaction, or a queue pause. Both start a turn when the thread is idle.
- **Quiet runs**: a successful run with no reply, such as a check that found nothing, moves its
  thread to Settled without a completion alert. The thread stays when it is pinned, snoozed, has
  auto-settle turned off, watches a merge request, or waits on you or on work. A thread that stays
  keeps an earlier result you have not opened marked **Done**. A reply, a failure, or a question
  works as usual.

## Scripts

Saving a script does not execute it. At most one script can be selected to run automatically when
a new worktree is created. That script runs inside the Coder workspace through the existing helper
and terminal mechanism. There are no local-host script runners or browser-preview controls.

**Choose icon** opens the searchable Lucide catalog, color palette, and emoji picker. The reset
button clears the choice. Automatic icons use upstream’s name-based monograms, such as `SO` for
`Silver Orchard`. Choices are saved on workspace project records and appear on connected clients. Desktop file picking and project-image selection are not included. Deployment-wide
authentication and GitLab preferences remain under global settings.

## Worktree branch names

In **Settings → Worktrees → Worktree branch naming**, choose a static prefix, a model-selected semantic prefix such as
`feat/` or `fix/`, or custom instructions for the complete name. The static prefix defaults to
`t3/`. When a thread or task already has a title, static naming uses that title for the branch.
A trailing slash is optional, and an empty prefix adds nothing. Invalid characters in a
static prefix are replaced with hyphens. Custom instructions are appended to the naming prompt and
can specify issue IDs, namespaces, and casing.

These settings apply to automatically named new worktree branches. Select a project to override its
workspace defaults. Worktree directories keep their original names. If generation fails, or a
custom name is invalid or already taken, the temporary branch name remains.

## Workspace defaults

Open **Settings → Threads → New threads** to choose the default model and checkout mode.
**Settings → Source control & issues → Repositories** contains automatic pull. These controls save
immediately for the selected scope. **Settings → Projects → Actions** contains the
workspace's default scripts when All projects is selected. Use **Add action**, or the edit button beside an existing action;
**Save action** or **Save changes** saves the dialog.
Choose a workspace and, optionally, a project using the shared scope menus. Only edited settings
apply to the selected connected targets. Offline workspaces retain their settings.
A model and its provider must be available in every selected workspace.

Defaults apply to projects that inherit the corresponding preference. Existing project model and
checkout overrides, explicit automatic-pull choices, and existing scripts are preserved. Changing
the model default affects new threads; it does not change existing conversations. Automatic pull
runs at helper startup and retains the clean-checkout, default-branch, and fast-forward checks.

Use the reset button beside a setting to restore workspace inheritance. Editing inherited actions
creates an independent project list; an explicit empty list disables actions for that project.
Saving actions does not execute them.

## Permissions, responses, and workflow overrides

A project can override default permissions for new threads, response streaming, generated thread
names, source-control writing style and writer model, starting new worktrees from origin, and
automatic settlement rules. These controls save
immediately in the selected Coder workspace. Reset an override to inherit the workspace value;
changing the workspace default preserves explicit project choices.

Source-control preferences include repository conventions, Conventional Commits, custom
instructions, merge-request templates, and an optional dedicated writer model. Each project can
restore the workspace writing style or writer-model choice independently.

Existing project preferences migrate once into the override model. Resetting a preference remains
an inheritance choice after reconnects and restarts. Existing threads keep their chosen model and
permission mode.

## Provider usage

Provider settings show availability and authentication status for each workspace. Context/token
usage and runtime rate-limit errors remain visible in conversations. This fork supports API-backed
usage and does not include subscription-quota dashboards. See [Usage and limits](./providers.md#usage-and-limits).

## Project management

In **Settings → Projects**, use the trash icon beside a project to remove it from the selected
workspace or from all workspaces in the selection. The confirmation shows the checkout
path or the number of grouped entries, and warns that removing them deletes their threads,
including archived ones. Provider sessions and repository files stay on disk.

Select a project with **All checkouts** to rename its selected checkouts together. Individual
checkouts can be removed from the Checkouts section. The Danger section removes the selected
checkout or the entire selected project group. Confirmation describes the entries and history
being deleted. Repository files remain on disk; entries outside the selection are unaffected.

## Custom themes

Open **Settings → Appearance** and choose **Create theme**, or duplicate a library theme.
The upstream editor has guided Canvas and Accent controls, advanced color roles, and an inspector
for picking colors from the app. Its live preview and draft remain open as you navigate, so you can
judge colors in threads and other pages. Save to apply the theme; closing without saving restores
your saved colors. The library supports editing, duplicating, removing, and mixing light/dark
palettes. Custom themes are browser preferences; **Add theme** imports theme files, and each
custom theme can be exported as JSON.

## Repository configuration

A checkout's `t3.json` can share actions and the default checkout mode with other users of the
repository. In **Projects**, use **Import scripts** to add an action from the representative checkout
to every selected connected checkout. Select one checkout to import from that specific repository. Reading the configuration does not run any scripts. Existing action names (ignoring case) or
commands are omitted from the import menu. Invalid configuration shows a warning; after fixing
it in the workspace, use **Refresh t3.json**.

For new threads, an explicit project override wins, followed by the workspace setting, followed by
`defaultThreadEnvMode` in `t3.json`, followed by the built-in default. Supported modes are `local`
and `worktree`. The configuration is read again when new threads need the default. Preview URLs and file-based icons are not supported.

## Workspace themes

The active workspace can publish themes from `<stateDir>/themes/<id>.json`, where `stateDir` is
the helper's configured state directory. Appearance shows those themes alongside the built-in
library. Select a theme to follow workspace updates, or duplicate it to create an editable browser
copy. A published theme can provide `name`, `appearance` (`light` or `dark`), and `canvas` and
`accent` hex colors; full `colors` and light/dark `variants` are also supported. The file's name
supplies its ID. Built-in IDs are reserved.

Published themes update over the workspace connection. Their palettes are held in browser memory;
only the selected ID is saved as a preference. A live theme-editor preview remains visible while
published themes change. Published cards cannot be edited or removed through the browser.

## Coder connections

**Settings → Environments** lists Coder domains, workspace connections, and port forwards.
Use **Add domain** or **Add forward** to open an editor. Existing entries have an actions menu
with edit and removal controls. Changes apply when you save the dialog; a failed save keeps your
entries available for correction and retry. Domain sign-in still takes place in the terminal
running T3 Coder. A saved domain's URL cannot change, since its sign-in belongs to that host; add
a different domain as a new one.

Workspace rows show runtime status, scheduled stops, and whether T3 is connected. Use **Start** or
**Reconnect** on the row; its actions menu contains the workspace icon and update, restart, stop,
and removal controls. Each row runs its own actions, so a slow one does not block the others.
Operation failures appear beside the affected entry, with expandable technical details. Scheduled checks on this page pause while it
is in a hidden browser tab and refresh when the tab becomes visible.

Port forwards can be edited without removing and recreating them. Local ports must be unique
within each protocol. A failed forward stays stopped until you explicitly restart it or change
its configuration. A running TCP forward has an **Open** button for `http://127.0.0.1:<port>`.
Removing a workspace connection asks first and also removes its saved forwards.

These connection settings belong to this computer and do not use workspace or project scope.
Settings search includes domains, workspace connections, and port forwarding even when no
workspace is connected.

## Storage cleanup

Open **Settings → Worktrees → Cleanup** for worktree rules and **Settings → Maintenance** for
artifact and log retention on selected Coder workspaces. Cleanup is off
by default. Enabled policies run when the helper starts, when settings change, and hourly while
the helper is running. Offline workspaces retain their settings and resume cleanup on reconnect.

Worktree rules can remove T3-managed checkouts after inactivity, after a thread settles, after
their branch is merged, when unchanged from the remote default branch and their thread is settled or
archived, or after deleting their last thread. Set settled retention to 0 days to remove a worktree
at the next cleanup after settlement. In repositories without remotes, unchanged-worktree cleanup
compares against the branch checked out in the project workspace; if that checkout has a detached
HEAD, the worktree is kept.
Active sessions, terminals, and shared checkouts prevent removal. **Keep worktrees with local
changes** defaults to **Uncommitted changes**, which protects tracked edits and untracked files but
deletes ignored files such as `.env` and build output. **Any local files** also protects ignored
files other than `node_modules`. **Edited tracked files** protects only tracked edits and allows
untracked and ignored files to be deleted. Branches and conversation history stay; resuming a
thread recreates each worktree on the branch or commit it had checked out. A
[custom worktree layout](./multi-repo-projects.md#custom-worktree-layout) rebuilds them all on the
thread's branch. Choose a project to inherit the workspace policy, turn cleanup off, or define custom
rules.

When a worktree is due but stays for its local changes, cleanup still deletes what can be reinstalled
or rebuilt: Git-ignored `node_modules` folders, and Git-ignored folders that the tool that made them
tagged as a cache with `CACHEDIR.TAG`, such as Cargo's `target`. Every other file stays, including
`.env`. With **Any local files**, only `node_modules` goes. An ignore rule must name the folder
itself: a rule for its contents, such as `node_modules/*`, does not count. Folders that contain a Git
repository stay, and so do installs that would free under 50 MB, such as pnpm packages that share
disk space with the pnpm store. The thread shows a notice. Your setup script does not run again, so
reinstall before you continue.

The inactive and settled retention periods also apply to the folders of
[threads without a project](./thread-sidebar.md#start-without-a-project). Those folders are not
Git repositories, so their files are deleted with them and cannot be recovered; the thread stays,
and its next turn starts in a new, empty folder. A folder is kept when it has a Git repository
anywhere inside it or when its thread has an enabled scheduled task. Every file in such a folder
counts as untracked, so only **Edited tracked files** removes a folder that holds anything other
than `node_modules`; the other two rules remove only empty folders. Folders that no thread uses
are listed here too.

## Delete old tool calls

To keep a large workspace database small, turn on **Settings → Labs → Delete old tool calls**. It is
off by default. Once the database passes 1 GiB, T3 Coder permanently deletes tool calls, their
output, and reasoning that nobody has needed for a while:

- **Subagents:** after 2 days without activity. The parent thread keeps the prompt and the answer.
- **Other threads:** after 30 days without activity.
- **Compacted threads:** 2 days after a compaction, long tool input and output from before it goes.
  The calls stay with the start and end of a long input, and commands keep the last 2,000 characters
  of their output.

Messages, answers, plans, failed steps, checkpoints, rendered pages, side chats, and anything a live
fork still shows stay. Turning it off stops the deletion but does not bring anything back. The
provider's own session files are separate and are not changed.

With or without it, very long tool input and output is shortened when it is saved.

## Reclaim database space

The workspace helper removes internal history older than a day on its own while it runs; your
conversations are kept. Returning 1 GiB or more of freed space to disk in the background can take
minutes to a few hours. **Settings → Maintenance** suggests **Reclaim** when at least 1 GiB is
available. Use it to return the space immediately. Older databases need this one-time repair
before they can shrink automatically.

Select **Reclaim**. T3 Coder checks for free disk space in the workspace, then stops the helper,
repairs the database, and connects the workspace again. It is offline while the repair runs, and
running agents stop. While it runs the workspace shows as not responding; it reconnects on its
own after the repair, or as soon as you switch back to the window. If the repair fails, Settings
shows why.

The repair can take several minutes on a large database. It rebuilds the database through a
temporary copy, so it needs free space of about twice the data still in use (the database size minus
the reclaimable space): once in the workspace's temporary directory (`TMPDIR`, or `/var/tmp` when it
is not set) and once next to the database for its write-ahead log.

Choose **Settings → Maintenance → Cleanup → Delete now** to run the enabled rules immediately. The latest results show which
worktrees were removed or kept and why, plus any failures. Results also list folders in the
worktree folder that no thread uses, with their sizes; cleanup never removes them, so remove them
manually if you want.

Saved image artifacts and rotated logs have separate workspace-wide retention periods. Artifact
retention applies to legacy copies in `$HOME/.t3-coder/artifacts`, which conversations no longer show.
Submitted composer attachments, current workspace source images, and current logs are kept.

## Theme shortcuts

Use **Change theme** in the command palette, or `mod+alt+a`, to select a theme without leaving chat.
**Change appearance** selects System, Light, or Dark independently. `mod+alt+shift+a` cycles those
modes. Customize both shortcuts in **Settings → Keybindings**.
