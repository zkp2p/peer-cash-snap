#!/usr/bin/env bash
# Regression test for the installed pre-commit hook, run in a disposable clone
# of a revision (default HEAD) so it is safe from a dirty checkout: this
# checkout's index, worktree and stash are never touched. Needs `yarn install`
# to have run here and `yarn` on PATH (the hook calls it).
#
#   scripts/test-precommit.sh [revision]
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
rev=$(git -C "$repo" rev-parse --verify "${1:-HEAD}^{commit}")
command -v yarn >/dev/null || { echo 'yarn is not on PATH' >&2; exit 1; }
[[ -x $repo/node_modules/.bin/tsc ]] || { echo 'run yarn install first' >&2; exit 1; }

scratch=$(mktemp -d "${TMPDIR:-/tmp}/peer-cash-snap-precommit.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
clone=$scratch/clone
log=$scratch/hook.log

git clone --quiet --shared --no-checkout -- "$repo" "$clone"
cd "$clone"
git checkout --quiet --detach "$rev"
# Link the installed dependencies, but give the clone its own tool caches.
mkdir node_modules
find -H "$repo/node_modules" -mindepth 1 -maxdepth 1 ! -name .cache \
  -exec ln -s -t node_modules -- {} +
for dir in "$repo"/packages/*/node_modules; do
  ln -s -- "$dir" "packages/$(basename -- "$(dirname -- "$dir")")/node_modules"
done
node_modules/.bin/husky >/dev/null # what `yarn install` runs (postinstall)

commit() {
  git -c user.name=precommit-test -c user.email=precommit-test@example.invalid \
    -c commit.gpgsign=false commit --quiet -m "$1" >"$log" 2>&1
}
fail() {
  cat -- "$log" >&2
  echo "FAIL: $1" >&2
  exit 1
}
state() {
  git rev-parse HEAD
  git diff --cached --binary
  git diff --binary
  git status --porcelain=v1 -z --untracked-files=all
}

# 1. Snap source changes commit despite an unfinished unstaged config.
cp lint-staged.config.cjs "$scratch/config"
printf '\nconst draft = {\n' >>lint-staged.config.cjs
cp lint-staged.config.cjs "$scratch/unstaged-config"
for run in cold warm; do
  echo "// precommit-test $run" >>packages/snap/src/constants.ts
  git add packages/snap/src/constants.ts
  start=$EPOCHREALTIME
  commit "test: $run source change" || fail "$run source change was rejected"
  secs=$(awk -v a="$start" -v b="$EPOCHREALTIME" 'BEGIN { printf "%.1f", b - a }')
  grep -q 'Type-checking the staged site and snap' "$log" ||
    fail 'the staged type-check did not run'
  echo "ok: $run source change committed in ${secs}s"
done
cmp -s lint-staged.config.cjs "$scratch/unstaged-config" || fail 'unstaged config was changed'
git show HEAD:lint-staged.config.cjs | cmp -s - "$scratch/config" || fail 'unstaged config was committed'
cp "$scratch/config" lint-staged.config.cjs

# 2. A staged type error is rejected even when an unstaged fix to the same file
# makes the worktree type-check (the file is partially staged).
echo "export const broken: number = 'x';" >>packages/snap/src/constants.ts
git add packages/snap/src/constants.ts
perl -i -pe "s/^export const broken: number = 'x';$/export const broken = 1;/" \
  packages/snap/src/constants.ts
before=$(state | sha256sum)
if commit 'test: staged type error'; then
  fail 'a staged type error was committed'
fi
grep -q 'constants.ts.*TS2322' "$log" || fail 'the hook failed, but not on TS2322'
[[ $(state | sha256sum) == "$before" ]] ||
  fail 'the rejected commit changed the index or the worktree'
echo 'ok: staged type error rejected despite an unstaged fix; state kept'
git reset --quiet --hard

# 3. Staging only the deletion of an imported file is rejected, even though
# unstaged edits to both importers make the worktree itself type-check.
importers=(packages/snap/src/index.tsx packages/snap/src/rpc.tsx)
git rm --quiet packages/snap/src/orders.ts
stub='declare const refreshTrackedOrders: (options: { notify: boolean }) => Promise<any>;'
for file in "${importers[@]}"; do
  grep -qxF "import { refreshTrackedOrders } from './orders';" "$file" ||
    fail "$file no longer imports ./orders"
  STUB=$stub perl -i -pe \
    's/^import \{ refreshTrackedOrders \} from .\.\/orders.;$/$ENV{STUB}/' "$file"
done
node_modules/.bin/tsc --noEmit --project packages/snap >"$log" 2>&1 ||
  fail 'the masking edits do not type-check in the worktree'
before=$(state | sha256sum)
if commit 'test: delete orders.ts'; then
  fail 'deleting an imported file was committed'
fi
grep -q "Cannot find module './orders'" "$log" ||
  fail 'the hook failed, but not on the missing import'
[[ $(state | sha256sum) == "$before" ]] ||
  fail 'the rejected commit changed the index or the worktree'
echo 'ok: staged deletion of an imported file rejected; index and worktree kept'
git reset --quiet --hard

# 4. Deleting unimported files (with awkward names) passes.
odd=("packages/snap/src/unused one.ts" "packages/snap/src/unused 'two'.ts")
for file in "${odd[@]}"; do
  echo 'export const unused = 1;' >"$file"
done
git add -- "${odd[@]}"
commit 'test: add unused files' || fail 'adding unused files was rejected'
git rm --quiet -- "${odd[@]}"
commit 'test: delete unused files' || fail 'deleting unused files was rejected'
grep -q 'Type-checking the staged site and snap' "$log" ||
  fail 'the deletion check did not run'
echo 'ok: deleting unimported files committed'

# 5. Untracking a doc that keeps local-only edits, alongside a staged source
# change, commits and leaves the doc's contents on disk.
doc=packages/snap/README.md
git rm --quiet --cached -- "$doc"
echo 'local-only line' >>"$doc"
expected=$(sha256sum <"$doc")
echo '// precommit-test untrack' >>packages/snap/src/constants.ts
git add packages/snap/src/constants.ts
commit 'test: untrack doc' || fail 'untracking a doc was rejected'
[[ $(sha256sum <"$doc") == "$expected" ]] || fail "$doc lost its local contents"
[[ -z $(git ls-tree HEAD -- "$doc") ]] || fail "$doc is still tracked"
echo 'ok: untracked doc kept its local-only edits'

# 6. Staged paths with a double quote and a space reach Prettier and ESLint
# intact: formatting lands in the index, unstaged edits stay out of the commit,
# and lint errors still reject the commit.
src='packages/snap/src/quote "and space.ts'
json='packages/snap/quote "and space.json'
printf 'export const quoted = "x"\n' >"$src"
printf '{"quoted":1}\n' >"$json"
git add -- "$src" "$json"
echo '// unstaged' >>"$src"
commit 'test: quoted names' || fail 'files with quoted names were rejected'
[[ $(git show "HEAD:$src") == "export const quoted = 'x';" ]] ||
  fail "$src was not formatted in the commit"
[[ $(git show "HEAD:$json") == '{ "quoted": 1 }' ]] ||
  fail "$json was not formatted in the commit"
[[ $(<"$src") == $'export const quoted = \'x\';\n// unstaged' ]] ||
  fail "$src lost its unstaged edit"
echo 'ok: quoted names formatted in the index; unstaged edit kept out'
git checkout --quiet -- "$src"

printf 'export const quoted = () => {\n  const unused = 1;\n};\n' >"$src"
git add -- "$src"
before=$(state | sha256sum)
if commit 'test: lint error in a quoted name'; then
  fail 'a lint error in a quoted name was committed'
fi
grep -qF 'quote "and space.ts' "$log" && grep -q 'no-unused-vars' "$log" ||
  fail 'the hook failed, but not on the lint error'
[[ $(state | sha256sum) == "$before" ]] ||
  fail 'the rejected commit changed the index or the worktree'
echo 'ok: lint error in a quoted name rejected; state kept'
git reset --quiet --hard

# 7. The vendored Yarn files are never reformatted.
yarnfile='.yarn/plugins/quote "and space.cjs'
printf 'module.exports = "x"\n' >"$yarnfile"
printf 'enableTelemetry:   false\n' >>.yarnrc.yml
git add -- "$yarnfile" .yarnrc.yml
commit 'test: yarn files' || fail 'yarn files were rejected'
[[ $(git show "HEAD:$yarnfile") == 'module.exports = "x"' ]] ||
  fail "$yarnfile was reformatted"
git show HEAD:.yarnrc.yml | grep -qx 'enableTelemetry:   false' ||
  fail '.yarnrc.yml was reformatted'
echo 'ok: .yarn/ and .yarnrc.yml left as staged'
