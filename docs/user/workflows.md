# Workflows

Workflows (Labs) are durable TypeScript scripts that chain agents, code steps, schedules, GitLab issue and merge request triggers, and human approvals into multi-stage runs that survive restarts. Each completed step is checkpointed so restarts resume where they left off. Workflows run in the workspace: their files, runs, and state stay in the workspace's T3 home.

Use a **scheduled task** for a single prompt on a timer; use a **workflow** for multi-stage pipelines (e.g., triage → fix → approval → release).

## Enable workflows

Turn on **Settings → Labs → Workflows** for the workspace that will run them (or set `"workflowsEnabled": true` in `userdata/settings.json` in the workspace's T3 home, `~/.t3-coder` by default). While off, nothing in the workflows folder runs and an agent's workflow tool says how to turn it on; existing runs pause and resume when re-enabled.

## Create a workflow

Place `.ts` files in `~/.t3-coder/workflows/` in the workspace (or the path in `T3CODE_WORKFLOWS`). The workspace helper watches the folder and hot-reloads valid edits.

- **Directly**: Edit files in `~/.t3-coder/workflows/` or use **Definitions** on the Workflows page (**Open workflows** in the command palette).
- **With an agent**: Describe what you want to an agent in a thread in the workspace and point it at this page.

Example (`~/.t3-coder/workflows/release.ts`):

```ts
const { workflow, step, ask, stop, title } = T3;

export default workflow(
  "release",
  { version: 1, payload: Schema.Struct({ name: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* title(`Release ${payload.name}`);
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("3 fixes"));
    const answer = yield* ask("ship", {
      title: `Ship ${payload.name}? ${notes}`,
      choices: ["Ship", "Hold"],
    });
    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");
    return { shipped: payload.name };
  }),
);
```

Ask an agent to start it ("start the release workflow with name v1.4"), then answer its question in the app.

- `T3`, `Effect`, `Schema`, and `Option` are globals—no imports needed.
- Filenames may use letters, digits, `-`, `_`, and `.`. Dot-files and subfolders are ignored (put shared helpers in a subfolder; edits to them reload the workflows that import them).
- **Versioning**: Keep older workflow versions defined while they have unfinished runs; bump `version` to deploy new steps alongside active runs.

## Wait for delegated work

If a later step needs the result of delegated work, give `T3.agent` a `returns` schema. In the `brief`, tell the agent to end its turn while it waits and call `t3_submit_output` when the result arrives.

Choose a `quiet` period longer than the expected wait. With `quiet: "20 minutes"`, the workflow can prompt the agent for a missing result after its thread has been idle for 20 minutes, even if a delegated task is still running. The `timeout: "45 minutes"` timer starts after the first turn launches and includes the wait for the result and any corrections.

Without `quiet`, the workflow asks for a missing result as soon as the turn ends. Without `returns`, the step ignores `quiet` and returns the agent's last message when the first turn completes. If the agent sends no text, T3 Coder supplies `Child task completed without an assistant result.` in the workflow's own workspace or an empty string in a linked workspace.

## The workflow tool

There is no `t3` command line in T3 Coder. Agents in the workspace's threads drive workflows with the `t3_workflow` tool instead: `start` (with `workflow`, `input`, and an `idempotencyKey`), `list` (by `status`, `tag`, or `subject`), `read`, `questions` (by `kind`), `signal`, `withdraw`, `resume`, `cancel`, and `store`, `store_set`, and `store_delete`.

- The idempotency key deduplicates starts across retries and version bumps.
- `signal` answers an open question (with `runId` and `wait`) or wakes a channel wait (with `workflow` and `channel`; signals sent before a channel wait are buffered for 7 days by default).
- `withdraw` cancels an open question so `ask` returns `None`.
- `store`, `store_set`, and `store_delete` read and write shared state persisted between runs.

## Questions, tags, and subjects

- **Question kinds & tags**: Declare `asks: { kindKey: "Label" }` in workflow options and pass `kind` to `ask(...)` to filter open questions under **Needs you** (and the workflow tool's `questions` action with a `kind`). Use `tags([...])` to label runs for filtering.
- **Rich choices & links**: Pass `links: [{ label, url }]` and choice objects `{ value, description, requireReason }` to require an explanation before answering. Answers record `answeredAt`.
- **Subjects**: Call `subject(issueOrMergeRequestOrThreadOrUrl)` (or pass `{ subject }` to `start(...)`) to display and link the target item in run lists, issue and merge request views, and the workflow tool's `list` with a `subject`. An issue or merge request view, and `list` with a `subject`, also show the runs that opened or touched that item, not only the run it is the subject of.

## Concurrency limits

- **Whole-workflow cap**: Set `concurrency: 4` in workflow options.
- **Step pools**: Wrap a section in `within("builders", { limit: 4 }, ...)` (`limit: 1` acts as a lock) to cap runs inside it across the whole workspace. Waiting runs show as **Queued** in FIFO order; resumed runs re-acquire their pools first.
- Avoid nesting `within` on the same pool name (or a workflow's own concurrency pool), and avoid holding a lock across `invoke` if the child needs the same pool. Step names starting with `@pool:` are reserved.

## Triggers

- **Schedules**: `every` runs on an interval; `daily` runs at a local time of day (skipped if missed by >10 minutes while the workspace is disconnected).
- **Webhooks**: T3 Coder serves no webhook route, so a webhook trigger never starts a run. A workflow that declares one still loads.
- **GitLab issues & merge requests**: Triggers automatically on new GitLab issues or merge requests through the project's GitLab access in the workspace (polled ~every minute; only items opened after the workflow first loads).

## Follow runs, agent threads, and failures

Open **Open workflows** from the command palette. **Needs you** lists the questions waiting on you and moves to the next one once you answer; **All runs** lists recent runs, along with any older ones that still need you. Either way, pick a run to answer its question right there (press a number, then Enter), open its linked issue or merge request with L, read its steps and agent threads, or resume or cancel it. J and K move through the list.

- **Agent steps**: Each `agent` step runs in a regular thread (hidden from sidebar lists) that you can open live from the run. Supports custom `workspace`, `runtimeMode`, `interactionMode`, `title`, typed `returns`, and projects in a [linked workspace](./workspaces.md#linked-workspaces) (its thread opens from the run only while T3 Coder is connected to that workspace).
- **Retries & pausing**: Failed code steps auto-retry after 5, 20, and 80 minutes (or immediately on **Resume**). Failed or timed-out agent steps pause for manual resume (offline-start failures auto-retry). Cancelling stops active agent turns and child runs permanently.
- **Skipped runs**: Up to 500 skipped top-level runs are kept per workflow (configurable via **Settings → Labs → Skipped runs kept** or `"workflowSkippedRunsKept"` in `settings.json`).
- **Connection requirement**: Runs live in the workspace that started them and only advance while T3 Coder is connected to it; keep it connected for schedules you cannot miss.
