#!/bin/sh
# Keeps a clone's own main checkout on origin/main, so the local app and lalala.talk always run the
# same code. Opt-in per clone: `git config lalala.syncLocal <launchd label of the local server>` (or
# `git config lalala.syncLocal on` with no server to restart). Run by .githooks/reference-transaction
# whenever origin/main moves (a push or a fetch from this clone or any of its worktrees), and by a
# poller that fetches (pushes from elsewhere). Fast-forward only: local commits or edits that clash
# stop it, logged, nothing lost. A change the browser can't hot-load (server.mjs, vite/, the vite
# config, packages) restarts the server.
set -u
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 0
root=$(dirname "$common")
label=$(git -C "$root" config --get lalala.syncLocal) || exit 0
log() { printf '%s sync-local: %s\n' "$(date '+%F %T')" "$*" >> "$common/sync-local.log"; }
# One at a time (mkdir is atomic); a stale lock older than 2 minutes is taken over.
lock="$common/sync-local.lock"
if ! mkdir "$lock" 2>/dev/null; then
  [ -n "$(find "$lock" -maxdepth 0 -mmin +2 2>/dev/null)" ] || exit 0
  rmdir "$lock" 2>/dev/null; mkdir "$lock" 2>/dev/null || exit 0
fi
trap 'rmdir "$lock" 2>/dev/null' EXIT
[ "$(git -C "$root" symbolic-ref -q --short HEAD)" = main ] || { log "the checkout is not on main, left alone"; exit 0; }
before=$(git -C "$root" rev-parse HEAD)
target=$(git -C "$root" rev-parse -q --verify refs/remotes/origin/main) || exit 0
[ "$before" = "$target" ] && exit 0
if ! out=$(git -C "$root" merge --ff-only -q "$target" 2>&1); then
  log "could not fast-forward ${before%"${before#???????}"} to ${target%"${target#???????}"}: $(echo "$out" | tr '\n' ' ')"
  exit 0
fi
log "${before%"${before#???????}"} -> ${target%"${target#???????}"}"
if git -C "$root" diff --name-only "$before" "$target" | grep -qE '^(server\.mjs|vite/|vite\.config\.mjs|package\.json|pnpm-lock\.yaml|package-lock\.json)'; then
  if [ "$label" != on ] && command -v launchctl >/dev/null; then
    launchctl kickstart -k "gui/$(id -u)/$label" && log "restarted $label"
  fi
fi
