# Working with threads

## Start a thread

Choose **New thread** and a project. Shift-click to use the current project. When you change a new thread's project, T3 Coder stays in the current workspace if that project exists there; otherwise it selects a workspace that has it. See [how T3 Coder chooses the model](./composer.md#model-defaults).

Threads in one checkout share files and a branch, so T3 Coder blocks branch switches while one is running. Choose **New worktree** for isolation, or **New thread in this worktree** in the branch toolbar to share one. Shift-click several models in a new Git thread to give each the same prompt in its own worktree.

Press `Cmd/Ctrl+Enter` to send and open another draft or, from an idle thread, advance to the next thread. Add Shift if that's already your send shortcut.

### Start without a project

Pick **No project** (`mod+alt+n`) to start in a scratch folder in the current workspace. Before sending, you can pick another workspace from the workspace menu. **Turn into project** keeps the scratch folder in place. Use [Git actions](./source-control.md#show-git-actions) → **Initialize Git** for version control. Deleting the thread leaves its folder under `~/.t3-coder/scratch`. Scratch threads aren't available inside a Git-managed T3 data directory.

## Move or repair a thread

Choose **Move to project…** on an idle thread. The conversation, its side chats and [subagents](./subagents.md), and its link follow you. Files stay behind. A side chat or subagent that is still working, or a subagent with its own worktree, blocks the move. [Moving to a linked workspace](./workspaces.md#moving-a-thread-to-a-linked-workspace) can transfer files too.

For a missing folder, restore it and choose **Check again**, **Choose folder** for a worktree, or **Continue without project** for an empty folder. **Change project folder** affects every thread using that project folder.

## Find and organize work

- Search by title, branch, merge request, project or message with `Cmd/Ctrl+K`. Quote an exact phrase. Missing results? Check **Projects → All environments** beside Search; unchecked environments also hide their drafts. Drag the left window edge to restore a hidden sidebar.
- **Copy reference** prefers the merge request. Use **Copy link** for the conversation or **Copy other → Thread ID** for scripts.
- Pin or drag threads to reorder them, or drop files from your computer on a row to attach them to that thread. The workspace saves the order for your other browsers. **Settings → General → Working section** moves busy threads out of Active until they finish or need you. **Boring sidebar (group by project)** disables this and manual thread ordering. In that mode, drop a thread on another project's folder to open **Move to project…**, and set **Project order** to **Manual** to drag project headings.
- **Regenerate title** is in the thread menu. Change the style in **Settings → Threads → Text generation → Thread title instructions**.

### Thread groups

Enable **Settings → Labs → Thread groups** in each workspace. A group keeps threads with a shared goal together, across projects and workspaces that have the setting on. From the thread menu choose **Add to group**, **Move to group** or **Remove from group**, or drag a thread onto a group in **Pinned** or **Active**.

- Use the group's **⋯** menu to start a thread in it, change its name or icon, ungroup it, or pin, settle, snooze or wake its threads together. **Unpin group** unpins every pinned thread in the group, also in other projects.
- A thread that an agent starts, or a fork, joins the group of the thread it came from. If that thread has no group, both join a new one. Subagents, side chats, delegated tasks and workflow steps don't join groups, and a thread you take out stays out.
- Agents can read groups and add or remove threads, in this workspace and in linked ones.
- Reopen a settled member to find a fully settled group. Joining an entirely snoozed group can snooze the new member too.
- While the setting is off in a workspace, its threads list as normal and keep their groups for later. A workspace with an older T3 Coder helper needs an update first. Rename and ungroup don't reach archived threads, or older settled threads this browser has not loaded.

## Settle, snooze, and archive

Use the thread menu. `mod+z` undoes a change while the notice is visible.

- **Snooze** until a preset time, **Custom…** or **Indefinitely**. Work continues. Input requests, errors and messages can wake it early. Expand **Snoozed** in the sidebar and choose **Wake thread**. Edit presets in **Settings → Threads → Snooze options**.
- **Settle** keeps the thread searchable. Reopen from **Settled** or send a message. Idle terminals close and [settle actions](./t3-json.md) can run. Check [worktree cleanup](./project-settings.md#storage-cleanup) before leaving uncommitted work.
- **Archive** removes it from search and blocks messages, including scheduled tasks. Restore in **Settings → Archive**.

Drag from **Settle**, **Un-settle** or **Wake** across several rows. Press `Esc` to cancel. Settling or snoozing while a workspace is disconnected shows **Pending** and syncs when it reconnects. If the thread changed in the meantime, the workspace's state wins.

## Link a merge request

Open merge requests matching the branch link automatically, even while your browser is closed. Right-click a merge request link to link or unlink it. By default, seven idle days or a merged or closed merge request can settle a thread. Other open linked merge requests prevent merge-request settlement. Active work and pending input block automatic settlement.

A merge request can settle the thread if you opened it there, checked it out there, or linked it yourself, or if an agent designated it for review when it launched the thread. One an agent links for context doesn't. You can ask an agent to merge an MR and keep the thread open. With T3's merge tool, that MR stays linked and its merge cannot settle the thread, even after a later wake. The inactivity rule still applies.

Change the rules in **Settings → Threads**, including **Keep threads with an MR**, or choose the thread title → **Auto-settle behavior → Never**. The rules run in the workspace. See [linked merge requests](./source-control.md#linked-merge-requests).

## Resume after a usage limit

Choose **Resume** in an empty composer after reset. If the provider gives a reset time, choose **Resume at reset** or **Snooze until reset**. Set defaults in **Settings → Threads**. The workspace helper must be running at the reset; it resumes overdue continuations after it restarts, and retries a refused one after 2, 5 and 15 minutes. Choose **Cancel auto-resume** to stop retries.

- **Delegated work** can wait up to five minutes for a known quota reset. For longer waits, the parent receives the limit and reset time. Settling or archiving the parent prevents automatic retries of its local subagents. A **Resume at reset** choice on the child still applies. Cancel a task you’ve replaced so it stays stopped.
- **Workflow steps** follow the workflow’s retry policy. You can still choose **Resume at reset** on a specific step.

## Side chats

Send `/side <question>` or `/btw <question>`, or select reply text and choose **Ask in side chat**. The side chat shares the parent's folder, permissions and starting context. Find it under **Side chats** in thread details. Choose **Add to chat** to bring back results. To continue in another project, choose **Fork from this response** under a reply, then move the new thread. Closing an unused side chat deletes it. Deleting or archiving the parent also affects its side chats.

Side chats and [subagents](./subagents.md) open beside the thread. Cmd/Ctrl-click to open in the main view. Change the default in **Settings → Chat**.

## Thread details

Right-click the thread details card, or open **Settings → Appearance → Thread details**, to choose its rows.

The card lists dev servers that the thread's terminals or Claude agent started in the workspace, with their ports. Select one to forward it to `127.0.0.1` on this computer and open it in a new tab. The forward is saved under **Settings → Environments → Port forwarding** and keeps the same port when it is free. **Stop forwarding** removes the forward; **Stop** ends the server's job.
