# Upstream sync checklist

Merge `pingdotgg/t3code` `main` into `coder-only`. Follow the steps in order. Read `AGENTS.md`
and the upstream seams in [coder-only.md](coder-only.md#upstream-seams) first; that list is the
only fork behavior to keep. Commands run from the repository root of the sync worktree.

## 1. Prepare

1. `git fetch origin && git fetch upstream main`. Do not move `origin/main`; mirroring it is a
   separate step the owner authorizes.
2. Choose the exact upstream commit and read its range. Never take "the tip" without reading it:
   `git log --oneline origin/coder-only..upstream/main`. Compare the range with the open issues
   labelled `upstream` (`gh issue list --label upstream`): note any the range fixes, and the
   fork seams that fix makes redundant.
3. Set the variables every later step uses:
   ```sh
   SHA=<verified upstream sha>
   PREV=$(git rev-parse origin/coder-only)
   MB=$(git merge-base "$PREV" "$SHA")
   ```
   `$MB` is the previous sync point. The seams doc's "checked against" lines name the upstream
   commit each carried fix was last compared with. Expect `SYNC_BASE` in
   `scripts/seams-check.mjs` as the merge base.
4. Create a worktree branch from `origin/coder-only` (in T3 Code, use a worktree workspace
   strategy): `git worktree add -b t3code/sync-upstream-<short sha> <path> origin/coder-only`.
   There, run `pnpm install --frozen-lockfile`.
5. Keep the ledger and working notes outside `/private/tmp`, where agent scratchpads live: a reboot
   clears it (99582d429f lost its ledger and resolution helpers mid-merge). What remains can be
   recovered from the session transcript (`~/.claude/projects/<project>/<session>.jsonl`), but
   reading the decisions back out of it costs hours.

## 2. Merge rules

When upstream replaces barrel imports across the tree (as in #64050 and #64051), convert the fork
first, including gateway and helper code. Compare the fork delta on both sides of the merge with
imports factored out, then compare the imported names separately. Check Node's unbundled entry
points as well as both bundles. Keep the contracts `coderGateway` export type-only.

- `git -c merge.directoryRenames=false merge --no-ff --no-commit "$SHA"`. Without the
  setting, git infers directory renames from earlier upstream moves and files mobile adds under
  `apps/mobile/src/lib` land in `packages/shared/src` as stage-3-only "added" files that upstream
  never had there (six in the 5cbe82a870 sync). Check any such file with
  `git ls-tree "$SHA" -- <path>`: an empty answer means git invented the path.
- Take upstream's version of a file and reapply only the seams the seams doc lists, each marked
  `Coder:` in code. A difference not listed there is drift: remove it.
- Leave upstream bugs unfixed unless they break an `AGENTS.md` boundary.
- If adopting upstream would remove fork behavior the seams doc lists, stop and tell the user.
- To reopen a file resolved wrongly with its conflict markers:
  `git checkout --conflict=diff3 -- <file>` (`-m` alone brings the markers back without the base
  section, and with fewer, larger hunks than the merge printed).
- A file the fork rewrote whole (`README.md`, `CONTRIBUTING.md`, `docs/user/install.md`) can still
  take upstream lines in regions that merged cleanly (2482b03a01: README's `t3` command note), so
  after taking ours, check `git diff "$PREV" -- <file>` is empty.
- Resolve test files block by block, as code. Taking the fork's whole test file drops upstream's
  mechanical edits (renamed types, branded values) from conflicted regions only, which typecheck
  then reports far from their cause. Where diff3 interleaves two versions of one test, replace that
  whole test with one side rather than splicing hunks.
- Upstream test files that merge in without conflict can still exercise a cut surface or an SDK
  hook the CLI transport lacks (for example the SDK's `spawnClaudeCodeProcess`); review every
  added or modified `*.test.*` in the range and adapt or cut it with a `Coder:` comment.
- When upstream edits a block the fork moved into a Coder file, apply the edit there; the marker
  and lost-line checks in section 6 do not catch this.
- Before applying a ledger cut, look for later commits in the range that build on it:
  `git log --oneline "$MB..$SHA" -S<name>` for each name the cut commit adds. In 724f5c6bec,
  #37898 implemented the cut #37007 (GitHub only, by the ledger) for GitLab, so the owner
  carried both; report such a cut to the owner rather than deciding it.
- An upstream commit for a cut surface can also add hooks to carried files that only the cut
  surface calls (in the dd5c7bd09e sync, `ProviderUpdatesAction`'s `quiet` option and returned
  runs for "Update everything"). Leave those hunks out, mark the file `Coder:`, and list the seam.
- Fork-only tests that build upstream services (`mcp/bridge/T3ToolBridge.test.ts`,
  `storageCleanup.coder.test.ts`, `ws.projects.test.ts`) fail typecheck when upstream adds a
  service dependency; mock it as upstream's own tests of that service do. Their fixtures cast
  partial records (`as unknown as`), so a field upstream starts reading fails only at runtime
  (2a7bd1673c: thread shells' `lineage` and `settledAt`); copy the fields from upstream's own
  fixture for that service. provider-pi's fork-only file-bridge test fakes Pi's extension API, so
  a new call in upstream's extension (#33177's `registerCommand`) needs the stub upstream's own
  fakes add.
- When upstream rewrites a file wholesale (in 2a7bd1673c, `ChatView.tsx` and `ChatComposer.tsx`
  moved from `useCallback` to plain functions and `useStableCallback`), take upstream's file and
  replay the fork's delta hunk by hunk: `git diff "$MB" "$PREV" -- <file>`, split it into one
  file per hunk, and apply each with `patch -p1 --fuzz=3 -i <hunk>` (`patch` reads a positional
  argument as the file to patch, so pass the hunk with `-i`). Apply rejects by hand, and check
  that no fuzzy hunk landed in the wrong block (in that sync two retry buttons swapped their
  `image` and `file` variables). Then confirm the delta survived: every line the fork added in
  `$MB..$PREV` is in the result, and every line the fork removed that upstream still has is not:
  ```sh
  python3 - "$MB" "$PREV" "$SHA" <file> <<'PY'
  import subprocess, sys; from collections import Counter
  f = sys.argv[4]
  rev = lambda r: Counter(l.strip() for l in subprocess.run(["git", "show", f"{r}:{f}"], capture_output=True, text=True).stdout.splitlines() if len(l.strip()) > 3)
  mb, prev, sha = (rev(r) for r in sys.argv[1:4])
  res = Counter(l.strip() for l in open(f).read().splitlines() if len(l.strip()) > 3)
  for l, n in prev.items():
      if n > mb[l] and res[l] < min(sha[l] + n - mb[l], n): print("lost fork line:", l)
  for l, n in mb.items():
      if n > prev[l] and sha[l] and res[l] > max(sha[l] - (n - prev[l]), 0): print("fork cut back:", l)
  PY
  ```
  macOS `patch` reverses a hunk it takes for "already applied" without failing; pass `-N` so
  such hunks become rejects to apply by hand.
  Expect hook dependency-list entries and call sites the refactor rewrote; read every other line,
  since it is a lost or reverted seam (that sync's check caught a "pull request" wording
  regression this way).
- An upstream commit that only deletes comments (cfafb4bb54's #19559 touched about 3,100
  files) conflicts wherever the fork edited nearby. Merge it in its own stage: merge up to the
  commit's parent first, then the commit with the rest of the range. With
  `-c merge.conflictStyle=diff3`, a hunk whose upstream side differs from the base only in
  comment lines takes the fork's side with upstream's comment edits applied. Where upstream
  deleted a comment that also held a `Coder:` note, keep the note as its own comment. Edit
  comment blocks whole: removing upstream's lines one at a time can drop a `/**` or `*/` the
  fork's text still needs (typecheck catches the orphaned lines). Afterwards, list comment lines
  upstream deleted that the result still has, since an auto-merged hunk can keep them too.
- A cut feature spread over mid-range commits that later commits build on (ade473018d: voice input,
  whose #30623 added dictation to a dozen carried text fields that #30747 and #30857 then edited)
  cannot be a stage of its own. After the merge, revert each cut commit file by file, newest
  first, with a 3-way merge that keeps later edits:
  `git merge-file <file> <(git show C:<file>) <(git show C^:<file>)` (write both sides to temp
  files first). Conflicts mark where a later commit touched the same lines; resolve them to the
  later commit's form without the cut feature. Then `rg` the tree for the feature's names. A
  `patch -R` loop over the same commits misses these overlaps silently when run with `-N`.
- Never write a resolution script that opens a file for writing before building its content:
  a failure after `open(f, "w")` leaves the file empty, and `git add -A` stages it (ade473018d
  emptied `composerTrigger.test.ts` this way; `sync-check`'s `both-sides` caught it). Check
  `git diff --cached --name-only --diff-filter=M HEAD` for empty files, and `git status` for
  stray files at the repository root, before committing the merge.
- To cut one upstream commit whole (47f2c8d29e: managed policy, #27197), make it the last commit
  of its own stage. Merge its parent on a temporary branch and commit; then, on the sync branch,
  `git merge --no-ff --no-commit <commit>` and `git read-tree --reset -u <temporary branch>`, so the
  merge records the commit as merged with none of its hunks. Later commits that edit its lines then
  conflict in the next stage, and `lost` lists its lines; name every carried file it touched in the
  seams doc. Where a later commit builds on one of its non-feature refactors (#24664's
  `CodexDriver.ts` passing `HostProcess.Environment`), take upstream's form.
- To cut several whole commits spread through one range (4f0b74e190: #33147, #32941, #33196,
  #33093, #33150, #33153), revert them newest first on a detached worktree at `$SHA`, where each
  revert resolves in upstream's own context, and merge that tree into the sync branch. Record the
  result (`git write-tree`), then `git merge --abort`, `git merge --no-ff --no-commit "$SHA"`, and
  `git read-tree --reset -u <tree>`, so the merge names `$SHA` with none of the cut hunks. Read each
  cut commit's carried-file hunks afterwards and keep the ones that are not the feature (#33196's
  `FoldedSettingsSection.tsx` layout fix). `read-tree --reset -u` also overwrites uncommitted
  edits in the working tree, so save any adaptation started before it as a patch
  (`git diff > <file>` outside the checkout) and reapply it afterwards (72d700a78c lost one this
  way).
- The revert tree also works for a large set of cut commits that touch many carried files
  (83119ae8bd: 34 commits, from feedback #35871 to the preview tunnel #37947). Run the reverts
  in a loop that resolves the easy conflicts itself: files the fork deletes take either side,
  `pnpm-lock.yaml` and the web translation catalogs take the revert tree's side (the catalogs
  end up as `$SHA`'s, since the fork keeps them verbatim), and the loop stops on any other file.
  Each stop is either a later commit building on the cut (resolve it to the later commit's form
  without the cut feature) or a sign the cut is wrong: in that sync #29388's fx `subProviders`
  was read by later picker code and #40023's Linear multi-team `projectScope` selection by
  #40299's tracker-agnostic `create_issue` `scope`, so both stayed as upstream's generic hooks
  (see the rule on cut providers' hooks below) and were reported to the owner. Resolve the merge
  of the revert tree as usual, then record it with the `read-tree` step above. Afterwards, list
  upstream-added files the result lacks that `DELETED_PATHS` does not cover, and add them, so the
  next stage removes them on its own.
- A keep candidate whose importers only need a few declarations (#29001's
  `telemetry/ProviderUsageAnalytics.ts`, whose analytics layer is cut) can stay as a reduced upstream
  file under the deleted directory: keep the declarations the carried files import, mark it
  `Coder:`, and narrow the `DELETED_PATHS` entry with a RegExp.
- A mechanical upstream refactor (e.g. e85539ab59's traced `Effect.fn` wrappers, #21989–#22000)
  re-indents whole functions, so conflicts span the fork's rewrites. Merge it in its own stage. For a
  file the refactor alone touched, take upstream's file and replay the fork's delta
  (`git diff "$MB" "$PREV" -- <file>`) with `patch -p1 -l --fuzz=3`, which ignores the indentation
  change, then `vp fmt`. Where the fork replaced a function wholesale (Kilo Code, Codex, and Claude
  drivers' `create`), keep the fork's body and apply only upstream's wrapper. Effect.fn spans
  export nothing here, but matching upstream's shape keeps later syncs small.
- A string-wrapping refactor (055b44919e's #37893 wrapped every user-facing string in `msg()`,
  `gt()`, or `<T>` across 1,400 files) conflicts wherever the fork reworded a string, and the edits
  sit inside one line, so line-level patches reject them. Resolve its conflict hunks with a 3-way
  merge on whitespace-insensitive tokens (words, single punctuation, a line comment as one token),
  which keeps the fork's words inside upstream's wrapper. Its failure modes are silent, so check
  every resolved hunk: (1) the token multiset must satisfy result = theirs + ours - base (a "fork
  deletion wins" shortcut dropped a closing `)` next to removed provider names); (2) a second merge
  of the same token streams with `git merge-file --diff-algorithm=histogram` must agree (a
  both-sides insertion attached upstream's `gt(` to the fork's `type: "success"`); (3) after
  `vp fmt`, list lines of `git diff "$PREV" -- <file>` that upstream's own commit neither added nor
  removed, and read them: they are where fork and upstream text blended. Code after a line comment
  needs its newline back when the two sides' whitespace is mixed. Hunks where the fork deleted the
  code take the fork's side; where the fork rewrote a block, take upstream's wrapping by hand.
- Fork-owned copies of upstream code outside the carried file (`SettingsPanels.tsx`'s
  `PullRequestLinksOpenInAppSetting`, copied from the uncarried `IntegrationsSettings.tsx`) miss a
  mechanical refactor's edits and its API changes (#37893: `useSearchableSetting()`,
  `SettingResetButton`'s `ariaLabel`). Diff the copy against upstream's original and port them.
- When upstream splits a file into new modules (688ee52f0e: ChatView, ChatMarkdown, ChatComposer,
  MessagesTimeline, CommandPalette, SettingsPanels, the sidebar, and the pull requests page), the
  new modules arrive as plain added files with none of the fork's delta, and can carry cut
  surfaces again (`useSystemComposerBanners`' server-update notice). Replay the old file's delta
  into whichever module now holds each block, strip cut surfaces there, and run the lost-line
  check above against the old file plus its new modules together. Section 6's marker check then
  shows the old file's drop and the new modules' gain; the totals should match.
- When upstream moves web logic into a shared package (07d38b8d17: `LinkPullRequestDialog`'s
  parsing moved to client-runtime's `pullRequestLinkInput.ts`), move the fork's test adaptations
  with it, keep the moved module upstream's apart from wording, and keep a seam that needs web
  code (`gitLabMergeRequestBrowserUrl`) as a wrapper at the web caller.
- An upstream sweep that deletes code nothing upstream reaches (67661cfbb5's #26238) also removes
  helpers, mock-agent options, and guards that only fork-only tests (tests the fork kept after
  upstream deleted its copy) or fork modules still use. Typecheck misses most of these, since
  the tests mock by name or spawn scripts; only the full suite finds them (that sync:
  `GitWorkflowService.test.ts`'s `jj` guard, `useThreadActionMenu.test.tsx`'s entity mocks,
  the Kilo adapter test's `acp-mock-agent.ts` option). Keep a piece a fork module needs as a
  `Coder:` seam; adapt a fork-only test to the remaining behavior.
- Upstream code the fork carries can start importing a module the fork deleted (in 2a7bd1673c,
  `ThreadManagementService.ts` imports `environment/ServerEnvironment.ts` for
  `ServerEnvironmentIdentity`). Declare the piece it needs in the matching Coder module
  (`coderEnvironment.ts`) and point the import there with a `Coder:` comment.
- An upstream rewrite can add a new caller of the upstream function a seam replaces, in a file that
  merged cleanly (6d450a4284's #25869: `ChatView.tsx`'s new-thread permissions label called
  `resolveCompatibleRuntimeMode` while the composer used the fork's resolver). After resolving,
  `rg` the tree for the upstream names each touched seam replaces, not only the conflicted files.
- When upstream moves a seam's code into a new module or service (c0b67b7631's #22155 moved ACP
  session import from `ws.ts` into `provider/AcpRegistrySessions.ts`), move the seam with it and
  provide the new service in `coderServer.ts`; resolving `ws.ts` alone leaves the old copy dead.
- Upstream tests can use Node 26-only APIs even where its code does not (c0b67b7631:
  `node:sqlite`'s `StatementSync.stat` in `ProjectionStore.test.ts`). Guard the comparison with a
  `Coder:` feature check rather than raising `engines.node`; stop only for production code.
- Resolving a conflicted `docs/user/*.md` hunk to the fork's text drops upstream's additions in
  that hunk. Port the text for carried features into the fork's page with the wording seam.
  When upstream rewrites every page (99582d429f's copy pass, #43206), resolve page by page:
  take upstream's text and reapply the fork's deltas from
  `git diff --word-diff "$MB" "$PREV" -- docs/user/<page>` and the wording seam; keep the fork's
  text for pages it owns (`install.md`, `permission-modes.md`, `source-control.md`,
  `project-settings.md`, `composer.md`) and port only carried features into them. Then check
  every relative link and `#anchor` under `docs/user` resolves.
  The next rewrite (2962e95827's #69380) deleted pages by merging them into others. For each deleted
  page, find where its text went before deleting the fork's copy, and update links to it. Keep a
  page whose new home is cut (`thread-migration.md` moved into `updating.md`).
- A file the fork changed in many small places (99582d429f: `PullRequestDetailPanel.tsx`, 11
  hunks against a large upstream refactor) is quicker to rebuild than to resolve: take upstream's
  version, then apply the fork's patch from the last sync with
  `git diff "$MB" "$PREV" -- <file> | patch -l -p1` and format. Check every hunk applied.
- A cut provider's fix can add a generic hook to carried core code that only its driver sets
  (2482b03a01: OpenCode's per-folder model catalogs #24585, Cursor's declined steering #28980).
  Cutting such hooks out of orchestration and provider-core costs many seams; keep them as
  upstream's and name them in the seams doc, as Kiro's ACP hooks are.
- A new runtime dependency that ships a hosted-service client (2482b03a01: gt-react's General
  Translation API and CDN) must make no request from the laptop. Read its loader and runtime
  translation paths in `node_modules`, then grep the built `apps/web/dist` for the service's hosts
  and confirm each hit is a default the configured path never reaches.
- A range that mixes file moves, renames, and normal commits (0bfb0baf93: the testkit move #55708,
  the adapter renames #55591, the `ws.ts` split #56170, and #54122's i18n rewrite of 600 files)
  merges best in sub-steps: merge each structural commit's parent, then the commit, as temporary
  merge commits with typechecks after each, and squash them at the end with `git commit-tree` into
  one merge commit whose parents are `$PREV` and `$SHA`. For every renamed file the fork changed,
  compare the old delta (`$MB..$PREV` on the old path) with the new one (`$SHA..HEAD` on the new
  path); section 6's new-delta list needs the same rename map, or it prints those files whole.
- A translator argument with a default (`resolve: MessageResolver = mSource`, #54122) hides a lost
  argument from typecheck: the text only stays English. Compare each call that omits one with
  upstream's copy of the file (four were lost in 0bfb0baf93; lint's unused `m` showed one).
- A fork seam that changes a native CLI's files must be checked against the real CLI when upstream
  changes the code around it: in 0bfb0baf93 the fork's compaction copy passed every test and was
  refused with a job running, because the CLI writes to the copy as it opens (#55950).
- `apps/coder-helper/src/build.ts` bundles server entry points by path. When upstream removes or
  renames one (72d700a78c's #44095 replaced `process-launcher.ts` with Effect's proxy process),
  only `pnpm build` fails; follow upstream's `apps/server/vite.config.ts` entries.
- Upstream code that recognizes a T3 tool by its MCP tool call never fires here, because agents call
  tools as a shell command on the file bridge, and nothing fails (2962e95827: `ClaudeAdapter.ts`'s
  `t3_background_wait`, #52647). Search each range for new checks on T3 tool names in provider
  adapters and match the bridge command there.
- Client-runtime modules extracted for upstream's mobile settings pages (2962e95827) arrive in
  large numbers. Carry one only when a carried file imports it, and trim it to what is imported.
- New upstream test fixtures can hold bytes a fork check refuses. 2962e95827's queued-edit test
  wrote a three-byte PNG, the fork's image check rejected it, and the test hung instead of failing.
- Node 26's SQLite binds `undefined` as NULL and Node 24's throws "Provided value cannot be bound"
  (7a598f56cb: a fork marker with no `providerThreadId` in `ProjectionStore.test.ts`). For such a
  failure, check whether production writes the value too before changing only the fixture.
- Cutting awaited work (run metrics, voice titles) can lose a race an upstream test wins by a
  millisecond (7a598f56cb: `runtimeLayer.test.ts`'s failed checkpoint capture). Run the test in a
  worktree at `$SHA`, copy the fork's files in until it fails, and fix the test only when the
  product still does the right thing.
- A scripted conflict resolution can put a new upstream test inside the test before it, and Vitest
  then fails only that outer test ("Calling the test function inside another test function",
  7a598f56cb: `GitVcsDriverCore.test.ts`). When a hunk ends a test, compare
  `git diff "$PREV" HEAD -- <file>` with `git diff "$MB" "$SHA" -- <file>`.
- Fork wording changes inside upstream code (GitLab's "merge request !N") break the new test cases
  upstream adds for that code (48a292364a's #26395). `pnpm test:coder` stops at the first failing
  package, so read its log for the failing package and rerun until every package has run.

## 3. Deleted directories

Upstream files under directories the fork deleted stay deleted, whether upstream modified or added
them. After `git merge` stops, run `node scripts/sync-resolve-deleted.mjs` (or
`pnpm sync:resolve-deleted` when no `package.json` or `pnpm-lock.yaml` is conflicted, since pnpm
checks dependencies before running a script). It `git rm`s each modify/delete conflict under the
paths listed in the script and prints every other conflict and every upstream-added file under
those paths, untouched, for you to decide. It never resolves a content conflict. A modify/delete it leaves for a human on a surface the fork
already removed belongs in the script: `git rm` it and add the path to `DELETED_PATHS` in the same
stage (6d450a4284 added 56). The files it lists are untouched but staged, so removing
one needs `git rm -f`.

A feature the sync carries can live in a file the fork deleted (15fe283272: #27892's context meter
is `ThreadDetailsContext` in the cut `chat/ThreadDetailsUsage.tsx`). Before leaving a
modify/delete deleted, check the range's commit list for features to carry, and restore only the
carried part of such a file.

An upstream file added under a deleted path can still be needed: a carried file may import it
(upstream #28041 adds `apps/server/src/auth/serverInternalPaths.ts`, which the carried
`AssetAccess.ts`, `GitVcsDriverCore.ts`, and `WorkspaceFileSystem.ts` import). The script lists
such files apart, under "Keep candidates", with their importers; it resolves relative imports,
the web app's `~/` alias, and `@t3tools/<pkg>/...` imports through each package's `exports`.
Keep each one a carried file
needs (narrow the `DELETED_PATHS` entry if the directory is otherwise cut, and add the file to
the seams doc); an importer that is itself an uncarried upstream addition (`binCli.ts` for
`cli/up.ts`) means neither is needed. To remove every other listed upstream-added file at once:

```sh
node scripts/sync-resolve-deleted.mjs | awk '/^Added by upstream/ { on = 1; next } /^$/ { on = 0 } on && /^  / { print $1 }' > /tmp/sync-added.txt
git rm -q -f --pathspec-from-file=/tmp/sync-added.txt
```

The script lists only paths under deleted directories. Upstream also adds files for cut surfaces
in kept directories (in the 5cbe82a870 sync: `observability/OtlpEndpointCheck.ts`,
`settings/TelemetryExportSettings.tsx`, `provider/antigravityUsageLimits.ts`, and provider-pi's
`usage.ts`; in the 2a7bd1673c sync: server `outboundHttp.ts` and `zipArchive.ts`, the OTLP
`config.test.ts`, web `sidebar/SidebarUpdateCapsule.tsx` and `settings/DatabaseStorageNotice.tsx`,
and client-runtime `state/threadTranscriptHttp.ts`, which the fork replaced with an RPC); review
`git diff --name-only --diff-filter=A "$MB" "$SHA" -- apps packages` for them. Upstream's manual
repro fixtures and seed scripts under `scripts` (eb1510d249: `fixtures/issue-16534`; bb7783e295:
`fixtures/issue-18188`, `fixtures/issue-21397.json`, `seed-issue-21397.py` and its test) are
upstream tooling; delete them. Upstream's
patches for mobile or desktop packages land in `patches/` (2a7bd1673c: `@expo__ui@58.0.18.patch`);
delete any that `pnpm-workspace.yaml`'s `patchedDependencies` does not list. An upstream bump
of a patched package the fork cut renames its patch, so the new file arrives as an addition
outside any deleted path (67661cfbb5: `alchemy@2.0.0-beta.84.patch`); compare `ls patches` with
`patchedDependencies` after every stage. A fork-deleted file
outside those paths that upstream modified (a cut
surface's test or settings panel) is listed as "deleted by fork"; keep it deleted unless the seams
doc says otherwise. An upstream rename out of a deleted directory into a kept one (in this batch,
mobile's `microphonePriority.ts` into `packages/shared`) arrives as an added file with only stage
3; carry it only if a carried surface uses it. The categories
(top-level directories in brackets):

- Auth and pairing (`apps/server/src/auth`, web `components/auth`, client-runtime `authorization`).
- Preview and browser (`apps/server/src/preview` except `PortScanner.ts`, web `browser` except
  `useOpenLink.ts` and `webUrl.ts`, `components/preview`).
- Device (`apps/server/src/device`, web `components/device`, client-runtime `device`).
- HTTP routes (`http.ts` route files other than the server's signed asset route in
  `apps/server/src/http.ts`, and the uncarried `assets/` modules).
- Forgejo, GitHub, Azure DevOps, Bitbucket, and GitCafe (`packages/source-control-*` except core,
  gitlab, and testing).
- Other provider packages (`packages/provider-{cursor,fx,grok,muse,opencode}`,
  `apps/server/src/provider/acp`) and their orchestrator replay fixtures (matched by pattern;
  upstream's new entries for them in `testkit/fixtures/index.ts` still merge in, and typecheck
  reports their imports of the deleted files).
- ACP Registry surfaces Kilo Code does not use (provider-acp-registry's `auth.ts`,
  `authenticationState.ts`, `copilotAcp.ts`, `devinAcp.ts`, and `testing/`; provider-acp's
  `nativeLogging.ts`).
- Desktop (`apps/desktop`, `native`, `packaging`, `assets`); mobile (`apps/mobile`); hosted web
  (`apps/marketing`, `apps/server/src/cloud`, web `cloud`, `components/clerk`).
- Triage and dev replay (`apps/server/src/triage`, `apps/server/scripts/dev-replay*`,
  web `DevReplayHost.tsx`, `chat/TriageDraftHero.tsx`,
  `hooks/useStartTriage.ts`, `lib/triageTarget.ts`, `docs/user/triage.md`).
- Relay (`apps/server/src/relay`, `infra`, `packages/ssh`, `packages/tailscale`); telemetry
  (`apps/server/src/{telemetry,resourceTelemetry,usage,diagnostics}`, web `components/usage`).
- Secret providers (web `settings/SecretsSettings.tsx`, `SecretProviderDialog*`,
  `SecretSourceInput*`, the server's `secrets/SecretResolver.ts` and `secretProviderDefinitions*`,
  `packages/secret-provider-*`).
- Local editors and provider setup (`process/externalLauncher*`, shared `editor.ts`, web
  `CodexSetupSection.tsx`), and upstream tests for cut surfaces (`mcp/toolkits/core.test.ts`,
  `apps/web/test/appScenarios.renders.tsx`, two settings browser tests).
- Upstream repository tooling (`.github`, `.repos`, `oxlint-plugin-t3code`, `docs/operations`,
  `apps/server/integration`, `evals`, `.coderabbit.config.ts`) and upstream's CI-only checks
  (`AgentContextBudget.test.ts`, `verify-built-boot.ts`).

Before landing, check that `DELETED_PATHS` covers every upstream path the result lacks: each
file `git diff --no-renames --name-status "$MB" "$SHA"` adds or modifies that is missing from the
working tree must match an entry, or the next sync leaves it for a human again. 30a7aae9a3 found
87 uncovered, about half of them modify/deletes of files earlier syncs had removed by hand, and
upstream's renumbered `docs/internals/NN_*.md` arrive as additions.

Re-derive the list, and update the script's data, when the fork cuts or restores a surface:

```sh
git -c diff.renameLimit=0 diff --no-renames --name-status "$MB" origin/coder-only |
  awk '$1 == "D" { split($2, p, "/"); print (p[1] == "apps" || p[1] == "packages") ? p[1] "/" p[2] : p[1] }' |
  sort | uniq -c | sort -rn
```

## 4. Conflict magnets

On a case-insensitive checkout, check the index for differently cased names before resolving a
delete/add conflict. In 7b52a9bfdb, upstream's `gitLabMediaFetch.ts` and the fork's
`GitLabMediaFetch.ts` shared a path on disk. Remove the retired spelling from the index only
and verify the surviving blob against the chosen revision. Check fixes that moved into fork
modules too, such as the project pull loop in `projectAutoPull.ts`.

- `apps/server/src/server.ts`: upstream's file minus the cut surfaces. Upstream's edits to the
  carried declarations merge; keep their `Coder:` changes and the export block. Conflicts
  sit in regions the fork deletes (`layerMakeServer`, `layerRuntimeCoreDependencies*`, HTTP,
  auth, preview, and telemetry layers): keep the deletion, and port a new service or provide the
  helper needs into `coderServer.ts`'s matching composition (`CoderRuntimeCoreLive`,
  `CoderRuntimeDependenciesLive`, `CoderRuntimeStartupLive`, or `makeCoderRuntimeLayer`). Export
  a carried declaration only when `coderServer.ts` uses it. A service that gains a requirement
  (758d773f57: `ProviderRegistry` reading `ProviderLatestVersions`) still typechecks in
  `apps/server`, because only the helper entry point launches the composed layer; run
  `pnpm typecheck:helper` to catch a requirement `coderServer.ts` does not provide. A
  `Context.Reference` has a default, so neither typecheck catches one that `server.ts` provides
  and `coderServer.ts` does not (724f5c6bec: `VcsAutomaticFetchInterval` from server settings);
  diff the `Layer.provide` lines of both files for every new service in the range. Position
  matters too: a layer is in context only for the `provideMerge` steps above it in the pipe, and
  memoized layers built higher up read a reference once, so provide such a reference as low in
  `CoderRuntimeDependenciesLive` as upstream does in its runtime (the S2 review moved the fetch
  interval below every layer that builds `GitVcsDriver`).
- `apps/server/src/ws.ts`: upstream's file minus the cut surfaces, with in-place `Coder:` changes;
  the fork-only methods live in `coderWs.ts` as their own group and layer (`layerCoderWsRpc`). Keep
  upstream's layers and handler order and take upstream's handler edits. Each layer is typed by its
  group's method list, which holds only served methods, so typecheck fails until every served
  upstream method has a handler (see section 5 for adding RPCs). `coderWs.ts` wraps upstream's Files
  list, read, and write handlers rather than copying them, so their upstream edits apply as they
  merge.
- `apps/web/src/components/ChatView.tsx`: the fork removes preview, device, usage, self-update,
  local editor, and feedback code. Take upstream's hunk, then re-delete the hole and
  keep its `Coder:` comment.
- `docs/user/*.md`: take upstream's text, then reapply "merge request", "MR", `!N`, "T3 Coder".
- `knip.jsonc`: keep ours; add or drop `ignoreIssues` entries as `pnpm knip:check` reports, and
  remove any `workspaces` entry upstream adds for a package the fork does not carry (2a7bd1673c:
  `packages/source-control-github`). Its long entries stay on one line; do not reformat the file.
- `package.json` export maps: when both sides add an entry near the same place, the merge can keep
  it twice. JSON parsing silently keeps the last copy, so check changed manifests for duplicate
  keys (`vp fmt` drops them, as does a `json.load(..., object_pairs_hook=...)` check).
- `vite-plus` bumps: rebase the fork's `patches/vite-plus@*.patch` onto the new version, and check
  that `pnpm-lock.yaml` has no `tsrs@` package. As of 1.12, both `vite-plus` and
  `@voidzero-dev/vite-plus-core` need the override. Keep the fork's stable `typescript` pin and
  confirm `pnpm exec tsc --version` matches it.
- Patch files under `patches/`: when upstream bumps a patched package, the fork's patch for the
  old version arrives as modify/delete. Check whether the new version still needs the fork's
  hunks, and append them to upstream's new patch by hand; `pnpm patch-commit` rewrites the whole
  file in its own order. pnpm checks each hunk header's line counts when it applies a patch, so
  an appended hunk must keep exact `@@ -a,b +c,d @@` counts; `pnpm install --frozen-lockfile`
  fails on a miscounted one. A bump can also ship the fix a fork patch carried (72d700a78c:
  Effect 4.1.6 includes #41379's `SqlClient` fix); read the new version's `dist` code, and drop
  the patch, its `patchedDependencies` entry, and its seams entry when the fix is there.
- `pnpm-lock.yaml`: keep ours, run `pnpm install --no-frozen-lockfile` to apply the merged
  `package.json` files, then confirm `pnpm install --frozen-lockfile` passes. Do this even when the
  lockfile merged cleanly: the auto-merge carries importer entries for deleted packages, and any
  later `pnpm exec`/`vp` run silently rewrites the lockfile when it disagrees with a `package.json`.
  Start from ours with `git show HEAD:pnpm-lock.yaml > pnpm-lock.yaml` (during a merge,
  `git checkout --ours` works only on a conflicted path). Resolve the lockfile and every
  `package.json` before running any `pnpm <script>`, the `typecheck:*` scripts included: pnpm
  checks dependencies first and installs when a manifest disagrees with the lockfile.
  Re-resolving from ours picks the newest version of each package new to the lockfile, while
  upstream's lockfile and `third-party-licenses.config.json` overrides name the version upstream
  resolved (7df7cb9999: `@nodable/entities` 2.2.0 against upstream's 2.1.1 failed the web build's
  license step). List the newly added package versions that differ from upstream's lockfile and
  replace their `packages:` and `snapshots:` entries and references with upstream's, then confirm
  `pnpm install --frozen-lockfile` passes.
- Re-resolving can also pick a newer version of a package that upstream pins only through a
  catalog entry the fork does not carry (83119ae8bd: `@effect/platform-node-shared`'s `ws`
  resolved to 8.23.1 against upstream's catalog `ws: 8.22.0`). Point the snapshot at upstream's
  version when the lockfile already has it, and drop the unused entries.
- When upstream moves a dependency line within a `package.json` (67661cfbb5: `@opencode-ai/sdk`
  from `dependencies` to `devDependencies` in `apps/server`), the merge can add it back for a
  package the fork cut. Review `git diff HEAD -- '*package.json'` after resolving manifests.
- New upstream code can import a dependency the fork had removed with an old cut (7df7cb9999:
  `yauzl` for document text, `jszip` for office previews). Typecheck reports the missing module;
  restore upstream's dependency entry rather than adapting the code.
- `apps/coder-gateway/src/http.ts`'s CSP pins the hash of `apps/web/index.html`'s inline boot
  script. When upstream edits that script (comment pruning counts), recompute the hash;
  `server.test.ts` fails until then.
- A package that gains a dependency on deleted host packages (this batch: client-runtime on every
  `source-control-*` client definition) keeps only `source-control-core` and `-gitlab`.

## 5. Seams to re-check on every sync

- **Claude CLI transport.** Every option upstream passes to `query()` must be in `ClaudeAgentSdk.ts`'s
  `SUPPORTED_QUERY_OPTIONS`, and every `Query` method it calls in the seams doc's mapped list; an
  unsupported option fails every Claude turn at runtime only. Read `makeClaudeQueryOptions` and the
  `query({` call: `git diff "$MB" "$SHA" -- apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts apps/server/src/provider/ClaudeProvider.ts`.
  New `Query` calls, by method name, since upstream's receivers vary (`q`, `queryRuntime`,
  `liveQuery.query`):
  ```sh
  sdk=$(ls -d node_modules/.pnpm/@anthropic-ai+claude-agent-sdk@*/node_modules/@anthropic-ai/claude-agent-sdk | head -1)
  methods=$(awk '/^export declare interface Query /,/^}/' "$sdk/sdk.d.ts" | grep -oE '^    [a-zA-Z]+\(' | tr -d ' (' | sort -u | paste -sd'|' -)
  git diff "$MB" "$SHA" -- apps/server/src ':!*.test.*' | grep -E "^\+.*\.($methods)\("
  ```
  SDK bumps: `git diff "$MB" "$SHA" -- '*package.json' | grep claude-agent-sdk`.
  Upstream may add an SDK hook in the runner's own `query({` call rather than in
  `makeClaudeQueryOptions` (`spawnClaudeCodeProcess` in dd5c7bd09e); `ClaudeCli.ts` must honour
  it, and upstream's `ClaudeAgentSdkQueryRunner.test.ts` fake-CLI tests then exercise it.
  An option upstream passes on every query (#28047's `promptSuggestions`, even when false) fails
  every Claude turn until the transport takes it. The SDK sends some options in its `initialize`
  control request (`title`, `promptSuggestions`); find where in `sdk.mjs` and do the same in
  `ClaudeCli.ts`.
  A rejected `Query` method is loud only if upstream lets the rejection surface: upstream wraps
  some calls (`setMcpServers` in `layerQueryRunner`) so a failure is logged and the turn continues
  without the feature. For every new call, read how upstream handles its failure; implement the
  method in `ClaudeCli.ts` from the SDK's `sdk.mjs` request shape (find
  `async <method>(` in `node_modules/.pnpm/@anthropic-ai+claude-agent-sdk*/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs`)
  and add a `ClaudeCli.test.ts` case whose fake CLI answers only the exact shape.
  Upstream can also call the SDK's top-level runtime functions, which the type-only SDK cannot
  serve (abac6837e9: `getSessionMessages` for native resume, `resolveSettings` for Bedrock model
  routes). List value imports from the SDK and route each through `ClaudeAgentSdk.ts` or the
  settings files:
  `rg -n -U 'import \{[^}]*\} from "@anthropic-ai/claude-agent-sdk"' apps/server/src -g '!*.test.ts'`
  and read each block for names without `type`.
  Upstream can reach a method through a cast that the search above misses, and treat its absence as
  "off": 3896b36e4f reads `getSettings` from `queryRuntime as { getSettings? }`, so a transport
  without it would silently never prepare a background compaction. Search the range for
  `queryRuntime as` too, and prove both answers against the real CLI.
  SDK `hooks` (724f5c6bec: the goal Stop hook) reach the CLI in `initialize` as
  `hookCallbackIds`, and the CLI calls back with `hook_callback` control requests; a new hook
  event works once `ClaudeCli.ts`'s request schema keeps the fields its callback reads.
- **Node 24 runtime.** The laptop and the workspaces run Node 24, while upstream develops on
  Node 26 (`engines.node` pinned to `26.12.1` since ed3f965e07). Keep root `engines.node` at the
  fork's `^24.13.1` and the `@types/node` catalog entry on major 24 even when upstream bumps them,
  so typecheck rejects a Node 25 or 26-only API in carried code. If upstream code needs one, stop
  and tell the user. Bumps: `git diff "$MB" "$SHA" -- package.json pnpm-workspace.yaml | grep -E 'engines|"node"|@types/node'`.
  Upstream tests can use a newer Node API that typecheck accepts (724f5c6bec: `node:sqlite`'s
  `StatementSync.stat` in `Orchestrator.control-reads.test.ts`); guard only that part with a
  `Coder:` feature check and an early return, without re-indenting upstream's test.
- **MCP servers.** T3 tools reach agents over the file bridge, never an MCP server, because work
  Claude Code and Codex policies block custom MCP servers (`AGENTS.md` boundary 6). Carry a new
  upstream toolkit over the bridge and cut any new path that hands a provider T3's MCP endpoint.
  Listeners inside the workspace are otherwise allowed. Search the range:
  `git diff "$MB" "$SHA" -- apps/server/src packages ':!*.test.*' | rg '^\+.*(mcp_servers|mcpServers|McpHttpServer)'`.
  Upstream's cut `McpHttpServer.ts` also sets call-scope hooks that carried tools read as optional,
  so typecheck and tests miss one the bridge lacks (2962e95827: `afterResponseSent`). Read its diff,
  and set each hook a bridged tool uses in `T3ToolBridge.ts`.
- **Child processes of the entry point.** Upstream code can re-run its own `bin.ts` with a hidden
  argument; the fork's entry point is `apps/coder-helper/src/bin.ts`, so an undispatched argument
  starts a second helper instead. 447c4291c4's #52154 added `__remove-worktree-contents`, and only
  `pnpm knip:check` noticed (an unused worker file). Compare the dispatches and dispatch each
  carried one there:
  `git diff "$MB" "$SHA" -- apps/server/src/bin.ts apps/server/src/binMain.ts | grep '^+.*command ==='`.
- **Capabilities.** `coderEnvironment.test.ts` fails when upstream adds an
  `ExecutionEnvironmentCapabilities` key; decide it (advertise, or add to
  `CODER_OMITTED_CAPABILITIES` with a reason).
- **RPCs.** List RPCs upstream added to `WsRpcGroup` in the range; serve each in `CoderWsRpcGroup`
  or record why it is omitted (the pattern needs digits for the `WsOrchestrationV2…Rpc` names):
  ```sh
  rpcs() { git show "$1:packages/contracts/src/rpc.ts" | sed -n '/^export const WsRpcGroup = /,/^);/p' | grep -oE 'Ws[A-Za-z0-9]+Rpc' | sort -u; }
  comm -13 <(rpcs "$MB") <(rpcs "$SHA")
  ```
- **Shared contracts.** Never drop a field of a carried surface, even one the fork does not read;
  a cut commit's own fields go with its cut. For each contract file upstream
  changed (`git diff --name-only "$MB" "$SHA" -- packages/contracts/src`), every hunk of
  `git diff "$SHA" -- <file>` must be a listed Contracts seam. The new hunks are the lines in
  `git diff -U0 "$SHA" -- <file>` that `git diff -U0 "$MB" "$PREV" -- <file>` lacks; a cut commit's
  reverted fields (30a7aae9a3: `pushHooks`, `stackAutoMerge`, `ServerStartupStatus`) show there
  and go into the Contracts entry.
- **Always-grant scopes.** `useEnvironmentScope`, `useEnvironmentsWithScope`,
  `readEnvironmentScope` (`apps/web/src/state/session.ts`), `useFilesystemReadAccess`, and
  client-runtime's command permissions still grant everything. New gates:
  `git diff "$MB" "$SHA" -- apps/web/src packages/client-runtime/src | grep -E '^\+.*(EnvironmentScope|EnvironmentsWithScope|FilesystemReadAccess|commandPermissions|RpcPermissionGuard)'`.
- **Wording.** New user-facing strings follow the merge-request wording seam. Use `rg` (some
  shells alias `grep` to tools that reject `\b`), and include the source-control packages and
  `#${` references, which the `!123` seam replaces:
  `git diff "$MB" "$SHA" -- apps/web/src packages/client-runtime/src packages/shared/src apps/server/src docs/user packages/source-control-core/src packages/source-control-gitlab/src ':!*.test.*' ':!**/translations/**' | rg '^\+.*([Pp]ull [Rr]equest|\bPRs?\b|T3 Code\b|#\$\{|#\{|#<Var>)'`.
  Translated sentences write numbers as `#${{ number }}` in `msg`/`gt`/`part` templates (General
  Translation v12) or `<T>` text `#<Var>`; the fork's form is `!${{ number }}` and `!<Var>`. A fixed sentence can also replace text the fork computed from GitLab's
  terminology (#37893: `SavedViewsMenu.tsx`'s `kind.noun`), so compare each new sentence with the
  fork's previous rendering, not only with the fork's source lines.
  Upstream tests that assert merge-request summaries (`runtimeLayer.test.ts`'s watch tests) spell
  them `#N`; the fork's text is `!N`.
  A new server feature brings its own user-facing errors: durable workflows' `WorkflowForge.ts`
  and `WorkflowEngine.ts` (30a7aae9a3) said "pull request" in their failure text and trigger
  labels, which the run views show.
  New text that describes a mechanism the fork cut (in dd5c7bd09e, provider update checks
  "fetch model catalog updates", where the catalog is bundled) keeps describing what T3 Coder does.
- **Fork spreads of upstream objects.** Where the fork spreads an object whole that upstream
  passes field by field, a field upstream adds to that object lands in the spread too. 1e6e7d745a
  added `sdkSettings` to `claudeMcpQueryOverrides`'s result; the fork's `...mcpOverrides` in the
  Claude query options then replaced the launch `--settings` merged just before it. Name such
  fields one by one, as upstream does.
- **Root scripts' imports.** `scripts/package.json` is not carried, so a root script may import
  only node builtins and the root devDependencies. #46016 made `knip-schemas.ts` import Effect
  packages, and `knip:check` failed with `ERR_MODULE_NOT_FOUND`. Run `pnpm knip:check` after a
  sync that touches `scripts/`.
- **Lint and type coverage.** Root `vite.config.ts` takes upstream's `EFFECT_RULES`, rules, and
  overrides whole, minus the `t3code/*` and `shadcn/*` ones. Fork code and fork-only packages use
  the same suppression syntax, `// oxlint-disable-next-line effecttsgo/<rule> -- Coder: <reason>`;
  `@effect-diagnostics` comments do nothing (9f49fdc79b converted about 100). When upstream touches
  `typecheck` scripts, `tsconfig.json` includes, or the lint file patterns, add a file with a
  deliberate type error to each carried package and confirm that its typecheck and `pnpm check`
  both report it.
- **Server Story suites.** `*.story.ts` files under `apps/server/stories/` run
  because `vite.coder.config.ts` includes them; `knip.jsonc` lists them as entries. When upstream
  moves test cases to a new file suffix, add it in both places, or the suites silently never run.
- **Translation catalogs.** The fork keeps `apps/web/src/i18n/translations/` verbatim:
  `git diff "$SHA" -- apps/web/src/i18n/translations` must print nothing. The 1e6e7d745a merge
  dropped two keys there, which `seams-check` reported as unmarked upstream files.
  Reverting a cut commit also removes its keys, so restore the folder from `$SHA` after the merge
  (ca9acf868e: 10 files).
- **Code loaded on first use.** Since #50768 and #57461 upstream reaches provider adapters, CLI
  transports, and migrations through `import()`. A missing module then fails only when a thread
  starts or a database upgrades, not at build time or in typecheck of a test that fakes the loader.
  After `pnpm build`, check that the helper bundle holds no relative `import("./` and, with the
  built helper, open a thread on each provider and upgrade an old database.
- **GitHub Copilot's SDK.** After an update of `@microsoft/copilot-sdk`, check in a fresh install
  that `node_modules/.pnpm` holds no `koffi` or `@microsoft+copilot-sdk-<platform>` package, and that
  the built helper's `index.mjs` names neither. An old `node_modules` keeps folders the lockfile
  dropped, so a check there proves nothing. Then run a turn, a bridge tool call, Stop, and resume with
  the real CLI, signed out, against a local fake model server (`COPILOT_PROVIDER_*`).
- **Optional services.** Since #57524 client state is keyed Effect services, and some are read with
  `Effect.serviceOption`, so a layer the fork forgets to provide turns a feature off without an
  error. List them with `rg 'serviceOption' packages/client-runtime/src apps/web/src` and compare
  each with what upstream's web provides.
- **Services bridged tools read.** `T3ToolBridge.ts` runs toolkits with `Effect.context<never>()`, so a
  service a toolkit starts to need (d162f3e2f8's #67080: `LaunchNotices`) is no type error there and
  fails only when an agent calls the tool. Compare new layers in upstream's `server.ts` with
  `coderServer.ts`: `git diff "$MB" "$SHA" -- apps/server/src/server.ts | grep '^+.*layer'`.
- **Settings redesigns.** f6e88cec57's #65586 moved each provider page into new files, so the old
  files' `Coder:` markers vanished with them. List `git show "$PREV:<old file>"`'s fork lines and
  look for each in the new files; the marker count alone cannot show a lost seam there.
- **New shared packages.** d39a0b1a31's #58484 moved client code into packages. Move the fork's
  seams with the code, and add a new carried package to `AGENTS.md`'s layout and typecheck list,
  `package.json`'s `test:*` (when it has tests) and `knip:exports`, and the lint overrides in root
  `vite.config.ts`. A dependency only a cut file in such a package uses (shared's `jszip`) goes too.
- **Shared subsets.** shared `usageLimits.ts` and `usageFormat.ts` hold only the helpers carried
  code reads. When an import from one of them fails after a merge, copy that helper from `$SHA`.
- **Source-control host definitions.** `source-control-definitions`' `registry.ts` and the server's
  `sourceControl/sourceControlDefinitions.ts` register only GitLab. When upstream moves host
  behavior into definitions or driver hooks, delete the fork's per-kind GitLab shims that the
  GitLab-only registry now expresses, and move a remaining GitLab difference into GitLab's
  definition when the field exists for it (be1d066732: `referenceAutolinks` replaced the web's
  GitLab autolink code). When upstream deletes code in favor of a hook, check that the helper
  wires the hook: be1d066732 replaced `PullRequestService`'s unknown-host refinement with the
  repository identity resolver's `refine`, which an older sync had dropped from the fork, so
  self-hosted GitLab detection would have silently stopped. Upstream tests that build GitHub,
  GitCafe, or Azure URLs fail only at runtime once the registry no longer parses them; move them
  to GitLab URLs or cut them. A host's media, settings, and credential helpers that only cut hosts
  use go in `knip.jsonc`'s `ignoreIssues`.

## 6. Mechanical checks after the merge

Before committing the merge, run `node scripts/sync-check.mjs "$PREV" "$SHA"` from the merge
result. Read every line it prints; it changes nothing. Its checks (`--only <name>` runs one):

- `markers`: each upstream-modified file's `Coder:` marker count against `$PREV`. A drop must be
  inside a block upstream deleted, or be a seam that upstream's own mechanism now expresses (name
  it in the merge commit body).
- `lost`: lines upstream added in `$MB..$SHA` under `apps/` and `packages/`, outside test files,
  that the result lacks, grouped under the upstream commit that last wrote each line. Each group
  must be a listed seam, a deleted surface, or a commit the sync cut; a group under a commit the
  sync meant to carry is a merge loss. It uses the merged range, never `upstream/main`'s tip
  (later work would show as losses).
- `both-sides`: lines both `$PREV` and `$SHA` have that the result lacks. Neither side deleted
  them, so each is a merge loss unless the line moved (7df7cb9999 lost `projectScriptEditor.tsx`'s
  run-on-settle switch this way; `lost` misses it because the line predates `$MB`).
- `unused-locals`: unused imports and locals (`tsc --noUnusedLocals` over every
  package, about a minute). Knip does not see them, and cutting a surface or replaying the fork's
  delta into upstream's split modules leaves them behind (688ee52f0e left about 50, including a
  dead Claude worker). A name that upstream's own file has as often is upstream's and is skipped.
  Remove each listed name, then rerun with `--only unused-locals` until it prints nothing:
  removing a declaration can leave its imports unused in turn.

Then list the fork's new delta: per carried non-test file, the lines of `git diff "$SHA" HEAD`
that `git diff "$MB" "$PREV"` did not have. A fork line belongs there only for a commit this sync
cut or a seam it adapted; anything else is a merge loss or a needless revert (27a7299ec7 reverted a
carried tooltip and a tool description this way, and `lost` buried both among the cut commits).

Then run `node scripts/seams-check.mjs "$SHA"`. It fails when a backticked name in the seams doc's
"Upstream seams" or "Cut surfaces" section exists in neither the result nor `$SHA` (a stale
entry), or when an upstream file the fork modified, outside tests and docs, has no `Coder:`
marker in its fork lines, no mention in `coder-only.md`, and is not a pure merge-request wording
swap. Fix the doc or mark the code until it passes.

Check that no `patch` backup or reject file was staged:
`git ls-files | grep -E '\.(orig|rej)$'` must print nothing (a `BranchToolbar.tsx.orig` slipped
into the fb990765a4 merge).

Check that the merge adds no binary file the work download scanner may block. It blocked the
c2e3cec139 archive over upstream's password-protected documents and a `.dmg`, and still did with
them base64-encoded. List every added file that is not plain text:
`git diff --name-only --diff-filter=A "$PREV" HEAD | grep -vE '\.(ts|tsx|mts|mjs|cjs|js|json|jsonc|md|css|html|svg|txt|yml|yaml|ndjson|patch)$'`.
Leave out an encrypted document, disk image, archive of executables, or shell script (add it to
`DELETED_PATHS` and skip or drop the test that reads it), and ask the owner to test the branch
ZIP at work before merging when unsure.

Finish with `pnpm knip:check`. Upstream's test pruning can leave an export used only by a cut
surface (mobile, relay, other providers) once the test that imported it is gone; list that file
in `knip.jsonc`'s `ignoreIssues`, and delete the export instead when it is in a fork-only file.

## 7. Verify

In this order, fixing each failure before the next: `pnpm test:coder`; every typecheck listed in
`AGENTS.md`; `pnpm check` (format, lint, and types for every package); `pnpm knip:check`;
`node scripts/seams-check.mjs "$SHA"`; `pnpm build`. The format check catches a doubled blank line
a comment deletion leaves, which typecheck and tests never see (cfafb4bb54:
`ModelManifest.test.ts`), and lint is the only place the Effect rules run since 9f49fdc79b
(#53486): `typecheck` no longer reports them. Typecheck before the full suite finds most merge
breakage faster. For one file, `pnpm exec vp test run --config vite.coder.config.ts <file>`
covers `apps/server` only; run web, client-runtime, and package tests from the package
directory with `pnpm exec vp test run <file>`.

Then start up a real instance with mocks and do a simple test. The local live harness
(`scripts/coder-live-test.mjs`, gitignored) imports `startLocalCoderGateway` from
`apps/coder-gateway/src/testUtils/gateway.ts`; an older copy that imports it from `server.ts`
fails with "startLocalCoderGateway is not a function". Its template workspace has no provider: a
fake `kilo` that answers ACP `initialize`, `session/new`, and `session/prompt` (copied in with
`docker cp`), enabled through Settings → Providers → Add provider → Kilo Code, gives a thread a
reply. A session reused after `stop` starts its Coder server on a new port, while the
workspace container's agent script still names the old one, so `serve` waits on `coder ssh --wait`
forever (72d700a78c); `coder restart <workspace> --yes` with the session's `--global-config`
rebuilds the container, after which `serve` runs again.

`pnpm test:coder` exits 0; a failure is real. It stops at the first failing package script, so
fix and rerun until it completes. A full run takes over ten minutes, longer than an agent's
foreground command limit, so run it in the background and read its log. If a background run
ends with exit 143 (SIGTERM) without a failing test, something outside the suite stopped it; run
its package scripts in the foreground one at a time instead (`test:server` takes about eight
minutes, under the limit). Known results:

- The suite needs a Node version in the root `engines.node` (the fork's `^24.13.1`). On an
  older Node, three upstream tests fail on unmodified upstream code: ProjectionRecovery's "selects
  unfinished recovery work without reading settled thread histories" (`ProjectionStoreSetupError`,
  "malformed JSON") and nodeSqliteClient's "keeps large text and blob parameters off cached
  statements" (node:sqlite binds an ArrayBuffer parameter as NULL) and "checkpoints the WAL on the
  worker instead of the writer" (its SQLite predates 3.51). Check `node -p process.version`
  against `engines.node` before blaming the merge; do not skip them.
- #236 lists the known flakes. Rerun a watcher test that times out under full-suite load alone:
  `pnpm exec vp test run --config vite.coder.config.ts apps/server/src/serverSettings.test.ts`.
- On macOS, `TMPDIR` sits under the `/var` symlink, which upstream's tests trip over (#235). `vite.coder.config.ts` loads
  `apps/server/src/testUtils/darwinTempDir.setup.ts`, which points `TMPDIR` at its real path; a
  new macOS-only path failure in another suite belongs in that setup, not in upstream's tests.
- Read the suite's own exit status from its log. A background run like
  `pnpm test:coder > log; echo "exit=$?" >> log` reports success to the agent harness even when the
  suite failed (32ecd71726's stage 2 did).
- In a fresh worktree, the first web runs can fail in browser test files that load no tests
  ("There was an error when mocking a module") or time out, because Vite re-optimizes
  dependencies mid-run and reloads ("optimized dependencies changed. reloading"). Rerun
  `pnpm test:web:coder` until no reload is logged; failures that remain are real.
- Browser tests time out in large numbers when they share the machine with the unit project
  (15fe283272: 105 failures, all passing alone), so `pnpm test:web:coder` runs the unit and browser
  projects one after the other. `pnpm test:server` likewise runs a few watcher-bound files after
  the other server files, one at a time (`--no-file-parallelism`). Upstream runs every server file
  one at a time (`fileParallelism: false`); that passes too but takes about 15 minutes instead of 4.
  `VcsStatusBroadcaster.test.ts` is in that tail: its HEAD-watch tests wait on a real file
  rename, and on macOS the parallel pass saturates `fseventsd`, so the event never arrived in
  two full runs of 724f5c6bec (each time the file passed alone).
  `workflows/WorkflowRuntime.test.ts` joined it in 30a7aae9a3: its definition-verification case
  checks several workflow files (about 12 s for the file alone) and ran past 120 s in two parallel
  runs. c4c0b716c2 (#49319) deleted the cases that had put `ClaudeAdapter.test.ts`,
  `watchDirectoryReplacements.test.ts`, `vcs/GitVcsDriverCore.test.ts`, `environmentTheme.test.ts`,
  and `serverSettings.test.ts` (#39598's directory replacement cases) in the tail, so they run in
  the parallel pass again.
  Rerun failed files alone: `pnpm exec vp test run --project browser <files>` from `apps/web`.
  Failures that repeat across runs are real.
- On macOS, upstream tests that create two folders differing only in case fail on the default
  case-insensitive volume; skip them there with a `Coder:` note. Some upstream tests fail on macOS
  in upstream's own unmodified checkout too: `GitVcsDriver.test.ts`'s checkpoint pack tests
  (#23715) and `GitVcsDriverCore.test.ts`'s background Git lane test (83119ae8bd) return early
  there. (c4c0b716c2 deleted the others this list named.) To tell such a
  failure from a merge loss, run the same file in a detached worktree at `$SHA`
  (`pnpm install --frozen-lockfile --ignore-scripts`, then `pnpm exec vp test run <file>` from
  `apps/server`); when it fails there too, skip it on macOS with a `Coder:` note.
- Fork-trimmed fixtures fail typecheck when upstream adds to a test that builds them: a
  `ServerConfig` decoded in a browser test (30a7aae9a3: `LabsSettingsPanel.scope.browser.test.tsx`)
  rejects `availableEditors` and `observability`, and an `EnvironmentPresentation` rejects
  `relayManaged`. Drop the fields; the fork's schema omits them.
- Fork-adapted unit tests that match rendered HTML as strings (`ChatMarkdown.test.tsx`) fail when
  upstream adds an attribute its browser tests never assert (ed3f965e07: #22777's `dir`). Add
  the attribute to the expected string.
- Fork-only tests that stub upstream services break when upstream renames a method
  (99582d429f: #43027 replaced `readLocalStatusRefSnapshot` with `readStatusRefreshRefs` and
  `readStatusPoll`); follow the rename as upstream's own tests do.
- After the merge changes dependencies, every browser test file can fail to load with "Failed to
  fetch dynamically imported module" while Vite reports dependencies optimized on each run. The
  cache in `apps/web/node_modules/.vite` is stale: delete it (the final clean reinstall does too).

## 8. Land

1. Commit the merge alone: `git commit` with the subject
   `Merge upstream/main <short sha> into coder-only` and a body naming what upstream brought and
   how conflicts were resolved.
2. Commit each Coder adaptation separately after it.
3. `git push -u origin <branch>`.
4. `gh pr create --base coder-only --head <branch>`. Always pass `--base coder-only`; never rely on
   the repository default and never target `main`.
5. Register the PR with T3's `link_pull_request` tool when it is available.
6. `gh pr view <number> --json baseRefName,headRefOid`: `baseRefName` must be `coder-only` and
   `headRefOid` must equal `git rev-parse HEAD`.
7. `gh pr merge <number> --merge --admin --match-head-commit <sha>`: the `coder-only` ruleset
   requires a review the owner cannot give themselves. Keep the branch (no `--delete-branch`).
8. `git fetch origin && git log -1 --format=%P origin/coder-only`: the second parent is `<sha>`.

9. Update the seams doc's "checked against" SHAs for carried fixes still present upstream, set
   `SYNC_BASE` in `scripts/seams-check.mjs` to the merged upstream commit, and add to this file
   wherever it fell short during the sync.
10. Close the issues the sync resolved, with a comment naming the upstream commit, and open issues
    for bugs it surfaced but left unfixed.
