# Threads from older T3 Coder versions

Each workspace keeps its threads in `~/.t3-coder/userdata`. The first time a newer workspace helper starts, it automatically copies the older database (`state.sqlite`) to `statev2.sqlite` in the same directory and migrates the copy. The older database stays in place untouched and the newer helper uses only the copy; the copy happens once per workspace, so later conversations do not sync back to `state.sqlite`. Settings, attachments, and workspace files remain shared.

## What migrates

- **Included**: Thread metadata (title, project, provider/model, modes, branch/worktree, archive/settle/snooze/pin state, linked merge request), user/assistant messages, timestamps, and supported attachments. Large histories may appear in stages while the workspace helper imports transcripts.
- **Not included**: Live provider sessions, old run records, checkpoints/diffs, tool activity, approvals, and proposed plan history.

## Continuing a migrated thread

Sending your first message starts a fresh provider session using the [portable handoff budget](./composer.md#switch-providers). Omitted text remains saved in the thread and readable by the agent, though for long or critical threads it's worth restating key constraints—or starting a fresh thread with a short summary.

## Keeping a recovery copy

T3 Coder does not have a whole-thread export command. Before a major update, close T3 Coder and, from a workspace terminal, copy `~/.t3-coder/userdata` to a safe location in the workspace (a helper started with `T3_CODER_HOME=<path>` uses `<path>/userdata` instead).

If a migrated transcript is missing, inspect your copy read-only without starting T3 Coder against it:

```sh
sqlite3 -readonly /path/to/recovery-copy/state.sqlite
```

```sql
-- List legacy threads
.headers on
.mode tabs
SELECT thread_id, title, updated_at
FROM projection_threads
ORDER BY updated_at DESC;

-- Print one transcript
SELECT role, text, created_at
FROM projection_thread_messages
WHERE thread_id = '<thread-id>'
  AND role IN ('user', 'assistant')
ORDER BY created_at, message_id;
```

Open only the copied database. Do not edit it or point a newer or older helper at your recovery copy. Make and inspect the copy inside the workspace; T3 Coder keeps no thread data on your computer.
