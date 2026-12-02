// Pre-commit checks for staged files only (run by `.husky/pre-commit`).
// Formatting is written and restaged and ESLint must report zero warnings.
// Type-checking runs afterwards, in `scripts/check-staged-types.cjs`, against
// a snapshot of the index rather than the worktree.
//
// The commands are static strings, so lint-staged appends each staged path as
// its own argument. Never build a command string from file names: lint-staged
// splits it on whitespace and mangles quotes and backslashes.
//
// Mirrors `yarn lint:misc`, which skips `.yarnrc.yml`; the vendored Yarn
// release and plugins under `.yarn/` are never reformatted. picomatch's `!(x)`
// rejects every name that starts with x, so `x?*` adds longer names back.
const notYarnDir = '{!(.yarn),.yarn?*}';
const outsideYarn = `{,${notYarnDir}/**/}`;

module.exports = {
  [`${outsideYarn}*.{js,cjs,mjs,ts,tsx}`]: [
    'prettier --write',
    'eslint --max-warnings=0 --no-warn-ignored',
  ],
  [`${outsideYarn}*.{json,md,yaml}`]: 'prettier --write',
  [`{{!(.yarnrc),.yarnrc?*}.yml,${notYarnDir}/**/*.yml}`]: 'prettier --write',
};
