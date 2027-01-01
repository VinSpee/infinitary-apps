# Runs one command in an environment, from the trusted side of it:
#   perl exec.pl <settings file> <for> <count> [NAME]... <command> [argument]...
# The value of the nth NAME, from 0, is in WORKENV_V_n, so a name can never
# steer this script and no command line holds a value. This process's own
# streams become the command's, and its exit code comes back; 125 says that
# the environment is not running. Over ssh 255 is also a lost connection, so a
# command's own 255 leaves a file named by the word in WORKENV_V_END.
# <for> is "task", which starts in the workspace, or "driver" or "root", which start at the root.
# start.pl started the environment, and says what is where.
use strict;
use warnings;
use Errno ();
use Fcntl qw(:flock);
use POSIX ();
require(__FILE__ =~ s{[^/]+$}{refuse.pl}r);

my ($file, $for, @words) = @ARGV;
my @names = splice(@words, 0, shift @words);
my $end = $ENV{WORKENV_V_END} // '';
my @values = map { $ENV{"WORKENV_V_$_"} // '' } 0 .. $#names;

# start.pl reads the same file: NUL-ended "name=value" words.
my (%set, @image_env);
open(my $in, '<', $file) or POSIX::_exit(125);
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
my $shift = $set{shift};

my $intel = (POSIX::uname())[4] eq 'x86_64';
my %call = $intel
  ? (setns => 308, setgroups => 116, prctl => 157)
  : (setns => 268, setgroups => 159, prctl => 167);
use constant { PR_SET_PDEATHSIG => 1, PR_SET_DUMPABLE => 4, CLONE_NEWUSER => 0x10000000, TERM => 15 };

# Until the command itself runs, no program inside may look into this process or
# take it over: having joined their users, it is still the outer root.
syscall($call{prctl}, PR_SET_DUMPABLE, 0, 0, 0, 0) == 0 or POSIX::_exit(125);

# Over ssh the connection's own process is the parent, and does not end what it
# started when the connection does.
my $parent = getppid();
syscall($call{prctl}, PR_SET_PDEATHSIG, TERM, 0, 0, 0);
POSIX::_exit(143) if getppid() != $parent;

open(my $pid, '<', "$set{run}/pid") or POSIX::_exit(125);
my $keeper = <$pid> // POSIX::_exit(125);
close($pid);
my @spaces;
for my $space (qw(ipc uts net pid mnt)) {
  open(my $one, '<', "/proc/$keeper/ns/$space") or POSIX::_exit(125);
  push @spaces, $one;
}
open(my $users, '<', "/proc/$keeper/ns/user") or POSIX::_exit(125);
# A number is used again once its process has ended, so the first look may have been at another's.
open(my $again, '<', "$set{run}/pid") or POSIX::_exit(125);
POSIX::_exit(125) if (<$again> // '') ne $keeper;

# A group of its own holds the command and everything it starts, however that
# leaves its parent, and is inside the group that holds the environment's size.
my $group = "$set{cgroup}/exec-$$-" . time();
# Until its command is in it, a new group is as empty as one that is over, which others clear away.
open(my $starting, '>', "$set{run}/groups") or POSIX::_exit(125);
flock($starting, LOCK_SH) or POSIX::_exit(125);
mkdir($group) or POSIX::_exit(125);
open(my $joins, '>', "$group/cgroup.procs") or POSIX::_exit(125);
# The files must open again by name inside, as /dev/stderr does.
chown($shift, $shift, *STDIN, *STDOUT, *STDERR);

# The watcher ends the command when this process is gone without a word: its
# reading end then closes, whoever ended it.
pipe(my $watches, my $alive) or POSIX::_exit(125);
my $watcher = fork() // POSIX::_exit(125);
if (!$watcher) {
  syscall($call{prctl}, PR_SET_PDEATHSIG, 0, 0, 0, 0);
  POSIX::setsid();
  $SIG{$_} = 'IGNORE' for qw(TERM INT HUP);
  close($alive);
  close($joins);
  close($starting);
  open(STDIN, '<', '/dev/null');
  open(STDOUT, '>', '/dev/null');
  open(STDERR, '>', '/dev/null');
  my $said = sysread($watches, my $word, 1);
  if (!$said) {
    for my $turn (1 .. 10) {
      open(my $members, '<', "$group/cgroup.procs") or last;
      my @left = <$members>;
      last if !@left;
      if ($turn == 1) { kill('TERM', $_ + 0) for @left }
      select(undef, undef, undef, 0.1);
    }
    if (open(my $end, '>', "$group/cgroup.kill")) { print $end 1; close($end) }
    for (1 .. 50) { last if rmdir($group); select(undef, undef, undef, 0.1) }
  }
  # What a command left running keeps its group, and a later exec finds it empty.
  rmdir($group);
  open(my $clears, '>', "$set{run}/groups") or POSIX::_exit(0);
  if (flock($clears, LOCK_EX | LOCK_NB)) { rmdir($_) for glob("$set{cgroup}/exec-*") }
  POSIX::_exit(0);
}
close($watches);

# From here on every path is one of the environment's own.
opendir(my $run, $set{run}) or POSIX::_exit(125);
for my $space (@spaces) {
  syscall($call{setns}, fileno($space), 0) == 0 or POSIX::_exit(125);
}
my $child = fork() // POSIX::_exit(125);
if (!$child) {
  close($alive);
  # What become() reads can be a link of a program inside, which leads through this process's own handles.
  closedir($run);
  # As this process ends, WSL ends the rest of its session, and with it what a command has just left running.
  POSIX::setsid();
  syswrite($joins, '0') or POSIX::_exit(125);
  close($joins);
  flock($starting, LOCK_UN);
  close($starting);
  syscall($call{setns}, fileno($users), CLONE_NEWUSER) == 0 or POSIX::_exit(125);
  refuse_calls() or POSIX::_exit(125);
  become();
  %ENV = (PATH => '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME => home());
  for my $one (@image_env) {
    my ($name, $value) = split(/=/, $one, 2);
    $ENV{$name} = $value;
  }
  $ENV{$names[$_]} = $values[$_] for 0 .. $#names;
  # No shell stands before the command, since one would set some of its variables anew.
  if (!chdir($for eq 'task' ? $ENV{WORKENV_WORKSPACE} : '/')) { print STDERR "the workspace: $!\n"; POSIX::_exit(1) }
  { no warnings 'exec'; exec { $words[0] } @words }
  print STDERR "$words[0]: $!\n";
  POSIX::_exit($!{ENOENT} ? 127 : 126);
}
close($joins);
close($starting);
waitpid($child, 0);
my $status = $?;
my $code = $status & 127 ? 128 + ($status & 127) : $status >> 8;
# Its first process gone, an environment ends every other one with it.
my $stopped = !kill(0, $keeper);
syswrite($alive, '.');
POSIX::_exit(125) if $stopped;
if ($code == 255 && $end =~ /^[0-9a-f-]+$/) { chdir($run) && open(my $mark, '>', "end-$end") }
POSIX::_exit($code);

# The image's own user, by name or number, as an engine reads it: "user", "user:group" or their numbers.
my ($uid, $gid, $home);
sub lines {
  open(my $in, '<', $_[0]) or return;
  return map { chomp; [split(/:/, $_, -1)] } <$in>;
}
sub become {
  my ($user, $group) = split(/:/, $for eq 'root' ? '' : $set{user} // '');
  ($uid, $gid, $home) = (0, 0, undef);
  $user = '0' if !defined $user || $user eq '';
  my ($known) = grep { @$_ > 5 && ($_->[0] eq $user || $_->[2] eq $user) } lines('/etc/passwd');
  if ($known) { ($uid, $gid, $home) = @$known[2, 3, 5] }
  elsif ($user =~ /^\d+$/) { $uid = $user }
  else { print STDERR "the image names a user it does not have\n"; POSIX::_exit(126) }
  my @more = $known ? map { $_->[2] } grep { @$_ > 3 && ",$_->[3]," =~ /,\Q$known->[0]\E,/ } lines('/etc/group') : ();
  if (defined $group && $group ne '') {
    my ($named) = grep { @$_ > 2 && $_->[0] eq $group } lines('/etc/group');
    $gid = $named ? $named->[2] : $group;
    @more = ();
  }
  my $packed = pack('L*', map { $_ + 0 } @more);
  syscall($call{setgroups}, scalar(@more), $packed) == 0 or POSIX::_exit(125);
  POSIX::setgid($gid + 0) // POSIX::_exit(125);
  POSIX::setuid($uid + 0) // POSIX::_exit(125);
}
sub home { return $home || ($uid ? '/' : '/root') }
