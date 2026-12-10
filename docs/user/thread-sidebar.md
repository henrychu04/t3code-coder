# Working with threads

Use a separate thread for each task. Choose **New worktree** when a task needs its own Git branch and working directory; threads sharing a checkout share its branch, so T3 Coder blocks branch switches while one is running.

## Start a thread

- **New thread** opens the project picker when you have multiple open projects (unless the sidebar is filtered to one project). `Shift`-click to start in the current project. To reuse an existing worktree, choose **New thread in this worktree** from the branch toolbar.
- When you change a new thread's project, T3 Coder stays in the current workspace if that project exists there; otherwise it selects a workspace that has it.
- **Defaults**: New threads inherit your last model and mode unless the project sets its own model default.

### Start without a project

Threads don't require a project. Pick **No project** (or press `mod+alt+n`) to start a scratch thread in `~/.t3-coder/scratch/<date>-<slug>-<id>` in your current workspace; before sending, pick another workspace from the workspace menu to move it there.

- Deleting a scratch thread leaves its folder on disk.
- Git branch, worktree, and diff controls are hidden (and scratch threads are unavailable if your T3 data directory itself is inside a Git repo).
- Choose **Turn into project** from the thread menu to promote the folder into a real project in place, then **Initialize Git** if needed.

### Start in the background and multi-model runs

