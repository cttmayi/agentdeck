# AgentDeck Agent Rules

## Default Commit Rule

When the user asks to implement or fix a focused feature and the relevant validation passes, commit
that feature's changes by default instead of waiting for a separate「提交」instruction.

- Stage and commit only the files that belong to the completed feature; preserve unrelated dirty
  worktree changes for their own commits.
- Do not commit when validation fails or when unrelated existing changes are mixed into the same
  files and cannot be separated safely; report the blocker instead.
- A default commit is local only. Version bumps, tags, pushes, and GitHub Releases still require an
  explicit request and follow the Release Rule below.

## Release Rule

When the user says「升版本」/「发版」/「发布」or explicitly approves a version bump, treat it as the
complete GitHub Release flow, not a local version-only change:

1. Run the repository release workflow (`pnpm run release patch|minor|major` or an explicit version).
2. Push the resulting commit and `vX.Y.Z` tag to `origin`.
3. Confirm the `release` GitHub Actions workflow succeeds.
4. Confirm the GitHub Release is published (not draft) and includes the expected assets.

Do not report the release as complete after only changing `package.json`, writing `CHANGELOG.md`, or
making local commits/tags. If push, Actions, or Release creation fails, report the exact unfinished
stage and retry according to the repository's retry policy instead of treating the task as done.

`pnpm run release ... --no-git` is an incomplete local operation and may be used only when the user
explicitly asks to change versions without committing or tagging; it does not satisfy a complete
release request.

## Platform Compatibility Rules

These rules are enforced in code or CI; do not rely on remembering them during review.

| Rule | Enforced by |
| --- | --- |
| Treat paths from requests, config, CLI, or files as external input; normalize them only through `apps/daemon/src/path-input.ts`. | `agentdeck/path-input-boundary`, `tests/path-input-boundary.test.ts` |
| Judge internal directory containment only with `@agentdeck/path-containment`; never copy `relative(...).startsWith('..')` or hard-code `/` / `\`. | `agentdeck/path-containment`, `tests/path-containment.test.ts`, `packages/path-containment/src/index.test.ts` |
| Keep runtime adapters platform-neutral; pass `platform` as an injected value and keep OS process/tree handling in its shared owner. | `agentdeck/platform-read`, `tests/platform-compat.test.ts` |
| Run external commands from repository scripts through `scripts/run-command.mjs`, because Windows resolves `.cmd` shims differently. | `agentdeck/portable-command`, `tests/portable-command.test.ts` |
| Create Git repositories in daemon tests with `initializeGitRepository()` so host CRLF and identity settings cannot leak into the result. | `tests/platform-compat.test.ts`, `apps/daemon/src/testing/git.test.ts` |
| Keep the cross-platform gate on Ubuntu and Windows, Node 22 and 24, and run the same `pnpm run check` command used locally. | `.github/workflows/check.yml`, `scripts/ci-workflows.test.mjs` |
