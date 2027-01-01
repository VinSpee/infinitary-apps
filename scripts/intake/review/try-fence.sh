#!/usr/bin/env bash
# Linux only, on a hosted machine that is thrown away: runs each try ./try.ts laid out, one after
# another, as an account of its own that sees main's files with that try's edits over them, no
# network, no other program, no home or temporary folder of this job, and gains no rights. What a
# model wrote runs here, and it read a stranger's words, so nothing it does may outlast its try.
#
#   try-fence.sh <root> <ran>
#     <root> holds main's files with their packages at main/ and each try at <n>/. What a run
#     printed and how it ended is kept in <ran>/<n>/, by this job's own account.
set -euo pipefail

root="$1"
ran="$2"
node="$(readlink -f "$(command -v node)")"
view=/srv/main
account=tries

# Said before the folder closes to this job's own account.
for why in "$root"/[0-9]/why; do
  [ -e "$why" ] || continue
  at="$(basename "$(dirname "$why")")"
  mkdir -p "$ran/$at"
  cp "$why" "$ran/$at/why"
done

sudo useradd --system --no-create-home --shell /usr/sbin/nologin "$account"
sudo mkdir -p "$view"
# The account may change main's files in its own view, where a change goes to its try's folder.
sudo chown -R "$account:$account" "$root"
# It cannot reach the files under that view: only root passes this folder.
sudo chown root:root "$root"
sudo chmod 700 "$root"

# Runs a command inside the fence, over the edits of folder $1.
fenced() {
  local folder="$1" ended=0
  shift
  sudo mkdir -p "$root/$folder/upper" "$root/$folder/work"
  sudo chown "$account:$account" "$root/$folder/upper"
  sudo timeout --signal=KILL "${TRY_SECONDS:-240}" \
    unshare --mount --net --pid --ipc --uts --fork --kill-child --mount-proc \
    bash -c '
      set -eu
      root="$1" folder="$2" view="$3" account="$4" node="$5"
      shift 5
      # With -n, mount keeps no note of its own in /run.
      mount -n -t overlay overlay -o "lowerdir=$root/main,upperdir=$root/$folder/upper,workdir=$root/$folder/work" "$view"
      for hidden in /home /root /run /mnt /tmp /var/tmp /dev/shm; do mount -n -t tmpfs -o mode=1777,size=2g tmpfs "$hidden"; done
      # Whatever folder this machine leaves open to all: only the view and the folders above take a write.
      mount -n -o remount,bind,ro /
      ip link set lo up
      cd "$view"
      ulimit -c 0 -u 2048
      exec setpriv --reuid="$account" --regid="$account" --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all \
        env -i PATH="$(dirname "$node"):/usr/bin:/bin" HOME=/tmp TMPDIR=/tmp LANG=C.UTF-8 CI=true NO_COLOR=1 "$@"
    ' fence "$root" "$folder" "$view" "$account" "$node" "$@" < /dev/null || ended=$?
  # The change of account takes away what --kill-child relies on, and a run may leave the group that
  # timeout ends: its first process ends here with all it started, before anyone waits on its output.
  sudo pkill --signal KILL --uid "$account" || true
  return "$ended"
}

# Fails the job when the fence does not hold, before any try starts. The first line says it can run at all.
if [ "$(fenced probe node -e 'console.log("ready")')" != ready ]; then
  echo "::error::Nothing can run behind the fence."
  exit 1
fi
# shellcheck disable=SC2016 # The shell behind the fence reads these, not this one.
holds='
  [ "$(id -u)" != 0 ] || { echo "it runs as root"; exit 1; }
  ! sudo -n true 2> /dev/null || { echo "it can use sudo"; exit 1; }
  seen="$(find /home /root /run /mnt -mindepth 1 2>&1 | head -3)"
  [ -z "$seen" ] || { echo "it sees another folder of this machine, $seen"; exit 1; }
  ! ls "$1" > /dev/null 2>&1 || { echo "it reaches the files under its view"; exit 1; }
  [ "$(ls -d /proc/[0-9]* | wc -l)" -lt 10 ] || { echo "it sees other programs"; exit 1; }
  [ -z "$(ip -o link show up | grep -v " lo:")" ] || { echo "it has a network"; exit 1; }
  ! curl --silent --max-time 5 --output /dev/null https://api.github.com || { echo "it reaches the internet"; exit 1; }
  ! touch /srv/written /var/written 2> /dev/null || { echo "it writes outside its view"; exit 1; }
  touch src/written && [ -e src/written ] || { echo "it cannot change its own view"; exit 1; }
'
if ! said="$(fenced probe bash -c "$holds" probe "$root")"; then
  echo "::error::The fence does not hold: $said"
  exit 1
fi
# What one run wrote, the next must not see.
if [ "$(fenced probe-again bash -c '[ -e src/written ] && echo kept || echo gone')" != gone ]; then
  echo "::error::What one run writes reaches the next."
  exit 1
fi
# A run that leaves its group ends with its time too.
SECONDS=0
said="$(TRY_SECONDS=5 fenced probe setsid bash -c 'echo left; sleep 30')" || true
if [ "$said" != left ] || [ "$SECONDS" -ge 30 ]; then
  echo "::error::What one run starts outlasts its time."
  exit 1
fi

for at in 1 2 3; do
  sudo test -e "$root/$at/test" || continue
  mkdir -p "$ran/$at"
  test="$(sudo cat "$root/$at/test")"
  set +e
  fenced "$at" node node_modules/vitest/vitest.mjs run "$test" 2>&1 | tail -c 20000 > "$ran/$at/printed"
  code="${PIPESTATUS[0]}"
  set -e
  echo "$code" > "$ran/$at/code"
  echo "Try $at ended with $code."
done
