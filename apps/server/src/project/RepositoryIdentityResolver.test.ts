import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { TestClock } from "effect/testing";
import { ChildProcessSpawner } from "effect/process";

import * as ProcessRunner from "../processRunner.ts";
import { make } from "./RepositoryIdentityResolver.ts";

// Coder: the mocked cases resolve made-up workspace paths, so every path reads as a folder holding
// the entries the resolver checks before it probes with Git (#27980).
const existingFolders = Layer.merge(
  FileSystem.layerNoop({
    stat: () => Effect.succeed({ type: "Directory" } as FileSystem.File.Info),
    exists: () => Effect.succeed(true),
  }),
  Path.layer,
);

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const processRunner = yield* ProcessRunner.ProcessRunner;
    return yield* processRunner.run({
      command: "git",
      args: ["-C", cwd, ...args],
    });
  }).pipe(Effect.provide(ProcessRunner.layer));

function output(stdout: string): ProcessRunner.ProcessRunOutput {
  return {
    code: ChildProcessSpawner.ExitCode(0),
    stdout,
    stderr: "",
    timedOut: false,
    stdoutTruncated: false,
    stderrTruncated: false,
    stdoutInvalidUtf8: false,
    stderrInvalidUtf8: false,
  };
}

describe("RepositoryIdentityResolver", () => {
  it.effect("stores host/repository as the canonical identity used by MR discovery", () =>
    Effect.gen(function* () {
      const process = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          Effect.succeed(
            input.args.includes("--show-toplevel")
              ? output("/workspace/project\n")
              : output("origin\thttps://gitlab.example.com/acme/platform/smoke.git (fetch)\n"),
          ),
      });
      const resolver = yield* make().pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, process),
        Effect.provide(existingFolders),
      );

      const identity = yield* resolver.resolve("/workspace/project/src");

      expect(identity).toMatchObject({
        canonicalKey: "gitlab.example.com/acme/platform/smoke",
        displayName: "acme/platform/smoke",
        provider: "gitlab",
        owner: "acme",
        name: "smoke",
      });
    }),
  );

  it.effect("reuses the cached Git root for repeated workspace lookups", () =>
    Effect.gen(function* () {
      const calls: ReadonlyArray<string>[] = [];
      const process = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          Effect.sync(() => {
            calls.push(input.args);
            return input.args.includes("--show-toplevel")
              ? output("/workspace/project\n")
              : output("origin\thttps://gitlab.example.com/acme/smoke.git (fetch)\n");
          }),
      });
      const resolver = yield* make().pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, process),
        Effect.provide(existingFolders),
      );

      const first = yield* resolver.resolve("/workspace/project/src");
      const second = yield* resolver.resolve("/workspace/project/src");

      expect(second).toEqual(first);
      // The remote list and the configured URLs (#41364) are read once each.
      expect(calls).toEqual([
        ["-C", "/workspace/project/src", "rev-parse", "--show-toplevel"],
        ["-C", "/workspace/project", "remote", "-v"],
        ["-C", "/workspace/project", "config", "--get-regexp", "^remote\\..*\\.url$"],
      ]);
    }),
  );

  it.effect("caches failed Git root discovery until an explicit refresh", () =>
    Effect.gen(function* () {
      let rootAttempts = 0;
      const process = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          Effect.sync(() => {
            if (!input.args.includes("--show-toplevel")) {
              return output("origin\thttps://gitlab.example.com/acme/smoke.git (fetch)\n");
            }
            rootAttempts += 1;
            return rootAttempts === 1
              ? { ...output(""), code: ChildProcessSpawner.ExitCode(1) }
              : output("/workspace/project\n");
          }),
      });
      const resolver = yield* make().pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, process),
        Effect.provide(existingFolders),
      );

      expect(yield* resolver.resolve("/workspace/project/src")).toBeNull();
      yield* TestClock.adjust(Duration.seconds(59));
      expect(yield* resolver.resolve("/workspace/project/src")).toBeNull();
      expect(rootAttempts).toBe(1);
      expect((yield* resolver.resolve("/workspace/project/src", { refresh: true }))?.rootPath).toBe(
        "/workspace/project",
      );
      expect(rootAttempts).toBe(2);
    }),
  );

  // Coder: upstream's local-remote and display-casing cases on GitLab remotes, mocked like the
  // tests above.
  it.effect("skips local-path remotes and keeps the remote's display casing", () =>
    Effect.gen(function* () {
      const process = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          Effect.succeed(
            input.args.includes("--show-toplevel")
              ? output("/workspace/project\n")
              : output(
                  [
                    "gb-local\t. (fetch)",
                    "backup\t/srv/git/repo.git (fetch)",
                    "archive\tfile:///srv/git/repo.git (fetch)",
                    "mirror\tgit@gitlab.example.com:Acme/Platform/Smoke.git (fetch)",
                    "",
                  ].join("\n"),
                ),
          ),
      });
      const resolver = yield* make().pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, process),
        Effect.provide(existingFolders),
      );

      const identity = yield* resolver.resolve("/workspace/project");

      expect(identity?.locator.remoteName).toBe("mirror");
      expect(identity).toMatchObject({
        canonicalKey: "gitlab.example.com/acme/platform/smoke",
        displayName: "Acme/Platform/Smoke",
        owner: "Acme",
        name: "Smoke",
      });
    }),
  );

  // Coder: upstream's SSH host alias case on GitLab remotes (only GitLab is a known public host),
  // on real temporary folders outside its `it.layer`.
  it.effect("keys a remote behind an SSH host alias by the host ssh config resolves it to", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const aliasDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-repository-identity-ssh-alias-test-",
      });
      const plainDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-repository-identity-ssh-plain-test-",
      });

      yield* git(aliasDir, ["init"]);
      yield* git(aliasDir, ["remote", "add", "origin", "git@gitlab.com-personal:owner/repo.git"]);
      yield* git(plainDir, ["init"]);
      yield* git(plainDir, ["remote", "add", "origin", "git@gitlab.com:owner/repo.git"]);

      const runner = yield* ProcessRunner.ProcessRunner;
      // Stands in for `Host gitlab.com-personal` / `HostName gitlab.com` in ~/.ssh/config.
      const resolver = yield* make().pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, {
          run: (input) =>
            input.command === "ssh" && input.args.includes("-G")
              ? Effect.succeed({
                  stdout: input.args.some((arg) => arg.includes("gitlab.com-personal"))
                    ? "user git\nhostname gitlab.com\nport 22\n"
                    : `hostname ${input.args.at(-1) ?? ""}\nport 22\n`,
                  stderr: "",
                  code: ChildProcessSpawner.ExitCode(0),
                  timedOut: false,
                  stdoutTruncated: false,
                  stderrTruncated: false,
                  stdoutInvalidUtf8: false,
                  stderrInvalidUtf8: false,
                })
              : runner.run(input),
        }),
      );

      const aliasIdentity = yield* resolver.resolve(aliasDir);
      const plainIdentity = yield* resolver.resolve(plainDir);

      expect(plainIdentity?.canonicalKey).toBe("gitlab.com/owner/repo");
      expect(aliasIdentity?.canonicalKey).toBe(plainIdentity?.canonicalKey);
      expect(aliasIdentity?.locator.remoteUrl).toBe("git@gitlab.com-personal:owner/repo.git");
    }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );

  // Coder: upstream's credential case on GitLab remotes.
  it.effect("keeps a login embedded in a remote URL out of the identity", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-repository-identity-credentials-test-",
      });

      yield* git(cwd, ["init"]);
      yield* git(cwd, [
        "remote",
        "add",
        "origin",
        "https://me:origin-secret@gitlab.com/me/t3code.git",
      ]);
      yield* git(cwd, [
        "remote",
        "add",
        "upstream",
        "https://x-access-token:upstream-secret@gitlab.com/T3Tools/t3code.git?token=query-secret",
      ]);

      const resolver = yield* make();
      const identity = yield* resolver.resolve(cwd);
      expect(identity?.locator.remoteUrl).toBe("https://gitlab.com/T3Tools/t3code.git");
      expect(identity?.origin?.remoteUrl).toBe("https://gitlab.com/me/t3code.git");
      expect(JSON.stringify(identity)).not.toContain("secret");
    }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );

  // Coder: upstream's bare-repository cases (#17340) on GitLab remotes, mocked like the tests
  // above.
  it.effect.each(["times out", "cannot start"] as const)(
    "skips the bare repository probe when Git root discovery %s",
    (failure) =>
      Effect.gen(function* () {
        let attempts = 0;
        const process = ProcessRunner.ProcessRunner.of({
          run: (input) =>
            Effect.suspend(() => {
              attempts++;
              return failure === "times out"
                ? Effect.succeed({ ...output(""), code: null, timedOut: true })
                : Effect.fail(
                    new ProcessRunner.ProcessSpawnError({
                      command: input.command,
                      argumentCount: input.args.length,
                      cause: new Error("git is not installed"),
                    }),
                  );
            }),
        });
        const resolver = yield* make().pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, process),
          Effect.provide(existingFolders),
        );

        expect(yield* resolver.resolve("/workspace/project")).toBeNull();
        expect(attempts).toBe(1);
      }),
  );

  it.effect("does not treat a checkout's .git directory as a project root", () =>
    Effect.gen(function* () {
      const process = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          Effect.succeed(
            input.args.includes("--show-toplevel")
              ? { ...output(""), code: ChildProcessSpawner.ExitCode(128) }
              : input.args.includes("--is-bare-repository")
                ? output("false\n/workspace/project/.git\n")
                : output("origin\tgit@gitlab.example.com:acme/smoke.git (fetch)\n"),
          ),
      });
      const resolver = yield* make().pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, process),
        Effect.provide(existingFolders),
      );

      expect(yield* resolver.resolve("/workspace/project/.git")).toBeNull();
    }),
  );

  // Coder: upstream's case on real temporary folders, outside its `it.layer`.
  it.effect(
    "returns null for non-git, missing and no-remote folders, probing only what can exist",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const nonGitDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-repository-identity-non-git-",
        });
        const gitDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-repository-identity-no-remote-",
        });

        yield* git(gitDir, ["init"]);

        const runner = yield* ProcessRunner.ProcessRunner;
        const runs: Array<ReadonlyArray<string>> = [];
        const resolver = yield* make().pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, {
            run: (input) =>
              Effect.suspend(() => {
                runs.push(input.args);
                return runner.run(input);
              }),
          }),
        );
        const bareProbes = () =>
          runs.filter((args) => args.some((arg) => arg.startsWith("--git-dir=")));

        expect(yield* resolver.resolve(path.join(nonGitDir, "deleted"))).toBeNull();
        expect(runs).toEqual([]);

        expect(yield* resolver.resolve(nonGitDir)).toBeNull();
        expect(bareProbes()).toEqual([]);

        expect(yield* resolver.resolve(gitDir)).toBeNull();
      }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );
});
