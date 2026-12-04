# Workflows

A workflow is a TypeScript script that chains agents, plain code, schedules, issue and merge request events, and questions to you into one durable run that survives server restarts. Each step's result is saved when it succeeds, so restarts pick up where the run left off and failures do not lose earlier work. Workflows are an early feature: start runs from a trigger or by asking an agent, and follow them in the app. Workflows run in the workspace: their files, runs, and state stay in the workspace's T3 home.

For one prompt on a timer, use a scheduled task. Use a workflow when work has stages — such as triage, a fix, your approval, and a release.

## Turn on workflows

Workflows are a Labs feature, off by default. Turn on **Settings → Labs → Workflows** for the workspace that runs them, or set `"workflowsEnabled": true` in `userdata/settings.json` in the workspace's T3 home (`~/.t3-coder` by default). While off, nothing in the workflows folder runs and an agent's workflow tool says how to turn it on; runs are kept and continue once it is on again.

## Create a workflow

Workflow files live in `~/.t3-coder/workflows/` in the workspace (or wherever `T3CODE_WORKFLOWS` points — a folder or a single file). The server watches the folder and reloads changes without a restart.

- **Edit directly:** edit files in `~/.t3-coder/workflows/`, or use **Definitions** on the Workflows page. Before anything has run, open the page with **Open workflows** in the command palette.
- **Ask an agent:** describe what you want to an agent in a thread in the workspace and point it at this page.

A small workflow, saved as `~/.t3-coder/workflows/release.ts`:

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

Ask an agent to start it ("start the release workflow with name v1.4"), then answer its question in the app. `T3`, `Effect`, `Schema` and `Option` are provided; a workflow file imports nothing from T3 or Effect. Name files with letters, digits, `-`, `_` and `.`; other names are skipped with a warning.

Saving checks that the file loads, does not duplicate a workflow name and version, and does not remove a version with unfinished runs. A file that fails these checks keeps its last working version while the Workflows page (and the server log) shows why; other files are not affected. A change held back by unfinished runs goes in by itself once those runs end or are cancelled. Mistakes inside a workflow body surface when a run hits them and pauses. To change steps while runs are unfinished, add the new body under a higher `version` and keep the old one until those runs end.

Dot-files and subfolders are ignored. Keep shared helpers in a subfolder and reconnect the workspace after editing an imported file.

## Start and steer

There is no `t3` command line in T3 Coder. Agents in the workspace's threads drive workflows with the
`t3_workflow` tool instead: `start` (with `workflow`, `input`, and an `idempotencyKey`), `list` (by
`status`, `tag`, or `subject`), `read`, `questions` (by `kind`), `signal`, `withdraw`, `resume`,
`cancel`, and `store`, `store_set`, and `store_delete`.

Every start needs an idempotency key: starting twice with the same key returns the same run — even after a version bump — so retries do not duplicate work. A `signal` with `runId` and `wait` answers a question or wakes a run; with `workflow` and `channel` it wakes whichever run waits on that channel. A signal for a question that is no longer open is kept for a later wait rather than refused, so check `questions` first. Use `withdraw` when a question no longer needs an answer: its `ask` returns `None`, as on a timeout, and the run goes on; the step records who withdrew it and why. A workflow does the same from a step with `withdraw({ run, name, reason })`. Use `store` to read or change state kept between runs.

## Kinds of question and tags

A workflow that asks more than one kind of question can name the kinds, so you can answer one kind at a time. List them in the workflow's options with the label to show, and give each `ask` its `kind`:

```ts
const { workflow, ask, tags, Issue } = T3;

workflow(
  "triage",
  {
    version: 1,
    payload: Issue,
    asks: { feature: "Feature wanted?", intended: "Bug or intended?" },
  },
  Effect.fn(function* (issue) {
    yield* tags(["backlog"]);
    yield* ask("wanted", {
      kind: "feature",
      title: `Build ${issue.title}?`,
      choices: ["Yes", "No"],
    });
  }),
);
```

Under **Needs you**, a picker then shows each kind with how many questions of it are open, and **Other** for the rest; your pick is remembered in that browser. A question whose kind is not in the workflow's own `asks` is asked like any other and shows under **Other**, as do questions asked without a kind. The workflow tool's `questions` action with `kind: "feature"` lists the questions asked with exactly that kind.

## Choices, reasons and links

A choice can be plain text, or `{ value, description, requireReason }` to say what picking it does or to take it only with a reason. `links` puts what to look at before answering on the question:

```ts
yield *
  ask("wanted", {
    title: "Build this?",
    links: [{ label: "The request", url: issue.url }],
    choices: [
      { value: "Yes", description: "Work starts on it" },
      { value: "No", description: "It is closed with a note", requireReason: true },
    ],
  });
```

The app asks for the reason before it sends a choice that requires one, and the workflow tool's `signal` refuses that choice without a `reason`. Links open in your browser and are part of what the tool's `questions` action returns. The answer also records when it was given (`answeredAt`). What a signal's own value says for it is ignored; a signal sent before its question opens answers it at the time it was received. The run shows it on the question's step.

`tags([...])` labels a run for the workflow tool's `list` with `tag: "backlog"`, whether or not it waits on anyone.

## What a run is about

