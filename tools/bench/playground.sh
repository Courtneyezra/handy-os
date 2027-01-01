#!/bin/sh
# Starts the playground. The only lock is flock -n -F on one per-user file: it replaces itself with the
# node process that then builds and serves, so the lock belongs to the server and the system frees it when
# that process ends (exit 75 if it is held). Nothing runs before it, and the server starts from an empty
# environment: only the shell variables below and the address of the database server pass, so no credential of the caller's reaches it.
# No command runs before env -i, dirname included: the checkout comes from shell builtins alone, as an
# absolute path with CDPATH unset, since cd consults CDPATH for a relative path like tools/bench/../..
unset CDPATH
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
root=$(cd -- "$here/../.." && pwd -P) || exit 1
cd "$root" || exit 1
exec env -i PATH="$PATH" HOME="$HOME" \
  ${LANG:+LANG="$LANG"} ${TERM:+TERM="$TERM"} ${TMPDIR:+TMPDIR="$TMPDIR"} \
  ${BENCH_POSTGRES_URL:+BENCH_POSTGRES_URL="$BENCH_POSTGRES_URL"} \
  flock -n -F -E 75 "$HOME/.handy-playground.lock" node --import tsx tools/bench/playground-launch.ts "$@"
