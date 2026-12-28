#!/usr/bin/env bash
# Restarts the payment app cleanly when its memory nears the service's MemoryMax, so it is
# never killed mid-request by the kernel. Run as root by paymentrequest-toprock-watchdog.timer
# every two minutes; installed to /usr/local/sbin (root-owned), not run from the repo.
#
#   WATCHDOG_UNIT   the service to watch (default paymentrequest-toprock.service)
#   WATCHDOG_LIMIT  restart above this many MB (default 2000; MemoryMax is 2500M)
#
# A restart takes about two seconds and loses nothing: the data is on disk. It is skipped
# when the service started under five minutes ago, so a problem at start-up cannot turn
# into a restart loop.
set -euo pipefail
unit=${WATCHDOG_UNIT:-paymentrequest-toprock.service}
limit_mb=${WATCHDOG_LIMIT:-2000}

[ "$(systemctl show "$unit" -p ActiveState --value)" = active ] || exit 0
current=$(systemctl show "$unit" -p MemoryCurrent --value)
case $current in ''|*[!0-9]*) exit 0 ;; esac
used_mb=$((current / 1048576))
[ "$used_mb" -gt "$limit_mb" ] || exit 0

started=$(systemctl show "$unit" -p ActiveEnterTimestampMonotonic --value)
now=$(awk '{printf "%d", $1 * 1000000}' /proc/uptime)
if [ -n "$started" ] && [ $(( (now - started) / 1000000 )) -lt 300 ]; then
  echo "memory ${used_mb} MB is above ${limit_mb} MB, but the service started under five minutes ago; leaving it"
  exit 0
fi

echo "memory ${used_mb} MB is above ${limit_mb} MB: restarting $unit before the kernel kills it"
systemctl restart "$unit"
