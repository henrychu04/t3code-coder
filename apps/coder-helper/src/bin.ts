// Coder: upstream's `bin.ts` dispatch for `worktreeRemoval.ts` and `DocumentText.ts`, which delete a
// worktree's files or rebuildable folders and extract office document text in a child process of the server's own entry
// point; here that is the helper bundle. Every branch imports lazily so a child loads only its
// worker, as upstream's does.
if (process.argv[2] === "__remove-worktree-contents") {
  const { removeWorktreeContents } = await import("t3/src/vcs/worktreeContentsWorker.ts");
  removeWorktreeContents(process.argv[3]!, process.argv[4]!, Number(process.argv[5]));
} else if (process.argv[2] === "__remove-rebuildable-folders") {
  const { removeRebuildableFolders } = await import("t3/src/vcs/worktreeContentsWorker.ts");
  const { text } = await import("node:stream/consumers");
  // oxlint-disable-next-line t3code/no-inline-schema-compile, effecttsgo/prefer-schema-over-json -- our own parent wrote it
  removeRebuildableFolders(JSON.parse(await text(process.stdin)) as string[]);
} else if (process.argv[2] === "__document-text") {
  const { extractOfficeText } = await import("t3/src/provider/officeText.ts");
  try {
    process.stdout.write(await extractOfficeText(process.argv[3]!, process.argv[4]!));
  } catch (error) {
    if (error instanceof Error && "code" in error && /^E[A-Z0-9]+$/.test(String(error.code))) {
      throw error;
    }
    // Exit 2 identifies document rejections; OS and process failures remain retryable.
    process.exitCode = 2;
  }
} else {
  const [{ coderHelperMain }, NodeRuntime] = await Promise.all([
    import("./helper.ts"),
    import("@effect/platform-node/NodeRuntime"),
  ]);
  coderHelperMain.pipe(NodeRuntime.runMain);
}
