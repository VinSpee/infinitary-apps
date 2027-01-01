#!/bin/bash
# The Ubuntu and Fedora packages' removal script (electron-builder.linux.yml):
# electron-builder 26.15.3's own templates/linux/after-remove.tpl, with its
# command link and the AppArmor step changed and steps added between them,
# marked below. electron-builder fills in each dollar-brace name it knows and
# refuses any other, so the added steps write their shell variables without
# braces.

# Delete the link to the binary
# update-alternatives --remove <name> <path>: 'path' must be the registered alternative binary,
# not the generic symlink — see https://man7.org/linux/man-pages/man1/update-alternatives.1.html
# Changed: the command's alternative is the package's launcher
# (after-install.tpl).
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${executable}' '/opt/${sanitizedProductName}/resources/launcher/${executable}'
else
    rm -f '/usr/bin/${executable}'
fi

# Added: the links after-install.tpl left at Firstmate 3000's program path go
# with this package on a removal alone - the Ubuntu package's remove or
# purge, the Fedora package's 0 - never on an upgrade, and only while they
# still lead into this package's folder (docs/linux-packages.md, "The old
# program path").
case "$1" in
    0|remove|purge)
        for OLD in /usr/bin/firstmate-3000 /opt/firstmate-3000/firstmate-3000; do
            case "$(readlink "$OLD" 2>/dev/null)" in
                '/opt/${sanitizedProductName}/'*) rm -f "$OLD" ;;
            esac
        done
        rmdir /opt/firstmate-3000 2>/dev/null || true
        ;;
esac

# Added: the command links after-install.tpl made go on a removal alone,
# and only while they still lead into this package's folder
# (docs/linux-packages.md, "Your own command").
case "$1" in
    0|remove|purge)
        for LINK in /usr/bin/infinitary-axi /usr/bin/infinitary-inbox-axi; do
            case "$(readlink "$LINK" 2>/dev/null)" in
                '/opt/${sanitizedProductName}/'*) rm -f "$LINK" ;;
            esac
        done
        ;;
esac

# Added: each rule infinitary-allow-updates wrote, which lets an account run
# this package's updater with no password, goes with this package on a
# removal alone, never on an upgrade; only a file whose first line is that
# command's own is taken (docs/linux-packages.md, "Updates with no password").
case "$1" in
    0|remove|purge)
        for RULE in /etc/sudoers.d/infinitary-*; do
            [ -f "$RULE" ] || continue
            case "$(head -n 1 "$RULE")" in
                '# Infinitary: updates with no password for '*) rm -f "$RULE" ;;
            esac
        done
        ;;
esac

# Remove and unload apparmor profile.
# Changed: on a removal alone, never on an upgrade. dpkg runs this script
# after it unpacked the new package and before that package's install script
# loads the profile, and a program that is running when its profile is
# unloaded does not get it back (docs/linux-packages.md, "The profile over an
# upgrade"). The second file is there where an upgrade never finished
# (packaging/linux/scripts/before-install.sh).
case "$1" in
    0|remove|purge)
        for APPARMOR_PROFILE_DEST in '/etc/apparmor.d/${executable}' '/etc/apparmor.d/${executable}-upgrade'; do
            [ -f "$APPARMOR_PROFILE_DEST" ] || continue
            # Unload the profile from the running kernel before deleting the file so the
            # policy is not left enforced until the next reboot.  Mirror the chroot guard
            # used in the after-install script — live AppArmor operations are not
            # meaningful inside a chroot.
            # https://wiki.debian.org/AppArmor/HowToUse
            if [ -s "$APPARMOR_PROFILE_DEST" ] && apparmor_status --enabled > /dev/null 2>&1; then
                if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
                    apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
                fi
            fi
            rm -f "$APPARMOR_PROFILE_DEST"
        done
        ;;
    # Added: an upgrade dpkg gave up while it unpacked gets its profile's file back.
    abort-upgrade)
        if [ -f '/etc/apparmor.d/${executable}-upgrade' ]; then
            mv -f '/etc/apparmor.d/${executable}-upgrade' '/etc/apparmor.d/${executable}'
        fi
        ;;
esac
