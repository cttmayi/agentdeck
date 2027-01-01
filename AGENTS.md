# AgentDeck Agent Rules

## Default Commit Rule

When the user asks to implement or fix a focused feature and the relevant validation passes, commit
that feature's changes by default instead of waiting for a separate「提交」instruction.

- Stage and commit only the files that belong to the completed feature; preserve unrelated dirty
  worktree changes for their own commits.
- Design discussions and iterative demo revisions are not completed features. Leave their edits
  uncommitted even when validation passes, and commit them only after the user confirms that the
  design is settled or explicitly asks to finalize or implement it.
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

## API Version Rule

Any bump of an external API or protocol version requires the user's explicit approval before the
version is changed.

- This includes API `protocolVersion` values, trigger-service protocol versions, and other contract
  or schema versions that define how external clients or service programs call AgentDeck.
- Approval must come from the user directly. Do not infer it from a feature request, the Default
  Commit Rule, or a request to bump the product release version.
- If a requested change appears to require an API version bump, stop before editing the version and
  ask the user how to proceed.

Product release versions, tags, pushes, and GitHub Releases remain governed by the Release Rule.

## UI Density Rule

Default every new or changed interface to compact, information-first density.

- Keep the primary object and primary action visible in the first viewport. Put helper copy, runtime
  diagnostics, advanced settings, and secondary metadata on one compact line, in a tooltip, or in
  a collapsed disclosure.
- Do not give repeated status, explanatory text, or empty states their own full-height row. Search
  and filters should share a row when they fit; list cards normally fit in two or three compact
  lines.
- Reuse the spacing tokens and frame rules in `docs/design/ui-style.md`. Do not add larger local
  padding to compensate for an unclear hierarchy.
- When a page still needs to scroll, keep persistent headers and controls compact rather than
  letting them consume the working area.

This is a judgment rule; review the changed page at its normal desktop size in addition to automated
checks.

## Modal Height Rules

These rules are enforced in code or CI; do not rely on remembering them during review.

| Rule | Enforced by |
| --- | --- |
| `Modal` outer height belongs to `size`; `size="full"` is always 84vh. Content branches may use `fillBody` for internal layout, but cannot choose or override the outer height. | `.modal.full` in `packages/ui/src/styles/app.css` owns the fixed height; `Modal.svelte` exposes no height switch; `agentdeck/modal-height` in `pnpm run lint` rejects `fillHeight`, `max-height`, and local `.modal.full` height overrides; `tests/file-viewer-fill-guard.test.ts` replays the `e1bbbe30` regression. |

## Web UI Build Rule

Any change that affects the browser bundle, including `apps/web`, `packages/ui`, and web-facing
`packages/i18n` code, is not complete until `pnpm run build:web` succeeds after the final source
edit.

- `pnpm run lint`, `pnpm run typecheck`, Svelte checks, and source tests do not produce
  `apps/web/dist`.
- A daemon started with `--profile dev` serves `apps/web/dist`; changing Svelte or CSS source without
  building leaves the running UI on the previous bundle.
- After building, verify the daemon-served page or asset reflects the change when the UI is being
  reviewed locally. A browser hard refresh is part of the local check when the old bundle is still
  loaded.

CI and release workflows may build the web bundle independently, but they do not replace the local
build required before reporting a UI change as complete.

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
