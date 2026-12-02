# Agent notes

See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for setup, checks, and the snap
manifest shasum rule.

## Gates

- The `Required` check (in `.github/workflows/main.yml`) must be green before
  merging. If CI fails, the PR does not merge. Fix the cause instead of
  re-running until it goes green.
- Treat CI as the source of truth for the repository's state, not a local
  run.
- `yarn install` installs a Husky pre-commit hook. It runs `lint-staged` on
  the staged files (Prettier rewrites and restages them, ESLint must report
  zero warnings), then `tsc --noEmit` checks each affected workspace against
  a snapshot of the index, deletions and renames included (a snap change
  checks both the snap and the site). CI runs `yarn typecheck`.
  `scripts/test-precommit.sh` proves the hook in a disposable clone.
- An untracked file can satisfy a local import, but `Required` checks a clean
  checkout.
- Never commit with `--no-verify`. Fix what the hook reports.
- Use lint and types to catch mistakes. Write unit tests only for real logic,
  never tests that only assert mock calls.
