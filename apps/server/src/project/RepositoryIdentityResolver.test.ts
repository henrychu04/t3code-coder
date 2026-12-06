import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { TestClock } from "effect/testing";
import { ChildProcessSpawner } from "effect/process";
import * as HostProcess from "@t3tools/shared/HostProcess";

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

// Windows forbids CR and LF in file names.
const lineBreakSuffixes = HostProcess.Platform.defaultValue() === "win32" ? [] : ["\r", "\n"];
const bareLayouts = [
  "bare clone",
  "dot-bare",
  ...lineBreakSuffixes.map((suffix) => `bare clone${suffix}`),
];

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

  // Coder: upstream's userless SSH remote case (#29457) on a GitLab remote, mocked like the tests
  // above.
  it.effect("identifies the host of an SSH remote that leaves its user to ssh config", () =>
    Effect.gen(function* () {
      const process = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          Effect.succeed(
            input.args.includes("--show-toplevel")
              ? output("/workspace/project\n")
              : output("origin\tgitlab.example.com:Acme/Smoke.git (fetch)\n"),
          ),
      });
      const resolver = yield* make().pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, process),
        Effect.provide(existingFolders),
      );

      const identity = yield* resolver.resolve("/workspace/project");

      expect(identity?.canonicalKey).toBe("gitlab.example.com/acme/smoke");
      expect(identity?.provider).toBe("gitlab");
      expect(identity?.displayName).toBe("Acme/Smoke");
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

  // Coder: upstream's #41364, #43279 and #46349 cases on GitLab remotes; there is no
  // `gh-resolved` mark (#35005).
  it.effect.each(["origin", "team　"])(
    "keys remote %j by its configured URL when insteadOf rewrites it",
    (remoteName) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const cwd = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-repository-identity-instead-of-test-",
        });

        yield* git(cwd, ["init"]);
        yield* git(cwd, ["remote", "add", remoteName, "https://gitlab.com/T3Tools/t3code.git"]);
        yield* git(cwd, ["config", "url.https://proxy.example/.insteadOf", "https://gitlab.com/"]);
        const remotes = yield* git(cwd, ["remote", "-v"]);
        expect(remotes.stdout).toContain("https://proxy.example/T3Tools/t3code.git (fetch)");

        const resolver = yield* make();
        const identity = yield* resolver.resolve(cwd);

        expect(identity?.canonicalKey).toBe("gitlab.com/t3tools/t3code");
        expect(identity?.provider).toBe("gitlab");
        expect(identity?.displayName).toBe("T3Tools/t3code");
        expect(identity?.locator).toEqual({
          source: "git-remote",
          remoteName,
          remoteUrl: "https://gitlab.com/T3Tools/t3code.git",
        });

        const shorthandCwd = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-repository-identity-instead-of-shorthand-test-",
        });
        yield* git(shorthandCwd, ["init"]);
        for (const [prefix, target, provider, canonicalKey, keepConfigured] of [
          ["gl:", "https://gitlab.com/", "gitlab", "gitlab.com/t3tools/t3code", false],
          ["gitlab:", "https://gitlab.com/", "gitlab", "gitlab.com/t3tools/t3code", false],
          ["https://gitlab/", "https://gitlab.com/", "gitlab", "gitlab/t3tools/t3code", true],
        ] as const) {
          yield* git(shorthandCwd, ["config", `url.${target}.insteadOf`, prefix]);
          yield* git(shorthandCwd, [
            "remote",
            prefix === "gl:" ? "add" : "set-url",
            remoteName,
            `${prefix}T3Tools/t3code.git`,
          ]);
          const rewritten = yield* git(shorthandCwd, ["remote", "-v"]);
          expect(rewritten.stdout).toContain(`${target}T3Tools/t3code.git (fetch)`);

          const shorthandIdentity = yield* resolver.resolve(shorthandCwd, { refresh: true });

          expect(shorthandIdentity?.canonicalKey).toBe(canonicalKey);
          expect(shorthandIdentity?.provider).toBe(provider);
          expect(shorthandIdentity?.locator.remoteUrl).toBe(
            `${keepConfigured ? prefix : target}T3Tools/t3code.git`,
          );
        }
      }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );

  // Coder: upstream's partial-clone case on a GitLab remote, mocked like the tests above.
  it.effect("resolves the fetch remote of a partial clone", () =>
    Effect.gen(function* () {
      const process = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          Effect.succeed(
            input.args.includes("--show-toplevel")
              ? output("/workspace/project\n")
              : output(
                  [
                    "origin\tgit@gitlab.com:T3Tools/t3code.git (fetch) [blob:none]",
                    "origin\tgit@gitlab.com:T3Tools/push.git (push)",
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

      expect(identity?.canonicalKey).toBe("gitlab.com/t3tools/t3code");
      expect(identity?.locator.remoteUrl).toBe("git@gitlab.com:T3Tools/t3code.git");
      expect(identity?.locator.remoteName).toBe("origin");
    }),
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

  it.effect.each(bareLayouts)(
    "resolves a %j to its Git directory and the same identity as a checkout",
    (layout) =>
      Effect.gen(function* () {
        const gitDir = layout === "dot-bare" ? "/srv/smoke/.bare" : "/srv/smoke.git";
        const calls: ReadonlyArray<string>[] = [];
        const process = ProcessRunner.ProcessRunner.of({
          run: (input) =>
            Effect.sync(() => {
              // Coder: the SSH host alias lookup's `ssh -G` follows the Git reads; only Git counts.
              if (input.command === "git") calls.push(input.args);
              const notARepository = { ...output(""), code: ChildProcessSpawner.ExitCode(128) };
              if (input.args.includes("--show-toplevel")) return notARepository;
              if (input.args.includes("--is-bare-repository")) {
                const probe = input.args.find((arg) => arg.startsWith("--git-dir="));
                return probe === (layout === "dot-bare" ? "--git-dir=.git" : "--git-dir=.")
                  ? output(`true\n${gitDir}\n`)
                  : notARepository;
              }
              return output("origin\tgit@gitlab.example.com:acme/smoke.git (fetch)\n");
            }),
        });
        const resolver = yield* make().pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, process),
          Effect.provide(existingFolders),
        );

        const identity = yield* resolver.resolve(layout === "dot-bare" ? "/srv/smoke" : gitDir);

        expect(identity?.canonicalKey).toBe("gitlab.example.com/acme/smoke");
        expect(identity?.rootPath).toBe(gitDir);
        expect(calls).toContainEqual(["-C", gitDir, "--git-dir=.", "remote", "-v"]);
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

  // Coder: upstream's case (#35080) on a real temporary folder, outside its `it.layer`.
  it.effect("resolves a remote whose URL contains a space", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-repository-identity-spaced-url-test-",
      });

      yield* git(cwd, ["init"]);
      yield* git(cwd, ["remote", "add", "origin", "ssh://git@git.example.test/team repos/app.git"]);

      const resolver = yield* make();
      const identity = yield* resolver.resolve(cwd);
      expect(identity?.locator.remoteUrl).toBe("ssh://git@git.example.test/team repos/app.git");
      expect(identity?.locator.remoteName).toBe("origin");
    }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );
});
