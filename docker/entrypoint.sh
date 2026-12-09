#!/bin/sh
# Preflight for the container: dumpcap gets its capture rights from file
# capabilities, which the kernel only grants when both capabilities are in the
# bounding set and no_new_privs is off. Without them the server would start and
# show an empty map, so stop here and say what is missing.
set -eu

status() { sed -n "s/^$1:[[:space:]]*//p" /proc/self/status; }

# CAP_NET_ADMIN is bit 12, CAP_NET_RAW is bit 13.
if [ $((0x$(status CapBnd) & 0x3000)) -ne $((0x3000)) ]; then
  echo "[fatal] The container lacks NET_RAW or NET_ADMIN, so dumpcap cannot capture." >&2
  echo "        Start it with: --network host --cap-drop ALL --cap-add NET_RAW --cap-add NET_ADMIN" >&2
  exit 1
fi
if [ "$(status NoNewPrivs)" = 1 ]; then
  echo "[fatal] no-new-privileges is set, so the kernel ignores dumpcap's file capabilities." >&2
  echo "        Remove --security-opt no-new-privileges. The container already runs as uid 1000." >&2
  exit 1
fi

exec node --import tsx server/index.ts "$@"
