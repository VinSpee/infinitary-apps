#!/bin/bash
# linux-upgrade-case.sh <package.deb> <evidence dir> - upgrades the Ubuntu
# package while the app runs, on this machine, and requires the app to keep
# the package's AppArmor profile (docs/linux-packages.md, "The profile over
# an upgrade"; issue #3845).
# check-linux-package.sh runs it on Ubuntu machines with AppArmor's
# restriction on user namespaces left on, after the package's own journey.
#
# The first upgrade starts from the published 0.8.24, pinned below, whose
# removal script takes the profile away on an upgrade: every computer runs
# that script once more as it moves to a package that keeps the profile, so
# a newer published version would check nothing here.
#
# The run is started by the system's systemd as the app's own service starts
# it (agentUnit, src/core/helper/serviceLifecycle.ts), so its own restart
# after an update is the app's.
set -euo pipefail

DEB="${1:?usage: linux-upgrade-case.sh <package.deb> <evidence dir>}"
EVIDENCE="${2:?}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$EVIDENCE/upgrade.txt"
PROGRAM=/opt/infinitary/infinitary
LAUNCHER=/opt/infinitary/resources/launcher/infinitary
PROFILE_FILE=/etc/apparmor.d/infinitary
KEPT_FILE=/etc/apparmor.d/infinitary-upgrade
ENTRY=/usr/share/applications/infinitary.desktop
RUNNING="Infinitary is running here with no window, started by a command."
OLD_VERSION=0.8.24
CHIP="$(dpkg --print-architecture)"
case "$CHIP" in
  amd64) OLD_SUM=ea933e8dc0ec4f24587b65cebd2ac229c33c33a4ce74dae27059a55e4de3555f ;;
  arm64) OLD_SUM=3a1d73699f03abb3dba4d90d0f33a2e7f465931a8b6b89b66ac2ce05ccf41f2e ;;
  *) echo "linux-upgrade-case: no published package for $CHIP" >&2; exit 1 ;;
esac
WORK="$(mktemp -d)"
# Each start has a name of its own, since the journal keeps an earlier one's lines.
UNITS=(upgrade-check-first upgrade-check-second upgrade-check-entry upgrade-check-third upgrade-check-bare)

say() { echo "$(date +%H:%M:%S) $*" | tee -a "$OUT"; }
log_of() { sudo journalctl --unit="$1" --output=cat --no-pager; }
fail() {
  say "FAIL: $1"
  for unit in "${UNITS[@]}"; do
    log_of "$unit" 2>/dev/null | tail -n 20 | sed "s/^/  $unit: /" >&2 || true
  done
  exit 1
}
finish() {
  sudo systemctl stop "${UNITS[@]}" 2>/dev/null || true
  sudo rm -rf "$WORK"
}
trap finish EXIT

within() {
  local seconds="$1" end
  shift
  end=$((SECONDS + seconds))
  until "$@"; do
    ((SECONDS < end)) || return 1
    sleep 0.5
  done
}

start_run() {
  mkdir -p "$WORK/$1/.config"
  sudo systemd-run --quiet --unit="$1" --uid="$(id -u)" --gid="$(id -g)" \
    -p Type=simple -p StartLimitIntervalSec=0 -p Restart=on-failure -p RestartSec=10 \
    -p TimeoutStopSec=20 -p KillMode=mixed -p WorkingDirectory="$WORK/$1" \
    -E HOME="$WORK/$1" -E XDG_CONFIG_HOME="$WORK/$1/.config" \
    "$2" --ozone-platform=x11 run
}
pid_of() { systemctl show --property=MainPID --value "$1"; }
started_times() { log_of "$1" | grep -cxF "$RUNNING" || true; }
has_started() { [[ "$(started_times "$1")" -ge "$2" ]]; }
label_of() { tr -d '\0' < "/proc/$(pid_of "$1")/attr/current"; }
has_label() { [[ "$(label_of "$1")" == "infinitary (unconfined)" ]]; }

loaded() { sudo grep -q '^infinitary ' /sys/kernel/security/apparmor/profiles; }
state() { dpkg-query -W -f '${db:Status-Status}' infinitary; }
profile_is() {
  local kernel=no file=no
  if loaded; then kernel=yes; fi
  if [[ -s "$PROFILE_FILE" || -s "$KEPT_FILE" ]]; then file=yes; fi
  say "$1: package $(state || true), profile loaded $kernel, profile file $file"
  [[ "$kernel $file" == "$2 $2" ]]
}
# Chromium's sandbox puts one of the program's processes in a user namespace
# of its own, which the profile alone allows here. The words the program was
# started with show the launcher added none of its own.
runs_as_packaged() {
  local unit="$1" pid own child
  has_label "$unit" || { say "$unit runs as $(label_of "$unit")"; return 1; }
  pid="$(pid_of "$unit")"
  [[ "$(tr '\0' ' ' < "/proc/$pid/cmdline")" == "$PROGRAM --ozone-platform=x11 run " ]] || { say "$unit was not started as the package starts it"; return 1; }
  own="$(readlink "/proc/$pid/ns/user")"
  while read -r child; do
    if [[ "$(sudo readlink "/proc/$child/ns/user")" != "$own" ]]; then
      say "$unit runs with the profile, and its process $child in a user namespace of its own"
      return 0
    fi
  done < "/sys/fs/cgroup/system.slice/$unit.service/cgroup.procs"
  say "$unit has no process in a user namespace of its own"
  return 1
}

