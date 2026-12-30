# Workflows

For one prompt use a [scheduled task](./project-settings.md#scheduled-tasks). Workflows (Labs) run TypeScript in the workspace and save completed steps across restarts. They can chain agents, code steps, schedules, GitLab triggers and questions for you. Only install workflows you trust.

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

Give `T3.agent` a `returns` schema and ask the agent to call `t3_submit_output` when the result arrives. Otherwise the first turn's last message ends the step. Set `quiet` longer than the expected wait to avoid early reminders. Include waiting and corrections in `timeout`.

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

## Follow runs and answer questions

Runs only advance while T3 Coder is connected to their workspace, so keep it connected for schedules you cannot miss. In the command palette choose **Open workflows → Needs you**. Select the run, press a choice number and Enter. J and K move through the list, and L opens the run's linked issue or merge request. **All runs** shows steps, agent threads and failures.

Failed code steps retry after 5, 20 and 80 minutes. Choose **Resume** to retry now or restart a failed agent step. Cancel permanently stops active turns and child runs. Agent steps can also run in a [linked workspace](./workspaces.md#linked-workspaces); such a thread opens from the run only while T3 Coder is connected to that workspace.

Each workflow keeps up to 500 skipped top-level runs. Change it with `"workflowSkippedRunsKept"` in `settings.json`.
