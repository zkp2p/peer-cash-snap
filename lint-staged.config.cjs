// Pre-commit checks for staged files only (run by `.husky/pre-commit`).
// Formatting is written and restaged and ESLint must report zero warnings.
// Type-checking runs afterwards, in `scripts/check-staged-types.cjs`, against
// a snapshot of the index rather than the worktree.
const { relative, sep } = require('path');

const root = __dirname;

const toRepoPath = (file) => relative(root, file).split(sep).join('/');

const quote = (files) => files.map((file) => JSON.stringify(file)).join(' ');

// Mirrors `yarn lint:misc`, which skips `.yarnrc.yml`; the vendored Yarn
// release and plugins are never reformatted.
const formattable = (files) =>
  files.filter((file) => {
    const path = toRepoPath(file);
    return !path.startsWith('.yarn/') && path !== '.yarnrc.yml';
  });

module.exports = {
  '*.{js,cjs,mjs,ts,tsx}': (files) => {
    const paths = formattable(files);
    if (paths.length === 0) {
      return [];
    }
    return [
      `prettier --write ${quote(paths)}`,
      `eslint --max-warnings=0 --no-warn-ignored ${quote(paths)}`,
    ];
  },
  '*.{json,md,yml,yaml}': (files) => {
    const paths = formattable(files);
    return paths.length === 0 ? [] : [`prettier --write ${quote(paths)}`];
  },
};
