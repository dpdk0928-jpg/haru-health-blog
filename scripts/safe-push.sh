#!/usr/bin/env bash
# Run from a checkout of DEFAULT_BRANCH; never force-push or discard user changes.
set -Eeuo pipefail
export LC_ALL=C
export GIT_TERMINAL_PROMPT=0

fail() { printf 'safe-push: %s\n' "$*" >&2; exit 1; }
info() { printf 'safe-push: %s\n' "$*"; }

branch="${DEFAULT_BRANCH:-}"
[[ -n "$branch" ]] || fail 'DEFAULT_BRANCH is required (the repository default branch).'
git check-ref-format --branch "$branch" >/dev/null 2>&1 || fail 'Invalid DEFAULT_BRANCH.'
root="$(git rev-parse --show-toplevel)" || fail 'Run inside a Git checkout.'
cd "$root"
current_branch="$(git symbolic-ref --quiet --short HEAD)" || fail 'Detached HEAD is not allowed.'
[[ "$current_branch" == "$branch" ]] || fail 'Current branch is not DEFAULT_BRANCH; refusing to publish.'
[[ ! -d "$(git rev-parse --git-path rebase-merge)" && ! -d "$(git rev-parse --git-path rebase-apply)" ]] \
  || fail 'A rebase is already in progress; finish it before publishing.'

# The generator's output contract is posts/*.md (not dist/, briefs/ or scripts/).
# Ignore deleted files, symlinks and nested files. Never use git add . or -A.
post_paths=()
while IFS= read -r -d '' path; do
  if [[ -f "$path" && ! -L "$path" ]]; then
    post_paths+=("$path")
  fi
done < <(git ls-files --cached --others --exclude-standard -z -- ':(top,glob)posts/*.md')

if (( ${#post_paths[@]} == 0 )); then
  info 'No content changes in generated posts; skipping commit and push.'
  exit 0
fi
git add -- "${post_paths[@]}"
if git diff --cached --quiet -- "${post_paths[@]}"; then
  info 'No content changes in generated posts; skipping commit and push.'
  exit 0
fi

# This script intentionally runs only build, not npm test: the push tests invoke
# it in child processes. Calling npm test here would recursively run those tests.
info 'Validating the site before creating a commit.'
npm run build || fail 'Site build failed before commit; nothing was pushed.'
git add -- "${post_paths[@]}"
if git diff --cached --quiet -- "${post_paths[@]}"; then
  info 'No content changes after the build; skipping commit and push.'
  exit 0
fi
post_date="$(TZ=Asia/Seoul date +%F)"
# --only excludes even unrelated changes that were already staged by the caller.
git commit --only -m "chore: publish health post ${post_date} (KST)" -- "${post_paths[@]}"

push_log=''
stash_oid=''
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$push_log" ]]; then rm -f -- "$push_log"; fi
  if [[ -n "$stash_oid" ]]; then
    if git stash apply --index "$stash_oid"; then
      # Drop only the stash we created, and only if it is still the top entry.
      if [[ "$(git rev-parse --verify refs/stash 2>/dev/null || true)" == "$stash_oid" ]]; then
        git stash drop --quiet 'stash@{0}' || status=1
      fi
    else
      printf 'safe-push: Could not restore unrelated local changes; preserved in stash %s. Inspect git status and git stash list.\n' "$stash_oid" >&2
      status=1
    fi
  fi
  exit "$status"
}
trap cleanup EXIT

# Rebase needs a clean worktree. Preserve unrelated tracked, staged and untracked
# output without committing it. Ignored build output (dist/, node_modules/) stays.
if [[ -n "$(git status --porcelain=v1 --untracked-files=normal)" ]]; then
  git stash push --include-untracked --message 'safe-push: preserve unrelated local changes'
  stash_oid="$(git rev-parse refs/stash)"
fi
push_log="$(mktemp "${TMPDIR:-/tmp}/healthnote-push.XXXXXX")"

for attempt in 1 2 3; do
  info "Attempt ${attempt}/3: fetching origin's default branch."
  if ! git fetch --no-tags origin "refs/heads/$branch"; then
    fail 'Fetch failed. Check origin, default-branch existence, token access and repository permissions; not retrying an unauthenticated or missing remote.'
  fi
  if ! git -c core.editor=true -c rebase.autoStash=false rebase --no-autostash FETCH_HEAD; then
    if ! git rebase --abort; then
      printf 'safe-push: Rebase abort did not complete; inspect the local checkout.\n' >&2
    fi
    fail 'Rebase failed/conflicted; aborted without overwriting remote content. Resolve the conflict manually.'
  fi
  info 'Rebuilding the integrated site before push.'
  if [[ -f package-lock.json ]]; then
    npm ci || fail 'Dependency installation failed after rebase; nothing was pushed.'
  fi
  npm run build || fail 'Site build failed after rebase; nothing was pushed in this attempt.'
  if [[ "$(git rev-parse HEAD)" == "$(git rev-parse FETCH_HEAD)" ]]; then
    info 'Remote already contains the generated changes; skipping push.'
    exit 0
  fi
  if git push --porcelain origin "HEAD:refs/heads/$branch" >"$push_log" 2>&1; then
    cat "$push_log"
    info 'Generated posts published successfully.'
    exit 0
  fi
  cat "$push_log" >&2
  # Retry only a proven concurrent branch advance. Authentication, rulesets,
  # protected branches, hook rejections and transport failures need intervention.
  # A race after remote advertisement can instead report a compare-and-swap
  # failure ("is at <oid> but expected <oid>"). A generic lock failure is NOT
  # enough to retry: it might be a filesystem or permission problem.
  if ! grep -Eq '\[rejected\].*\((non-fast-forward|fetch first)\)' "$push_log" \
    && ! { grep -F "cannot lock ref 'refs/heads/$branch': is at " "$push_log" \
      | grep -Eq '[0-9a-f]{40,64} but expected [0-9a-f]{40,64}'; }; then
    fail 'Push rejected for a non-race reason. Check contents:write, Actions write permissions, branch protection/rulesets and credentials. No automatic retry; no force push.'
  fi
  if (( attempt == 3 )); then
    fail 'Remote kept advancing; reached the maximum of 3 push attempts. Local commit is preserved for inspection.'
  fi
  info 'Remote advanced concurrently; fetching, rebasing and rebuilding before retry.'
done
