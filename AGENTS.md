# AgentDeck Agent Rules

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
