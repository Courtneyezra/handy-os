#!/bin/sh
# Starts the playground. The lock is taken before anything else exists, and it belongs to the one node
# process that then builds and serves (flock -F replaces itself with it, so there is no wrapper), so the
# system frees it when that process ends. That process starts from an empty environment: only the shell
# variables below pass, so no credential of the caller's reaches it or anything it starts.
lock="${HOME}/.handy-playground.lock"
flock -n "$lock" true || { echo "a playground is already running on this computer; stop it first" >&2; exit 75; }
cd "$(dirname "$0")/../.." || exit 1
exec env -i PATH="$PATH" HOME="$HOME" \
  ${LANG:+LANG="$LANG"} ${TERM:+TERM="$TERM"} ${TMPDIR:+TMPDIR="$TMPDIR"} \
  ${BENCH_READY_TIMEOUT_MS:+BENCH_READY_TIMEOUT_MS="$BENCH_READY_TIMEOUT_MS"} \
  flock -n -F -E 75 "$lock" node --import tsx tools/bench/playground-launch.ts "$@"
