#!/bin/sh
# Volumes are mounted owned by root; hand /data to the app user, then drop
# root. exec keeps node as PID 1 so it receives the shutdown signal.
set -e
mkdir -p "$(dirname "${SNAPSHOT_FILE:-/data/rooms.json}")"
chown node:node "$(dirname "${SNAPSHOT_FILE:-/data/rooms.json}")"
exec su-exec node "$@"
