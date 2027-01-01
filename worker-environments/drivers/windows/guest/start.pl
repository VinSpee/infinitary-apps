# Starts an environment inside the Linux made for it, a WSL distribution or a
# virtual machine, and stays until it ends:
#   perl start.pl <settings file>
# That Linux's own files are the driver's and never the task's. The task's
# image is a folder in it, and what runs from there has namespaces, a size and
# a user range of its own: its root is nobody outside it, so it can change no
# file, process or setting there. Every WSL distribution shares one kernel, so
# there this is what stands between two tasks.
#
# Writes one line to its output: "ready", or why it could not start.
use strict;
use warnings;
no warnings 'exec';
use Fcntl qw(:flock);
use POSIX ();
use Socket;
require(__FILE__ =~ s{[^/]+$}{refuse.pl}r);

my ($file) = @ARGV;
$| = 1;
umask(0022);
sub fail { print "failed $_[0]\n"; POSIX::_exit(1) }

# exec.pl reads the same file: NUL-ended "name=value" words.
my (%set, @image_env);
open(my $in, '<', $file) or fail("its settings cannot be read: $!");
{
  local $/ = "\0";
  while (my $word = <$in>) {
    chomp $word;
    my ($name, $value) = split(/=/, $word, 2);
    if ($name eq 'env') { push @image_env, $value }
    else { $set{$name} = $value }
  }
}
close($in);

my $intel = (POSIX::uname())[4] eq 'x86_64';
my %call = $intel
  ? (mount => 165, umount2 => 166, pivot_root => 155, unshare => 272, sethostname => 170, setgroups => 116, prctl => 157, mknod => 133)
  : (mount => 40, umount2 => 39, pivot_root => 41, unshare => 97, sethostname => 161, setgroups => 159, prctl => 167, mknodat => 33);
use constant {
  RDONLY => 1, NOSUID => 2, NODEV => 4, NOEXEC => 8, BIND => 4096, REC => 16384, PRIVATE => 1 << 18, DETACH => 2,
  NEWNS => 0x00020000, NEWUTS => 0x04000000, NEWIPC => 0x08000000, NEWUSER => 0x10000000, NEWPID => 0x20000000, NEWNET => 0x40000000,
  PR_SET_PDEATHSIG => 1, KILL => 9, AT_FDCWD => -100,
};

mkdir($set{run});
open(my $lock, '>', "$set{run}/lock") or fail("its lock: $!");
# Two callers may start it at once. One does, and the other waits for it.
if (!flock($lock, LOCK_EX | LOCK_NB)) {
  until (-e "$set{run}/pid") {
    fail('another start of it ended') if flock($lock, LOCK_EX | LOCK_NB);
    select(undef, undef, undef, 0.1);
  }
  print "ready\n";
  POSIX::_exit(0);
}
unlink("$set{run}/pid");