- **Background start**: Press `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) in a new thread to submit it and immediately open another draft with the same workspace mode and base branch.
- **Send and go to next**: Press the same shortcut in an existing idle thread to send and open the next thread in the list. After the last thread, it opens a new thread. If your send shortcut already requires `Cmd/Ctrl+Enter`, add `Shift`.
- **Same prompt, multiple models** (Git projects): `Shift`-click models in a new thread's model picker to select several. Sending starts a separate thread and worktree for each model.

## Move a thread within its workspace

Choose **Move to project…** from an idle thread's menu or the command palette. The thread keeps its conversation and link. The next message runs in the destination project folder. Files stay in the folder where you left them.

If a turn fails because its workspace folder is missing, T3 Coder pauses sending and shows recovery options at the end of the conversation. If you restore the folder yourself, use **Check again** to re-enable sending.

- **Change project folder** opens the folder picker in the thread's workspace. Threads that use the project folder pick up the new path. For a thread in a missing worktree, **Choose folder** changes that thread's workspace.
- **Continue without project** moves only this thread to an empty folder managed by T3 Coder. Use **Move to project…** when you want to attach it to a project again.

## Sidebar layout and organization

- **Resize or hide**: Drag the sidebar's right edge past its minimum width to hide it; hover the left window edge and click or drag the handle to bring it back.
- **Drop files onto a thread**: Drag files from your computer onto any thread row to open it and attach them to its composer (see [Images and files](./composer.md#images-and-files) for limits).
- **Pin and reorder**: Pin a thread from its menu, or drag threads between **Pinned**, **Active**, and **Settled** (or drag out of **Snoozed** to wake). **Move up** and **Move down** are also in the thread menu. The workspace saves the order, so it survives a refresh and appears in your other browsers.
- **Undo**: Unpinning, settling, snoozing, archiving, or discarding a draft shows a 5-second **Undo** toast (`mod+z`).
- **Titles**: Choose **Regenerate title** from a thread's menu, or customize title style in **Settings → Threads → Text generation → Thread title instructions** (global or per-project). Agents can use T3 Coder's thread tools to rename a thread, regenerate its title, or link and unlink a merge request; the workspace applies these changes, so they appear without the originating browser staying open.

### Working section (beta)

Enabled by default (**Settings → General → Working section**, per browser). Unpinned threads that are actively running—or waiting on subagents, watched merge requests, or monitors—collapse into a **Working** section below Active, and return to the top of Active when they finish, fail, or need input.

On web and desktop, drag a thread in **Active** to change its position. When a thread returns from **Working**, it goes to the top of **Active**. The other threads keep their order.

### Group threads by project (beta)

Enable **Settings → Labs → Boring sidebar (group by project)** (per browser) to group active threads into collapsible project folders. Pinned threads stay above; Snoozed and Settled stay below. In this mode, the Working section and active thread reordering are disabled (dragging a thread onto the composer still works).

## Settle, snooze, and archive

| Action      | When to use          | Effect                                                                                                                                         |
| ----------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Settle**  | Task is done for now | Moves to **Settled**; stays searchable; any new message reactivates it. Closes idle terminals (and stops actions with `stopOnSettle: true`).   |
| **Snooze**  | Defer until later    | Hides until wake time (thread keeps working in the background). Wakes early on approvals, questions, errors, or new messages.                  |
| **Archive** | Out of the way       | Leaves sidebar and search; lives in **Settings → Archive**. Refuses new messages (including from agents and scheduled tasks) until unarchived. |

> Tip: If a scheduled task targets a thread, settle it instead of archiving—archiving causes scheduled runs to fail.

### Settlement rules and hooks

- **Automatic settlement**: By default, workspaces settle threads after 7 days of inactivity or when their linked merge request merges/closes (the rules run in the workspace, even while your browser is closed). Active work, pending questions/approvals, and waited-on background work block auto-settlement. Configure rules in **Settings → Threads** (per workspace or **All workspaces**; disconnected workspaces keep their previous values), including **Keep threads with an MR**.
- **Per-thread override**: Open a thread's menu → **Auto-settle behavior → Never** to exempt a single thread.
- **Drag-to-settle**: Press and drag down/up from a thread's **Settle**, **Un-settle**, or **Wake** button to act on a contiguous range (`Esc` cancels).
- **Offline settle/snooze**: Queues locally (**Pending**) and syncs when the workspace reconnects; the workspace's state takes precedence if the thread changed in the meantime.
- **Worktree cleanup on settle**: Enable **Run in the thread's worktree when the thread settles** on a project action (or `"runOnSettle": true` in `t3.json`), e.g. `cargo clean`, to reclaim disk space automatically in worktree threads.

### Snooze options

Customize presets in **Settings → Threads → Snooze options** (durations like `3 hours` or times like `9:00 PM tomorrow`), or pick **Snooze → Custom…** for an exact date/time or duration. **Snooze → Indefinitely** keeps a thread snoozed until you wake it (it still wakes early on approvals, questions, errors, or new messages). Choose **Wake thread** to bring a thread back early.

## Link a merge request

The workspace automatically links the open GitLab merge request matching an unsettled thread's branch, even while your browser is closed. Right-click any merge request link in a thread and choose **Link to thread** or **Unlink from thread** to override it. Linked merge requests participate in auto-settlement.

## Find and reference work

- **Command palette** (`Cmd/Ctrl+K`): Searches threads across connected workspaces by title, branch, merge request, project, and message contents (use `"exact phrase"` for exact matches).
- **Copy reference**: Copies the linked merge request URL if one exists, otherwise a thread link that opens it in T3 Coder on this computer and pastes into any composer as a thread chip. Use **Copy → Thread** to force a thread link, or **Thread ID** for scripts.

## Usage limits, subagents, and thread details

- **Usage limits**: When a provider hits a rate/usage limit (**Limited**), press **Resume** in an empty composer after reset (or send a message). If the provider reports a reset time, choose **Resume at reset** or **Snooze until reset**—or enable defaults in **Settings → Threads** (**Resume after usage limits** / **Snooze until limits reset**). The workspace helper must be running when the reset arrives; it resumes overdue continuations after it restarts.
- **Subagents**: Follow delegated work from the conversation card or **Agents**. Stopping a parent thread also stops its delegated subagents. Subagents started internally by the provider are read-only; message the parent thread instead.
- **Running dev servers**: The thread details card lists local servers started in the workspace by the thread's terminals or Claude agent, with their ports. Select one to forward it to `127.0.0.1` on this computer and open it in a new tab; the forward is saved under **Settings → Environments → Port forwarding** and uses the same port when it is free, otherwise the next free one. **Stop forwarding** removes the forward; **Stop** ends the server's job.
- **Customize thread details**: Right-click the thread details card or open **Settings → Appearance → Thread details** to show/hide rows. Turn on **Context window** there to show the thread's context use against the model's limit.

## Open a thread beside the one you are in

Subagents and side chats open as a tab in the right panel by default so your main thread stays visible.

- Hold `Cmd`/`Ctrl` while clicking (or middle-click) to open in the main view instead.
- Change the default in **Settings → Chat → Open subagents and side chats in**.
- From a right-panel tab, choose **Open in main view** to promote it.

## Side chats

Ask a quick side question about a thread without polluting its history. A side chat starts with the parent thread's context, folder, model, and permissions while the parent keeps working.

- **Start**: Send `/side <question>` or `/btw <question>`, or choose **Side chat** from the right panel's **+** menu.
- **Find later**: Listed under **Side chats** in thread details; hidden from the main sidebar.
- **Bring results back**: Click **Add to chat** in the side chat, or `@`-mention its title in the parent composer.
- **Lifecycle**: Closing an unused side chat deletes it. Deleting or archiving the parent thread deletes or archives its side chats.
