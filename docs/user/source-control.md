# Source control

Source control in T3 Coder runs inside the Coder workspace. Repository operations use workspace
Git, and hosted source-control operations use the workspace-installed GitLab CLI (`glab`). The
browser and local gateway never receive GitLab credentials.

## What you can do

- **Status and diffs** — see what changed in the working tree and review per-turn diffs of Claude's
  work as it happens.
- **Branches** — create, switch, and manage branches from the branch toolbar.
- **Worktrees** — run threads in their own worktree so parallel lines of work stay isolated.
- **Commits** — stage and commit from the panel.
- **Sync and publishing** — fetch, pull, push, clone, add remotes, and publish repositories without
  moving Git execution out of the workspace.
- **GitLab merge requests** — create, check out, review, comment on, update, merge, close, reopen,
  revert a merged merge request, resolve overview threads from the Summary and Timeline tabs, and
  manage reviewers from the merge-request views.
- **Checkpoints** — every turn gets a checkpoint you can compare against and restore to.

## Worktrees

The branch toolbar chooses where a thread's work lands, including a dedicated worktree. Use a
worktree whenever you are running Claude unattended — under
[Full access](./permission-modes.md#choosing-a-mode), it is the sandbox that makes unattended work
safe. Threads started from inside another thread can reuse its worktree or get their own.

## Reviewing changes

The review panel in the right panel shows the diff for the current turn and for the thread as a
whole. Reviews are built for large changes: big files stay usable, and a file that is too large to
render shows a clear notice instead of an error. File contents load as you expand context and stay
cached while you keep reading.

In the source picker choose **Turn changes** for one turn, **Uncommitted** for working-tree changes,
**Changes** for a comparison against the base branch, or **Commits**. `mod+f` inside a diff searches
its loaded files.

Use the file-tree toggle in a thread's **Diff** panel or a merge request's **Code** tab to browse
changed files as folders and jump directly to a file. T3 Coder remembers the toggle setting.

A turn's changed files and diff show only the turn's own work. When a turn pulls, merges, or
rebases, the files Git brought in are left out. A file stays in the list when the turn edited it,
committed it, or fixed a conflict in it. Use the branch comparison to review everything that changed
against your base branch. Restore still returns the complete saved workspace.

In a [project with several repositories](multi-repo-projects.md),
the Diff pane shows every repository the turn changed. Use the repository picker next to the source picker to narrow the diff to one of
them. Paths in the diff start at the thread's folder, so the same file name in two repositories
stays apart. This works when the project folder itself is not a Git repository; the branch
comparison and uncommitted changes read one repository at a time, chosen from the same picker.

The thread details panel lists each repository the thread has changed, most recent first, with its
branch and uncommitted changes. Expand one to commit, push, or open a merge request in that
repository; a merge request opened there, or already open for its branch when a turn ends, is
linked to the thread. **Other repositories...** adds any other repository of the project to the list
until you reload. In a worktree thread of a project with several repositories it adds a worktree of
that repository to the thread instead; see [Worktree threads](multi-repo-projects.md#worktree-threads).
A worktree thread of a single repository does not offer it.

You can comment on diff lines. Comments annotate the review and can be sent back to Claude as
part of your next message, which makes "fix this spot" conversations precise.

Open the Diff pane source picker and choose **Commits** to review one local commit at a time. The
list shows the newest 100 commits in the branch comparison. A merge commit shows its changes against
its first parent.

A commit link from GitLab opens in the Diff pane when the thread's repository has that commit
locally, on any branch. Otherwise T3 Coder shows an **Open link** button that opens the commit in
your browser. Command/Ctrl+Click always opens the link in your browser. Commit links follow
the **Open merge requests in T3 Coder** setting in **Settings → Diffs**.

### Workspace files

Open a file from a diff, an agent's link, or the [Files panel](./files-and-search.md). A file link in
the chat opens in a dialog; **Open in panel** keeps the file beside the conversation. Change the
default in **Settings → Chat → Open file links in**. Edits save on their own, and files outside the
workspace are read-only. Select lines in a file to comment on them, as in a diff.

## Show Git actions

T3 Coder hides **Git actions** by default. To show the row, turn on **Git actions** in the thread
details card's right-click menu or in **Settings → Appearance → Thread details**.

Select **Cancel** during **Push** or **Commit & push** to stop the action. This keeps any completed
commits and won't undo a push the remote already accepted.

## Automatic project pull

Turn on **Automatically pull** in [Project settings](./project-settings.md) to keep a project's
default-branch checkout current inside its Coder workspace. T3 Coder checks when the workspace
helper starts and during background source-control refreshes. It uses the branch's configured
upstream and performs only a fast-forward pull when the checkout has no working-tree changes,
untracked files, or local commits.

The pull is skipped if the checkout is on another branch, has no upstream, or contains local work.
Pull failures do not prevent the helper from starting.

## Checkpoints

Each turn records a checkpoint of the repository state. Open a checkpoint to see what that turn
changed — including diffs against earlier checkpoints — and restore to roll the repository back to
that point. Checkpoints are the local, workspace-side safety net; nothing is pushed anywhere.

## GitLab access

Run `glab auth login` in the workspace. On GitLab 17.4 and later the workspace helper uses
your `glab` login to load images and videos uploaded to private merge requests over HTTPS.
Older GitLab versions may show those uploads as unavailable. Credentials stay in the workspace.

GitLab write actions run directly. If workspace policy or
GitLab rejects one, that action fails with an error. Raw `glab` output is never sent to the
browser. T3 Coder does not register GitHub, Bitbucket, Azure DevOps, or another hosted provider.

Background fetches and **Start from origin** never prompt, so T3 Coder clears `GIT_ASKPASS` for
them. If they cannot authenticate but `git fetch` works in a terminal, and your askpass helper never
opens a dialog or waits for input, set `T3CODE_GIT_PRESERVE_ASKPASS=1` in the workspace's login
environment and reconnect.

## Merge-request list

The **Merge requests** page can keep several merge requests open as right-panel tabs. Authored work
appears before review requests. The default ordering ranks merge-ready work first within each
group, with explicit alternatives for update time, creation time, and change size. Filter loaded
results by author or labels. The list's controls, including sort order, filters, search text,
authors, labels, and repository/workspace scope, are remembered in the browser.
See label, check, and change-size context on each row. Opening a row seeds the detail panel from
list data immediately while the full GitLab detail loads.
Command-click (Control-click on Windows and Linux) a merge request number to open it on GitLab
instead of inside T3 Coder.

A merge or review applies to the commits you opened the merge request on. When someone pushes
meanwhile, the detail panel offers **Load new commits**; until you do, a merge or review is refused
and your review draft is kept. Merging from a thread's merge request row, or from the list, lands
the head that row had when you confirmed.

Save a filter setup with **Views → Save current view** on the Merge requests page. For example,
choose **Reviewing** and save it as "MRs Requesting My Review". Choose a saved view to restore its
search, filters, sort order, and workspace/project scope. After changing filters, use **Update saved
view** to keep the changes, or save another view. You can also rename or delete views from the same
menu. Saved views stay in the browser where you created them and do not sync across devices.

A link to part of a merge request opens that part: a comment or review is marked in the activity, a
changed-line link opens the file at those lines, a pipelines link opens the checks, and a commit link
opens that commit's changes. Hovering a comment or commit link previews it.

Choose how commit messages and merge request titles and descriptions are written in
**Settings → Source control & issues → Commits & merge requests**. **Repository conventions** uses the
project's instructions and recent commit subjects. **Custom instructions** applies your own
instructions to commits and merge requests.

## Linked merge requests

A thread can hold several GitLab merge requests. Use **Link merge request to thread** in the command
palette or the **Linked items** panel. Enter a merge-request URL or a number for the
thread's own repository. A URL may name another repository on a GitLab host already identified by
workspace project metadata. Creating a merge request from the thread's Git actions links it automatically.

A sidebar MR badge shows the review number for one linked MR, a count for multiple unrelated MRs,
or the layer count for a branch chain. Clicking a badge with more than one review opens the **Linked items** panel.

The **Linked items** panel lists the linked reviews and groups related branches. Its row menu can
unlink a review. The review header's **Link to thread** action links it to another active thread;
the linked-thread count opens a search that includes archived threads. Sidebar and command-palette
search also match linked review numbers, repositories, and titles.

When an MR is open beside a thread, a layer indicator appears if its linked MRs form a branch
chain. Open it to see the stack's MR titles, statuses, and source/target branches, then select a
layer to open that review. The base branch appears below the list. These relationships are inferred
from MRs already linked to this thread, within the same GitLab host and repository; the menu does
not discover unlinked MRs or offer stack merge/rebase actions. Ambiguous reused head branches are
not treated as a known parent.

The workspace refreshes link status even while the browser is disconnected. Settling a thread
refreshes its open and closed reviews once; after that they stop refreshing until you unsettle it.
Open or unsynced links keep a thread active; automatic settlement can proceed once every linked review is terminal, subject
to the workspace's settlement settings. GitHub-native stack merge and rebase actions are not supported.

Press Command-Enter (Control-Enter on Windows) to save an edited review description or comment.
Where you can edit a description, you can also tick its checkboxes from the Summary tab.
Recent review summaries are cached in the workspace across helper restarts. Review contents and
linked-review panel state remain in browser memory while displayed.

### Agent-managed links

Agents can link their merge requests with the `link_pull_request` tool, and list or unlink them
with `list_thread_pull_requests` and `unlink_pull_request`. An MR an agent creates with
`glab mr create` is linked to the thread automatically. Plan mode allows listing only.
For a custom review URL, give the agent the full URL, repository path, and numeric merge-request ID.
Without a supported hosting integration, the link is saved but its status cannot be tracked.

Agents can also read, open, update, reply on, and merge merge requests in the thread's repository
through T3 Coder's own tools, which use the workspace's `glab` login as the Merge requests page
does. An agent merges only the commit it last read: if someone pushed since, the merge is refused.
While the pipeline of a watched merge request runs, T3 Coder also checks it every 30 seconds.
Watching wakes the agent when a check fails, required checks pass, someone else comments or reviews,
a conflict appears, or the merge request merges or closes.

No MCP setup is needed: Codex, Claude, GitHub Copilot, Pi, and Kilo Code run T3 tools through a workspace command that T3 supplies
to each provider session and removes when the session stops. URLs must identify a GitLab host
known to workspace project metadata, including when linking an MR from another repository.

## Worktree setup progress

Starting a thread in a new worktree shows fetch, checkout, submodule, setup-script, and agent
stages. Checkout percentages come from Git when it reports them. Setup scripts show recent output
and a link to their terminal; the first turn waits for script completion. Script failures remain
visible while the thread continues so you can diagnose the checkout.

**Cancel** stops setup, closes its script terminal, and removes the worktree and thread created by
that attempt. The prompt returns to the draft. **Use project checkout** cancels setup and resends
from the project's checkout inside the same Coder workspace. Cancellation is unavailable once the
agent turn is dispatched.

A folder without a Git repository or resolvable base commit uses the project checkout. When
starting from origin, the helper fetches origin and uses its branch when available, otherwise it
uses the local base branch. Submodules are initialized from cached or local sources; unavailable
submodules produce a warning.

## Diff display and comments

**Settings → Diffs → Default diff file state** chooses whether files start expanded or
collapsed in review diffs and a merge request's Code tab. Files start expanded by default; you can
still toggle individual files or all files in the toolbar. The same page sets the layout (unified or
split), colorblind-friendly colors, whitespace handling, and whether merge requests and their panels
open in T3 Coder.

The merge-request comment button floats at the bottom right across its tabs. Where GitLab grants
the required permissions, it also offers **Close with comment** or **Reopen with comment**. If the
comment posts but GitLab refuses the state change, the comment remains posted and T3 reports the
failed action.

## Reviewer updates

After GitLab accepts a reviewer change, the reviewer picker, summary, and activity view update
together. Completed reviews remain visible when their authors are no longer requested reviewers.
If the selected reviewer is missing from the loaded candidates, those views refresh from GitLab.
Labels can be displayed and used to filter requests; GitLab label editing is not available here.

## Clone progress and viewed files

Cloning a GitLab repository opens the project while the workspace clone continues in the
background. Its new-thread banner shows progress. You can cancel or retry a failed clone there;
messages wait until cloning succeeds. Removing a failed project is also available from the banner.
When GitLab refuses the workspace's SSH key, T3 Coder clones over HTTPS with Git's credentials for
that host instead, and the project's remote uses the HTTPS URL.

GitLab is listed in **Add Project** and **Publish Repository** while its switch under
**Settings → Source control & issues** is on, which it is until you turn it off.

To lay clones out like [ghq](https://github.com/x-motemen/ghq), turn on **Clone into host folders**
under **Settings → Threads**. Clones then default to `<host>/<owner>/<repo>` under **Add project
starts in**, so set that to `~/ghq` to share ghq's folders. You can still change the destination
before cloning.

Mark files **Viewed** in a merge request's Code tab to track your review. Marks are saved in the
Coder workspace and shared by connected clients. A later push marks changed files as stale so
you can review them again. GitLab authentication continues to use the workspace's `glab` CLI.

## Review guides

Review guides are in beta. Turn on **Review guides** in Settings → Source control & issues to add the
**Guide** tab to merge requests in that workspace.

The **Guide** tab gives you a tour of a merge request without reading it line by line: stops
through the change in reading order. Each stop points at the lines worth reading, and a stop marked
**Look closely** has a call only a maintainer can make. Mechanical changes such as renames and
snapshots are grouped at the end, and every changed file appears somewhere on the tour.
Conversations already resolved in review are left out. For a merge request in a stack, the guide
covers that layer only, and may point out what a lower layer introduced or what a higher one uses.

Choose **Write guide** to have the review guide model from Settings → Source control & issues read the
change in a temporary checkout in the workspace; without one set, the source control writer model
is used, or Codex or Claude Code if that model is another agent's. Nothing in the checkout is changed, and a large merge request takes a few minutes; you can
go elsewhere in the app, and you are told when the guide is ready. Claude Code and Codex can write
guides. Claude Code writes them with your user settings, but tool approvals in those settings do
not apply: it reads files and runs `git diff`, `git log` and `git show`, nothing else. Pi
and Kilo Code cannot, because they have no read-only mode to read the checkout with. The guide is kept in the workspace for everyone using it. To write it again, for example after a push or after changing
the model or instructions, choose **Rewrite guide** from the merge request's **⋯** menu.

While reading a stop, select lines in an excerpt to add a comment to your review or ask an agent
about them; comments wait with the ones from the **Code** tab until you send the review. Choose a
suggested question, or **Ask about this stop**, to open a thread that already knows which stop you
are on. **Finish review** on the last stop opens the review with everything you collected.

Agents can write guides too: ask one to prepare guides for a set of merge requests, and it starts
them for you. Each is read through the project whose checkout has that repository.

To shape guides to your taste, write **Review guide instructions** in Settings → Source control & issues,
such as what to show first or what to skip; projects can override them. They change emphasis and
ordering, not the guide's layout or which files it covers.

## Issues

The Issues page lists the issues of every project whose remote is on GitLab, grouped per tracker
account. Issues are read and written with the workspace's `glab` login, as merge requests are. Open
the page from the sidebar's utility row or with **Open issues** in the command palette. Filter by
open or closed, by your involvement (assigned, opened by you, mentioning you), and by label and
assignee, and sort the list. Under **Projects**, uncheck the projects you do not want to see; the
list remembers them, and a project you add later shows. The search box asks GitLab itself. Press **Load more** at the end of a
group to read further back. The **Views** menu saves and restores a search, filter, and sort setup,
as it does for merge requests.

Select an issue to open it beside the list: description, comments, state changes, linked merge
requests, labels, assignees, and reactions. Linked merge requests open in the same panel. You can
comment, edit the title and description, change labels and assignees, react, and close or reopen
when GitLab and your account allow it. An issue read through a project that does not own its
repository is shown read-only.

An issue can be kept with a thread the way a merge request can: open it beside the thread (issue
links in the conversation open there) and use **Link to this thread** in its header; **Unlink**
undoes it. Click the issue badge in the thread sidebar to see its issues and merge requests in
**Linked items**. Select an issue there to open it beside the thread. Agents link the issues they
work on with the `link_issue` tool.

T3 Coder lists only GitLab issues; other issue trackers, such as Linear or Jira, are not available.
