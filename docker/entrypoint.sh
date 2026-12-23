#!/bin/bash
# Runs the Reimg API and worker in one container.
#
# Both processes share the container's user and network namespaces: the API
# serves HTTP on :8080 and the worker connects over a local Unix socket. The
# upstream split-container worker's network and read-only-socket isolation do
# not apply here. If either process exits, the other is stopped and the
# container exits, so `restart: unless-stopped` brings both back.
set -u

# The tmpfs parent is sticky, writable, and non-listable so the non-root image
# user can create this directory. Keep the socket private to that user; the API
# creates it with mode 0600 and both processes run as UID/GID 10001.
socket_dir=/run/pixsheaf/private
mkdir -p "$socket_dir" || { echo "cannot create $socket_dir" >&2; exit 1; }
chmod 0700 "$socket_dir" || { echo "cannot protect $socket_dir" >&2; exit 1; }
export PIXSHEAF_SOCKET="$socket_dir/api.sock"

api_pid=""
worker_pid=""

stop() {
    trap - TERM INT
    for pid in "$api_pid" "$worker_pid"; do
        if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
            kill -TERM "$pid" 2>/dev/null || true
        fi
    done
    wait 2>/dev/null || true
}
trap stop TERM INT

/usr/local/bin/pixsheaf-api &
api_pid=$!
/usr/local/bin/pixsheaf-worker &
worker_pid=$!

status=0
wait -n "$api_pid" "$worker_pid" || status=$?
stop
exit "$status"
