# Working with threads

Use a separate thread for each task. Choose **New worktree** when a task needs its own Git branch and working directory; threads sharing a checkout share its branch, so T3 Coder blocks branch switches while one is running.

## Filter the thread list

Open **Projects** beside Search. If you have multiple environments, expand **All environments** and uncheck the ones you want to hide. This also hides their drafts and search results. Check **All environments** to show everything again.

The app remembers your choices on this device. New environments appear by default. If you hide the last environment that contains your selected project, the filter switches to **All projects**. If you uncheck every environment, the app remembers the project and restores it when you select an environment that contains it.

## Start a thread

- **New thread** opens the project picker when you have multiple open projects (unless the sidebar is filtered to one project). `Shift`-click to start in the current project. To reuse an existing worktree, choose **New thread in this worktree** from the branch toolbar.
- When you change a new thread's project, T3 Coder stays in the current workspace if that project exists there; otherwise it selects a workspace that has it.
- **Defaults**: New threads inherit your last mode. See [how T3 Coder chooses the model](composer.md#model-defaults).

### Start without a project

Threads don't require a project. Pick **No project** (or press `mod+alt+n`) to start a scratch thread in `~/.t3-coder/scratch/<date>-<slug>-<id>` in your current workspace; before sending, pick another workspace from the workspace menu to move it there.

- Deleting a scratch thread leaves its folder on disk.
- Git branch, worktree, and diff controls are hidden (and scratch threads are unavailable if your T3 data directory itself is inside a Git repo).
- Choose **Turn into project** from the thread menu to make the folder a project in place. To start a repository, choose **Initialize Git** in [Git actions](./source-control.md#show-git-actions).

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

Enabled by default (**Settings → General → Working section**, per browser). Unpinned threads that are actively running—or waiting on subagents, watched merge requests, or monitors—collapse into a **Working** section below Active, and return to the top of Active when they finish, fail, or need input. Threads in a group (beta) stay with their group in Active or Pinned.

Drag a thread in **Active** to change its position. When a thread returns from **Working**, it goes to the top of **Active**. The other threads keep their order.

### Thread groups (beta)

Enable **Settings → Labs → Thread groups** for each workspace. The setting belongs to the workspace, so every browser follows it. A group keeps threads with a shared goal together in the sidebar. Its threads can be in different projects and in different workspaces.

**Add to group** and **Move to group** hide a group once all its threads are settled. Reopen a thread to list the group again. Typing a listed group's name joins it. Typing a settled group's name creates a separate group.

- **Add threads**: Open a thread's sidebar menu and choose **Add to group…**. When the menu has more organize actions, it is under **Organize**. In the dialog, pick a group, or type a name and click **Create group**. **Remove from group** takes a thread out.
- **Add several threads**: Select the threads and right-click one of them. Choose **Add to group**, then pick a group or **New group…**. When there is no group to join, **Add to group…** opens the same dialog. In both menus, **Add** becomes **Move** when the thread, or any selected thread, is already in a group.
- **Start a thread in a group**: Choose **New thread in group** in the group's **⋯** menu. It opens a draft that joins the group when you send it. When the group's threads are in more than one project or in more than one workspace, pick where the thread starts. The draft is separate from the project's normal new-thread draft.
- **Drag**: In **Pinned** and **Active**, drop a thread on a group's heading or between its threads to add it. Drag a thread out of the group to remove it. Drag the heading to move the whole group. In **Active**, groups list above ungrouped threads.
- **Threads an agent starts**: When a thread starts another thread, the new thread joins its group. If the first thread has no group, both join a new group named after it. This also applies to a thread started in a linked workspace when both workspaces have the setting on. A fork joins the group of the thread you forked, and a thread with no group joins a new group with its first fork. Subagents, side chats, delegated tasks, and workflow steps do not join groups, and a thread one of them starts gets no new group. A thread you take out of a group stays out. If you take the first thread out, the next thread it starts joins a new group with it.
- **Ask an agent**: Agents can read each thread's group and add or remove threads, in this workspace and in linked workspaces. Ask one to organize your threads, or schedule a task that keeps them organized. Agents can also choose an icon for a group.
- **What each row shows**: Grouped rows follow your sidebar row settings and show the provider icon without the model name.
- **Act on the group**: Right-click the group's heading or open its **⋯** menu. It ungroups the group's threads, or opens **Edit group** to change its name and icon. Pin, settle, reopen, snooze, and wake act on the threads under that heading. **Unpin group** in **Pinned** unpins every pinned thread in the group, also threads in other projects and snoozed threads. Snoozed threads stay snoozed. A group with threads in more than one section has a heading in each. Each thread still has its own menu and hover controls. **Settled** lists a large group one page at a time: a count such as **10+** means more of the group's settled threads are below **Show more**.
- **Collapse a group**: Click its heading. Groups in **Snoozed** and **Settled** start collapsed. A collapsed group shows its most urgent thread status in place of the count. Working and waiting threads take priority over unread results. The thread you have open stays visible. Each browser remembers which groups you opened or closed.
- **Order**: A group stays in place while its threads run, ask for input, or finish, also with the **Working** section on. The first thread in the group lists first, and new threads join below the others. Snoozed and settled threads stay in their sections.
- **Snoozed groups**: A thread you add to a group whose open threads in that workspace are all snoozed is snoozed with them, until the latest wake time set when it joins. Settled and archived threads do not count, and a thread that waits on you stays awake.

While the setting is off for a workspace, its threads list as normal threads, and its agents cannot see or change groups. The threads keep their groups, which show again when you turn the setting on. A group with threads in several workspaces shows only the threads from workspaces that have it on.

Threads in a workspace with an older T3 Coder helper cannot join a group until you update it. Rename and ungroup do not reach archived threads, or older settled threads this browser has not loaded.

### Group threads by project (beta)

Enable **Settings → Labs → Boring sidebar (group by project)** (per browser) to group active threads into collapsible project folders. Pinned threads stay above; Snoozed and Settled stay below. In this mode, the Working section and active thread reordering are disabled (dragging a thread onto the composer still works). Drop a thread on another project's folder to open **Move to project…** with that project first.

Set **Settings → General → Project order** to **Manual**, then drag a project heading onto another heading to move the folder and its threads. Pinned projects stay above unpinned projects.

## Settle, snooze, and archive

| Action      | When to use          | Effect                                                                                                                                         |
| ----------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Settle**  | Task is done for now | Moves to **Settled**; stays searchable; any new message reactivates it. Closes idle terminals (and stops actions with `stopOnSettle: true`).   |
| **Snooze**  | Defer until later    | Hides until wake time (thread keeps working in the background). Wakes early on approvals, questions, errors, or new messages.                  |
| **Archive** | Out of the way       | Leaves sidebar and search; lives in **Settings → Archive**. Refuses new messages (including from agents and scheduled tasks) until unarchived. |

> Tip: If a scheduled task targets a thread, settle it instead of archiving—archiving causes scheduled runs to fail.

### Settlement rules and hooks

- **Automatic settlement**: By default, workspaces settle threads after 7 days of inactivity or when [their merge request](#link-a-merge-request) merges or closes (the rules run in the workspace, even while your browser is closed). Active work, pending questions/approvals, and waited-on background work block auto-settlement. Configure rules in **Settings → Threads** (per workspace or **All workspaces**; disconnected workspaces keep their previous values), including **Keep threads with an MR**. When an agent merges an MR or is woken by its merge or close, it can keep the thread open if work or a question for you is left.
- **Per-thread override**: Click the thread's title above the chat → **Auto-settle behavior → Never** to exempt a single thread.
- **Drag-to-settle**: Press and drag down/up from a thread's **Settle**, **Un-settle**, or **Wake** button to act on a contiguous range (`Esc` cancels).
- **Offline settle/snooze**: Queues locally (**Pending**) and syncs when the workspace reconnects; the workspace's state takes precedence if the thread changed in the meantime.
- **Worktree cleanup on settle**: Enable **Run in the thread's worktree when the thread settles** on a project action (or `"runOnSettle": true` in `t3.json`), e.g. `cargo clean`, to reclaim disk space automatically in worktree threads.

### Snooze options

Customize presets in **Settings → Threads → Snooze options** (durations like `3 hours` or times like `9:00 PM tomorrow`), or pick **Snooze → Custom…** for an exact date/time or duration. **Snooze → Indefinitely** keeps a thread snoozed until you wake it (it still wakes early on approvals, questions, errors, or new messages). Choose **Wake thread** to bring a thread back early.

## Link a merge request

The workspace automatically links the open GitLab merge request matching an unsettled thread's branch, even while your browser is closed. Right-click any merge request link in a thread and choose **Link to thread** or **Unlink from thread** to override it.

Merging or closing a merge request can settle the thread if you opened it there, checked it out there, or linked it yourself. This also applies to other merge requests in the same stack. While any linked merge request is open, merging or closing another one cannot settle the thread.

An agent can also designate a merge request for review when it launches a dedicated thread. That merge request can settle the review thread even in a separate worktree. A fork keeps the link but loses the review designation. Asking for a review in an existing thread or having the agent link a merge request for context doesn’t give it that designation.

## Find and reference work

- **Command palette** (`Cmd/Ctrl+K`): Searches threads across connected workspaces by title, branch, merge request, project, and message contents (use `"exact phrase"` for exact matches).
- **Copy reference**: Copies the linked merge request URL if one exists, otherwise a thread link that opens it in T3 Coder on this computer and pastes into any composer as a thread chip. Use **Copy link** in the thread menu to force a thread link, or **Copy other → Thread ID** for scripts.

## Usage limits, subagents, and thread details

- **Usage limits**: When a provider hits a rate/usage limit (**Limited**), press **Resume** in an empty composer after reset (or send a message). If the provider reports a reset time, choose **Resume at reset** or **Snooze until reset**—or enable defaults in **Settings → Threads** (**Resume after usage limits** / **Snooze until limits reset**). The workspace helper must be running when the reset arrives; it resumes overdue continuations after it restarts. If the provider refuses a scheduled resume without giving a new reset time, T3 Coder retries after 2, 5, and 15 minutes. Choose **Cancel auto-resume** or stop the thread to cancel the next retry.
- **Subagents**: Follow delegated work in the conversation, with **Lineage**, or in the right panel's **Subagents** tab. With proactive panels enabled, the tab opens automatically when a new subagent starts. After you dismiss it, it stays closed until another subagent starts or you reopen it. Stopping a parent thread also stops its delegated subagents. Subagents started internally by the provider are read-only. Message the parent thread instead.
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
- **Ask about a passage**: Select text in an assistant message or an HTML preview in the chat and click **Ask in side chat**. A new side chat opens with the selection quoted in its composer. Nothing is sent until you send it, and the parent thread's draft stays as it is. The action shows once the thread's worktree is set up.
- Side chats stay in their original project. To continue in another project, choose **Fork from this response** under a reply, then move the new thread. **Context from** links back to the thread that supplied the side chat's context.
- **Find later**: Listed under **Side chats** in thread details; hidden from the main sidebar.
- **Bring results back**: Click **Add to chat** in the side chat, or `@`-mention its title in the parent composer.
- **Lifecycle**: Closing an unused side chat deletes it. Deleting or archiving the parent thread deletes or archives its side chats.