# The size first, so that nothing of the task ever runs without it.
sub put { my ($path, $text) = @_; open(my $out, '>', $path) or return 0; my $wrote = syswrite($out, $text); return defined $wrote && close($out) }
sub get { open(my $in, '<', $_[0]) or return ''; local $/; return <$in> // '' }
my $groups = '/sys/fs/cgroup';
my $has = get("$groups/cgroup.controllers");
fail('this Linux cannot limit processors and memory') if $has !~ /\bcpu\b/ || $has !~ /\bmemory\b/;
my $processors = () = get('/proc/cpuinfo') =~ /^processor\s*:/mg;
my ($memory) = get('/proc/meminfo') =~ /^MemTotal:\s+(\d+)/m;
fail("its machine has $processors processors") if $set{cpus} > $processors;
fail('its machine has ' . int($memory / 1024) . ' MiB of memory') if $set{memory} * 1024 > $memory;
put("$groups/cgroup.subtree_control", "+$_") for qw(cpu memory);
my $group = $set{cgroup};
mkdir($group);
put("$group/cpu.max", int($set{cpus} * 100_000) . ' 100000') or fail("its processors: $!");
put("$group/memory.max", $set{memory} * 1024 * 1024) or fail("its memory: $!");
put("$group/memory.swap.max", '0');

my $shift = $set{shift};
pipe(my $told, my $tells) or fail("a pipe: $!");
pipe(my $asked, my $asks) or fail("a pipe: $!");
my $stage = fork() // fail("a process: $!");
if (!$stage) {
  close($told);
  close($asks);
  my $stop = sub { syswrite($tells, "failed $_[0]: $!\n"); POSIX::_exit(1) };
  syscall($call{prctl}, PR_SET_PDEATHSIG, KILL, 0, 0, 0);
  put("$group/cgroup.procs", '0') or $stop->('its size');
  syscall($call{unshare}, NEWNS | NEWUTS | NEWIPC | NEWPID | ($set{network} eq 'machine' ? 0 : NEWNET)) == 0 or $stop->('its own namespaces');
  my $first = fork() // $stop->('its first process');
  if ($first) {
    syswrite($tells, "pid $first\n");
    close($tells);
    waitpid($first, 0);
    POSIX::_exit(0);
  }
  first($stop);
}
close($tells);
close($asked);

my ($pid, $waits, $network, $handed);
while (my $line = <$told>) {
  chomp $line;
  if ($line =~ /^pid (\d+)$/) { $pid = $1 }
  elsif ($line eq 'spaces') { $waits = 1 }
  elsif ($line eq 'exec') { $handed = 1 }
  else { fail($line =~ s/^failed //r) }
  # Two processes say these, in either order.
  if ($pid && $waits) {
    $waits = 0;
    # Its user range, which only a process outside it may set.
    put("/proc/$pid/uid_map", "0 $shift 65536") && put("/proc/$pid/gid_map", "0 $shift 65536") or fail("its users: $!");
    if ($set{network} eq 'open') { $network = network($pid) }
    syswrite($asks, "go\n");
  }
}
# The pipe closed as the first process became the image's own shell, or died before that.
fail('its first process ended') if !$handed;
put("$set{run}/pid.new", $pid) && rename("$set{run}/pid.new", "$set{run}/pid") or fail("its number: $!");
print "ready\n";
waitpid($stage, 0);
unlink("$set{run}/pid");
kill('KILL', $network) if $network;
put("$group/cgroup.kill", '1');
POSIX::_exit(0);

sub device {
  my ($path, $number) = @_;
  return $intel ? syscall($call{mknod}, $path, 020666, $number) : syscall($call{mknodat}, AT_FDCWD, $path, 020666, $number);
}

# A network of its own, out of which its programs reach the world and nothing
# reaches them: distributions share one, where another task would reach every
# port this one opens.
sub network {
  my ($of) = @_;
  if (!-e '/dev/net/tun') {
    mkdir('/dev/net');
    device('/dev/net/tun', 10 << 8 | 200) == 0 or fail("its network's device: $!");
  }
  pipe(my $up, my $says) or fail("a pipe: $!");
  my $child = fork() // fail("a process: $!");
  if (!$child) {
    syscall($call{prctl}, PR_SET_PDEATHSIG, KILL, 0, 0, 0);
    $^F = 255;
    open(my $kept, '>&', $says);
    open(STDOUT, '>', "$set{run}/network.log");
    open(STDERR, '>&', \*STDOUT);
    # By its path, since by its process slirp4netns would enter the task's users first and lose its right to the network.
    exec($set{slirp}, '--configure', '--mtu=65520', '--disable-host-loopback', '--ready-fd=' . fileno($kept), '--netns-type=path', "/proc/$of/ns/net", 'tap0');
    POSIX::_exit(1);
  }
  close($says);
  sysread($up, my $word, 1) or fail('its network: ' . (get("$set{run}/network.log") =~ s/\n/ /gr));
  return $child;
}

# The first process of the environment. Every path it mounts at is looked up
# with the image's folder as the root, since the task may have put a link there.
sub first {
  my ($stop) = @_;
  my $mount = sub {
    my ($from, $at, $type, $flags, $more) = @_;
    # syscall takes no constant word, since it might write to it.
      my ($f, $a, $t, $m) = ($from, $at, $type, $more // '');
    syscall($call{mount}, $f, $a, $t, $flags, $m) == 0 or $stop->("mounting $at");
  };
  my $folder = sub { mkdir($_[0], 0755); -d $_[0] or $stop->("the folder $_[0]") };
  $mount->('none', '/', '', REC | PRIVATE);
  $mount->($set{root}, $set{root}, '', BIND);
  open(my $outer, '<', '/') or $stop->('the root');
  open(my $size, '<', $group) or $stop->('its size');
  my $size_at = '/proc/self/fd/' . fileno($size);
  chdir($set{root}) && chroot('.') or $stop->('the image');

  $folder->($_) for qw(/proc /sys /dev /tmp);
  $mount->('proc', '/proc', 'proc', NOSUID | NODEV | NOEXEC);
  $mount->('sysfs', '/sys', 'sysfs', NOSUID | NODEV | NOEXEC | RDONLY);
  $mount->($size_at, '/sys/fs/cgroup', '', BIND);
  $mount->('none', '/sys/fs/cgroup', '', 32 | BIND | RDONLY | NOSUID | NODEV | NOEXEC);
  $mount->('tmpfs', '/dev', 'tmpfs', NOSUID, "mode=755,size=65536k,uid=$shift,gid=$shift");
  umask(0);
  my %devices = (null => [1, 3], zero => [1, 5], full => [1, 7], random => [1, 8], urandom => [1, 9], tty => [5, 0]);
  for my $name (sort keys %devices) {
    device("/dev/$name", $devices{$name}[0] << 8 | $devices{$name}[1]) == 0 or $stop->("the device $name");
  }
  umask(0022);
  $folder->($_) for qw(/dev/pts /dev/shm);
  $mount->('devpts', '/dev/pts', 'devpts', NOSUID | NOEXEC, 'newinstance,ptmxmode=0666,mode=0620,gid=' . ($shift + 5));
  $mount->('tmpfs', '/dev/shm', 'tmpfs', NOSUID | NODEV, 'mode=1777,size=65536k');
  symlink($_->[0], $_->[1]) for ['pts/ptmx', '/dev/ptmx'], ['/proc/self/fd', '/dev/fd'], ['/proc/self/fd/0', '/dev/stdin'], ['/proc/self/fd/1', '/dev/stdout'], ['/proc/self/fd/2', '/dev/stderr'];

  # Out of the chroot, and then the image's folder is the only root there is.
  chdir($outer) && chroot('.') && chdir($set{root}) or $stop->('the way back');
  my ($new, $old) = ('.', '.');
  syscall($call{pivot_root}, $new, $old) == 0 or $stop->('the new root');
  syscall($call{umount2}, $old, DETACH) == 0 or $stop->('the old root');
  chdir('/') or $stop->('the new root');

  my $host = $set{host};
  syscall($call{sethostname}, $host, length($host)) == 0 or $stop->('its name');
  if ($set{network} ne 'machine') {
    socket(my $any, AF_INET, SOCK_DGRAM, 0) or $stop->('its loopback');
    my $up = pack('a16s x22', 'lo', 0x41);
    ioctl($any, 0x8914, $up) or $stop->('its loopback');
  }

  syscall($call{unshare}, NEWUSER) == 0 or $stop->('its users');
  syswrite($tells, "spaces\n");
  <$asked> // POSIX::_exit(1);
  my $none = '';
  syscall($call{setgroups}, 0, $none) == 0 or $stop->('its groups');
  POSIX::setgid(0) // $stop->('its group');
  POSIX::setuid(0) // $stop->('its user');
  refuse_calls() or $stop->('its refused calls');
  syscall($call{prctl}, PR_SET_PDEATHSIG, KILL, 0, 0, 0);
  POSIX::setsid();
  %ENV = (PATH => '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME => '/root');
  for my $one (@image_env) {
    my ($name, $value) = split(/=/, $one, 2);
    $ENV{$name} = $value;
  }
  open(STDIN, '<', '/dev/null');
  open(STDOUT, '>', '/dev/null');
  open(STDERR, '>', '/dev/null');
  syswrite($tells, "exec\n");
  exec('/bin/sh', '-c', $set{keeper}, 'workenv', split(/ /, $set{args} // ''));
  $stop->('the image has no /bin/sh');
}