mkdir -p "$EVIDENCE"
: > "$OUT"
say "$(. /etc/os-release && echo "$PRETTY_NAME"), kernel $(uname -r), $CHIP"
[[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns)" == 1 ]] || fail "this machine does not restrict user namespaces, so it checks nothing"

OLD="$WORK/infinitary-$OLD_VERSION-linux-$CHIP.deb"
curl --fail --silent --show-error --location --retry 5 --retry-all-errors --max-time 600 -A infinitary-package-check \
  -o "$OLD" "$(jq -r .downloadBase "$ROOT/packaging/release-source.json")releases/v$OLD_VERSION/$(basename "$OLD")"
echo "$OLD_SUM  $OLD" | sha256sum --check --quiet || fail "the published $OLD_VERSION package is not the one this check pins"

say "== The published $OLD_VERSION is upgraded while it runs"
sudo dpkg --install "$OLD" >/dev/null
profile_is "installed" yes || fail "the published package loaded no profile"
start_run upgrade-check-first "$LAUNCHER"
within 120 has_started upgrade-check-first 1 || fail "the published version's run did not start"
runs_as_packaged upgrade-check-first || fail "the published version's run does not hold its profile"
before="$(pid_of upgrade-check-first)"
sudo dpkg --unpack "$DEB" >/dev/null
profile_is "unpacked" yes || fail "the upgrade took the profile away"
[[ "$(pid_of upgrade-check-first)" == "$before" ]] || fail "the run ended before its profile could be read"
runs_as_packaged upgrade-check-first || fail "the upgrade took the running app's profile"
# The menu entry starts the program itself until the package is configured.
start_run upgrade-check-second "$LAUNCHER"
start_run upgrade-check-entry "$(sed -n 's/^Exec=\([^ ]*\).*/\1/p' "$ENTRY" | head -n 1)"
for unit in upgrade-check-second upgrade-check-entry; do
  within 120 has_started "$unit" 1 || fail "$unit did not come up before the package was configured"
  runs_as_packaged "$unit" || fail "$unit is without its profile"
done
# The run looks at its program once a minute, ends for the new one, and its
# service starts it again ten seconds later.
within 150 has_started upgrade-check-first 2 || fail "the run did not start again for its new version"
runs_as_packaged upgrade-check-first || fail "the run came back without its profile"
[[ "$(state)" == unpacked ]] || fail "the package was configured before the starts, so this checks nothing"
sudo dpkg --configure infinitary >/dev/null
profile_is "configured" yes || fail "the package loaded no profile"
[[ ! -e "$KEPT_FILE" ]] || fail "the installed package left its second profile file"
for unit in upgrade-check-first upgrade-check-second; do
  runs_as_packaged "$unit" || fail "$unit lost its profile as the package was configured"
done
sudo systemctl stop upgrade-check-second upgrade-check-entry

say "== The package is upgraded again while it runs"
before="$(pid_of upgrade-check-first)"
sudo dpkg --install "$DEB" >/dev/null
profile_is "upgraded" yes || fail "an upgrade took the profile away"
[[ "$(pid_of upgrade-check-first)" == "$before" ]] || fail "the run ended before its profile could be read"
runs_as_packaged upgrade-check-first || fail "the upgrade took the running app's profile"
sudo systemctl stop upgrade-check-first

say "== The computer starts again before the package is configured"
sudo dpkg --force-downgrade --install "$OLD" >/dev/null 2>&1
sudo dpkg --unpack "$DEB" >/dev/null
# What a restart does to the profile: the kernel starts with none, and the
# system's own service loads each file in the folder.
sudo apparmor_parser --remove "$KEPT_FILE"
! loaded || fail "the profile stayed, so this checks nothing"
sudo systemctl reload apparmor
profile_is "started again" yes || fail "the system's start loaded no profile"
start_run upgrade-check-third "$LAUNCHER"
within 60 has_started upgrade-check-third 1 || fail "the app did not start"
runs_as_packaged upgrade-check-third || fail "the app is without its profile"
sudo systemctl stop upgrade-check-third
sudo dpkg --configure infinitary >/dev/null
profile_is "configured" yes || fail "the package left no profile"
[[ ! -e "$KEPT_FILE" ]] || fail "the installed package left its second profile file"

say "== A system with no profile"
sudo apparmor_parser --remove "$PROFILE_FILE"
sudo rm "$PROFILE_FILE"
profile_is "taken away" no || fail "the profile stayed"
start_run upgrade-check-bare "$LAUNCHER"
within 60 has_started upgrade-check-bare 1 || fail "the app does not start on a system with no profile"
say "the app starts"
sudo systemctl stop upgrade-check-bare

say "== The package is removed, then purged"
for action in --remove --purge; do
  sudo dpkg --install "$DEB" >/dev/null
  profile_is "installed" yes || fail "the package loaded no profile"
  sudo dpkg "$action" infinitary >/dev/null
  profile_is "$action" no || fail "dpkg $action left the profile"
done
say "passed"
