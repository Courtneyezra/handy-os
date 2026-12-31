#!/bin/sh
# Starts the playground. The lock is taken before anything else exists, and it belongs to the one node
# process that then builds and serves (flock -F replaces itself with it, so there is no wrapper), so the system frees it when that process ends.
lock="${HOME}/.handy-playground.lock"
flock -n "$lock" true || { echo "a playground is already running on this computer; stop it first" >&2; exit 75; }
cd "$(dirname "$0")/../.." || exit 1
exec flock -n -F -E 75 "$lock" node --import tsx tools/bench/playground-launch.ts "$@"
