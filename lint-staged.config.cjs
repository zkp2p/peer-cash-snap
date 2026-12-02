// Pre-commit checks for staged files only (run by `.husky/pre-commit`).
// Formatting is written and restaged; ESLint must report zero warnings; the
// TypeScript project of each affected workspace is type-checked without file
// arguments, so its own tsconfig.json is honoured.
const { relative, resolve, sep } = require('path');

const root = __dirname;

// The site imports wire types from the snap, so a snap change re-checks both.
const typecheckTargets = {
  'packages/snap/': ['snap', 'site'],
  'packages/site/': ['site'],
};

const toRepoPath = (file) => relative(root, file).split(sep).join('/');

const quote = (files) => files.map((file) => JSON.stringify(file)).join(' ');

// Mirrors `yarn lint:misc`, which skips `.yarnrc.yml`; the vendored Yarn
// release and plugins are never reformatted.
const formattable = (files) =>
  files.filter((file) => {
    const path = toRepoPath(file);
    return !path.startsWith('.yarn/') && path !== '.yarnrc.yml';
  });

const typecheck = (files) => {
  const workspaces = new Set();
  for (const path of files.map(toRepoPath)) {
    if (path === 'tsconfig.json') {
      workspaces.add('snap').add('site');
    }
    for (const [prefix, targets] of Object.entries(typecheckTargets)) {
      if (path.startsWith(prefix)) {
        targets.forEach((target) => workspaces.add(target));
      }
    }
  }
  return [...workspaces].sort().map((workspace) => {
    const project = resolve(root, 'packages', workspace, 'tsconfig.json');
    const buildInfo = resolve(
      root,
      'node_modules/.cache/tsc',
      `${workspace}.tsbuildinfo`,
    );
    return `tsc --noEmit --incremental --tsBuildInfoFile ${quote([buildInfo])} --project ${quote([project])}`;
  });
};

module.exports = {
  '*.{js,cjs,mjs,ts,tsx}': (files) => {
    const paths = formattable(files);
    if (paths.length === 0) {
      return [];
    }
    return [
      `prettier --write ${quote(paths)}`,
      `eslint --max-warnings=0 --no-warn-ignored ${quote(paths)}`,
      ...typecheck(paths.filter((path) => /\.tsx?$/u.test(path))),
    ];
  },
  '*.{json,md,yml,yaml}': (files) => {
    const paths = formattable(files);
    if (paths.length === 0) {
      return [];
    }
    return [
      `prettier --write ${quote(paths)}`,
      ...typecheck(paths.filter((path) => path.endsWith('tsconfig.json'))),
    ];
  },
};