A run can name the one thing it is about with `subject(...)`: an issue or merge request a trigger or listing gave it, `{ threadId }`, or a web address. Calling it again replaces the subject, and `start(workflow, payload, { key, subject })` gives a new run one from the start. A project cannot be a subject, and an issue or merge request built by hand needs its `projectId` and `host`.

```ts
const { workflow, subject, Issue } = T3;

workflow("triage", { version: 1, payload: Issue }, (issue) => subject(issue));
```

The run lists, **Needs you** included, show the subject under the run and open it beside the run. An issue's or merge request's own view lists the runs about it. The workflow tool's `list` with a `subject` finds runs by their subject's web address, or by a thread id, and a step finds them with `runs({ subject })`. The subject is only a label with a link: nothing watches it.

## Limit how much runs at once

Wrap part of a run in a named pool to cap how many runs are inside it at once, across the whole workspace:

```ts
const { within, agent } = T3;

yield* within("builders", { limit: 4 }, agent("fix", { ... }));
```

When all places are taken, later runs queue in the order they asked and show as **Queued** with their place in line; they count as running, not as needing you. A place is given back when the wrapped part ends, or when its run ends, is cancelled, or pauses. The place is handed on at once, so a step of a paused or cancelled run that is still finishing can overlap with the next run in. A resumed run goes ahead of the queue and takes back every place it held, in every pool, all at once; until they are all free it holds none of them and shows as **Queued**.

`limit: 1` makes it a lock. When calls on the same pool name ask for different limits, a call goes in only while the pool holds fewer runs than its own limit and fewer than the smallest limit of those already inside, and nobody who asked after it goes in first. So a `limit: 1` call always runs alone, but it waits for whoever is inside to finish, two `limit: 2` calls included.

A run can hold several places in one pool by calling `within` side by side, as in `Effect.all`. Calling `within` for a pool from inside that same pool pauses the run with an error, because it could end up waiting for itself; so does `within` on the workflow's own name when it has a `concurrency`. A run that `invoke`s another while holding a place the other needs can still wait forever, so keep `invoke` out of a lock the invoked workflow takes. Step names starting with `@pool:` are kept for the steps that queue; a step or wait of your own named that way pauses its run with an error.

To cap whole runs, give the workflow `concurrency: 4` in its options: its runs share a pool named after the workflow, and each keeps its place until it ends, `onEnd` included.

## Triggers

- **Schedules:** `every` runs on an interval, starting one interval after the workflow loads; `daily` runs at a local time of day (a time missed by more than 10 minutes while the workspace is disconnected is skipped).
- **Webhooks:** T3 Coder serves no webhook route, so a webhook trigger never starts a run. A workflow that declares one still loads.
- **Issues and merge requests:** workflows can start on new GitLab issues or merge requests and read, comment on, or update them through the project's GitLab access in the workspace — no webhook needed. T3 Coder checks roughly once a minute, and only items opened after the workflow was first loaded start runs.

## Follow runs in the app

Open the Workflows page with **Open workflows** in the command palette; the entry shows once a connected workspace has workflows on. Filter by **Needs you**, **Running**, or **All** (skipped runs stay hidden unless toggled on), open child runs from their parent, and answer questions, resume paused runs, or cancel active runs. The issues and merge requests a run touched show as chips under its title and on the steps that touched them; a chip opens the item beside the run, in a tab next to any agent transcripts you opened.

Top-level skipped runs, such as new issues a workflow chose to ignore, do not keep the payload they started with. Each workflow keeps its latest 500 of them and deletes older ones about an hour after they end; change the number in **Settings → Labs → Skipped runs kept** (0 keeps none), or set `"workflowSkippedRunsKept"` in `userdata/settings.json`. Runs that did anything else are never deleted. Once a skipped run is deleted, a start with its key starts a new run.

### Agent threads

Each `agent` step runs in an ordinary thread, left out of thread lists. Open it from the run to watch it live, read its transcript, or send follow-up messages; the thread links back to the run.

An `agent` step can launch a new thread with its own `workspace` (such as a worktree), `runtimeMode`, `interactionMode`, `title`, and typed `returns`, or continue an earlier step's thread. Runs can set their display name with `title(text)`. An `agent` step can also target a project in a [linked workspace](workspaces.md#linked-workspaces) (requires **Settings → Labs → Linked environments**); the run itself stays in the workspace that started it. Its thread opens from the run only while T3 Coder is connected to that workspace.

### Failures, pause, and cancel

A plain code step runs once unless it asks for retries. When a step fails, the run pauses there instead of losing earlier work:

- **Code step failures** retry automatically after 5, 20, and 80 minutes by default, or immediately when you resume; only that step runs again.
- **Agent failures** — when an agent ran and gave up or timed out — pause and wait for you to resume rather than retrying automatically. An agent that could not be started at all, for example because its environment was offline, retries on its own like a failed step.

Cancelling a run stops its active agent turns and cancels child runs it invoked. A cancelled run cannot be resumed.

## Limits

- Runs live in the workspace that started them and only advance while T3 Coder is connected to it; keep it connected for schedules you cannot miss.
- Keep older workflow versions defined until their unfinished runs end or are cancelled.
- Signals sent to a `channel` before a run waits on it are kept for 7 days by default.
