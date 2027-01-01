#!/bin/sh
# The Ubuntu package's pre-install script (electron-builder.linux.yml). On an
# upgrade, dpkg runs it before it unpacks anything, and then the earlier
# version's removal script, which up to 0.8.24 unloads the AppArmor profile
# that infinitary's file holds, then deletes the file. An empty file names no
# profile, so that script unloads none (docs/linux-packages.md, "The profile
# over an upgrade").
#
# The profile itself waits in a second file beside it, which the system loads
# at its start like any other there, until the install script writes the first
# again. The first stays until then, since an earlier version's launcher looks
# for it. An empty one was emptied by an upgrade that never finished, whose
# second file is the good one.
PROFILE=/etc/apparmor.d/infinitary
KEPT=/etc/apparmor.d/infinitary-upgrade
if [ "$1" = upgrade ] && [ -s "$PROFILE" ]; then
  cp -p "$PROFILE" "$KEPT" && sync "$KEPT" && : > "$PROFILE"
fi
exit 0
