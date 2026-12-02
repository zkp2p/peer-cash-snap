// Pre-commit type-check, run after lint-staged has formatted, linted and
// restaged (see `.husky/pre-commit`). lint-staged restores unstaged work before
// this runs, and it never passes deleted files to its tasks, so a type-check of
// the worktree would test the wrong tree. Instead, when a staged change (edit,
// addition, deletion or either side of a rename) can affect a workspace
// project, this checks out the index into a private temporary directory and
// type-checks that snapshot of each affected project.
const { execFile, spawn } = require('child_process');
const { access, mkdtemp, rm, symlink } = require('fs/promises');
const { tmpdir } = require('os');
const { join, resolve: resolvePath } = require('path');
const { promisify } = require('util');

// The site imports wire types from the snap, so a snap change re-checks both.
const typecheckTargets = {
  'packages/snap/': ['snap', 'site'],
  'packages/site/': ['site'],
};

// TypeScript sources, plus JSON for tsconfig files and JSON module imports.
const relevant = (path) => /\.(?:[cm]?tsx?|json)$/u.test(path);

const workspacesFor = (paths) => {
  const workspaces = new Set();
  for (const path of paths.filter(relevant)) {
    if (path === 'tsconfig.json') {
      workspaces.add('snap').add('site');
    }
    for (const [prefix, targets] of Object.entries(typecheckTargets)) {
      if (path.startsWith(prefix)) {
        targets.forEach((target) => workspaces.add(target));
      }
    }
  }
  return [...workspaces].sort();
};

const git = async (...args) =>
  (await promisify(execFile)('git', args, { maxBuffer: 64 * 1024 * 1024 }))
    .stdout;

const exists = async (path) =>
  access(path).then(
    () => true,
    () => false,
  );

// Buffers output so parallel checks print one after another.
const run = async (command, args, cwd) =>
  new Promise((resolve) => {
    let output = '';
    const child = spawn(command, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child
      .on('error', (error) => resolve({ status: 1, output: error.message }))
      .on('close', (status) => resolve({ status: status ?? 1, output }));
  });

const main = async () => {
  const root = (await git('rev-parse', '--show-toplevel')).trim();
  process.chdir(root);
  // Every staged path; --no-renames reports both sides of a rename.
  const staged = await git(
    'diff',
    '--cached',
    '--name-only',
    '--no-renames',
    '-z',
  );
  const workspaces = workspacesFor(staged.split('\0'));
  if (workspaces.length === 0) {
    return true;
  }

  const snapshot = await mkdtemp(join(tmpdir(), 'peer-cash-snap-index-'));
  try {
    // Honours GIT_INDEX_FILE, so `git commit -a` and `git commit <paths>` are
    // checked against the index the commit will actually record.
    await git('checkout-index', '--all', `--prefix=${snapshot}/`);
    // Installed dependencies are untracked; link them in rather than copying.
    for (const dir of ['', 'packages/snap', 'packages/site']) {
      const modules = resolvePath(root, dir, 'node_modules');
      if ((await exists(modules)) && (await exists(join(snapshot, dir)))) {
        await symlink(modules, join(snapshot, dir, 'node_modules'), 'dir');
      }
    }
    console.log(`Type-checking the staged ${workspaces.join(' and ')}`);
    const results = await Promise.all(
      workspaces.map(async (workspace) =>
        // Run from the snapshot so errors name repo-relative paths. The build
        // info stays in the snapshot: its paths change on every run, so a
        // shared cache would never be reused.
        run(
          resolvePath(root, 'node_modules/.bin/tsc'),
          [
            '--noEmit',
            '--incremental',
            '--tsBuildInfoFile',
            join(snapshot, `${workspace}.tsbuildinfo`),
            '--project',
            join(snapshot, 'packages', workspace, 'tsconfig.json'),
          ],
          snapshot,
        ),
      ),
    );
    results.forEach(({ output }) => process.stdout.write(output));
    return results.every(({ status }) => status === 0);
  } finally {
    await rm(snapshot, { recursive: true, force: true });
  }
};

// An interrupted `tsc` must still let the snapshot be removed.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => (process.exitCode = 1));
}

main()
  .then((passed) => {
    if (!passed) {
      console.error('The staged changes fail the type-check above.');
      process.exitCode = 1;
    }
    return passed;
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
