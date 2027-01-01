# Runs once, before anything else of a new virtual machine's own, from the disc
# the driver gave it:
#   sh first.sh <the disc's folder>
# The driver has no way in until the ssh below answers, so that comes first, and
# then /run/workenv.log says how the rest went, as start.pl's own output does.
disc=$1
log=/run/workenv.log
here=/workenv
umask 077
mkdir -p "$here"
cp "$disc/start.pl" "$disc/exec.pl" "$disc/refuse.pl" "$disc/settings" "$disc/authorized_keys" "$here/"

# A root whose password is locked is let in by no key either.
usermod -p '*' -s /bin/sh root
ssh-keygen -q -t ed25519 -N '' -f "$here/host_key"
cat >"$here/sshd_config" <<END
HostKey $here/host_key
AuthorizedKeysFile $here/authorized_keys
PermitRootLogin prohibit-password
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
PrintMotd no
AcceptEnv WORKENV_V_*
END
echo hv_sock >/etc/modules-load.d/workenv.conf
modprobe hv_sock
# Port 22 is systemd's own, which lets in the keys of the system's users.
cat >/etc/systemd/system/workenv-ssh.socket <<END
[Unit]
DefaultDependencies=no
After=systemd-modules-load.service
[Socket]
ListenStream=vsock::2222
Accept=yes
MaxConnections=1024
[Install]
WantedBy=sockets.target
END
cat >/etc/systemd/system/workenv-ssh@.service <<END
[Unit]
DefaultDependencies=no
CollectMode=inactive-or-failed
[Service]
ExecStart=-/usr/sbin/sshd -i -f $here/sshd_config
StandardInput=socket
StandardError=journal
RuntimeDirectory=sshd
RuntimeDirectoryPreserve=yes
END
# A weight keeps systemd from taking away the processor limits that start.pl sets beside its own.
# The machine turns itself off with its environment, whose lease may end with nothing alive outside.
cat >/etc/systemd/system/workenv.service <<END
[Unit]
DefaultDependencies=no
After=local-fs.target $2
Wants=$2
[Service]
CPUWeight=100
MemoryAccounting=yes
ExecStart=/bin/sh -c 'LC_ALL=C exec /usr/bin/perl $here/start.pl $here/settings >$log 2>&1'
ExecStopPost=/bin/sh -c 'test "\$\$SERVICE_RESULT" != success || systemctl poweroff --force --no-block'
[Install]
WantedBy=multi-user.target
END
# An allowed network that hands out no address must not hold up the work: systemd's own wait is two minutes.
wait=/etc/systemd/system/systemd-networkd-wait-online.service.d
mkdir -p "$wait"
printf '[Service]\nTimeoutStartSec=30\n' >"$wait/workenv.conf"
touch /etc/cloud/cloud-init.disabled
systemctl daemon-reload
systemctl mask --now --no-block ssh.service ssh.socket apt-daily.timer apt-daily-upgrade.timer
[ -n "$2" ] || systemctl mask --now --no-block systemd-networkd-wait-online.service
systemctl enable workenv-ssh.socket workenv.service
systemctl start --no-block workenv-ssh.socket

exec >"$log.first" 2>&1
fail() { echo "failed $1: $(tail -n 1 "$log.first")" >"$log"; exit 1; }
root=$(findmnt -no SOURCE /)
part=${root##*/}
growpart "/dev/$(lsblk -no PKNAME "$root")" "$(cat "/sys/class/block/$part/partition")"
# 1 says that the system has grown it already.
[ $? -le 1 ] || fail 'its disk'
resize2fs "$root" || fail 'its disk'
# The image is a disk that holds an archive and no file system.
for disk in /sys/class/block/sd?; do
  disk=/dev/${disk##*/}
  [ "$(dd if="$disk" bs=1 skip=257 count=5 2>/dev/null)" != ustar ] || image=$disk
done
[ -n "$image" ] || fail 'no disk has its image'
tar -b 2048 --numeric-owner --xattrs --xattrs-include='*' -xpf "$image" -C / || fail 'its image'
sync
systemctl start --no-block workenv.service
