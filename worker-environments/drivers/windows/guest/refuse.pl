# Refuses the calls that reach past an environment, for start.pl and exec.pl.
#
# A socket of Hyper-V's own kind, AF_VSOCK, leads to Windows, and no namespace
# covers one. Behind one, WSL serves every drive of the PC as the person,
# whatever wsl.conf says of drives.
use strict;
use warnings;
use POSIX ();

use constant { SET_SECCOMP => 22, FILTER => 2, IO_URING_SETUP => 425, OTHER_NUMBERS => 0x40000000, AF_VSOCK => 40, SOCKETCALL_SOCKET => 1 };
use constant { LOAD => 0x20, SAME => 0x15, AT_LEAST => 0x35, ANSWER => 0x06, REFUSED => 0x00050001, ALLOWED => 0x7fff0000 };
# Where a filter finds the call's number, its processor's kind and the lower half of its first word.
use constant { NUMBER => 0, KIND => 4, FIRST => 16 };

# Holds from now on for this process and all it starts, whoever they become. It
# needs the environment's root, and not the "no new privileges" that would break sudo inside.
sub refuse_calls {
  my $intel = (POSIX::uname())[4] eq 'x86_64';
  # Each kind of program the processor runs: its kind, and its numbers for socket and socketcall.
  my @kinds = $intel ? ([0xc000003e, 41, ~0], [0x40000003, 359, 102]) : ([0xc00000b7, 198, ~0], [0x40000028, 281, 102]);
  my @steps = [LOAD, 0, 0, KIND];
  # The two middle words are how many steps to pass over when it holds and when it does not.
  push @steps,
    [SAME, 0, 11, $_->[0]],
    [LOAD, 0, 0, NUMBER],
    # What io_uring opens passes no filter.
    [SAME, 7, 0, IO_URING_SETUP],
    # The x32 programs of a 64-bit Intel kernel count anew from here.
    [AT_LEAST, 6, 0, OTHER_NUMBERS],
    [SAME, 0, 2, $_->[1]],
    [LOAD, 0, 0, FIRST],
    [SAME, 3, 4, AF_VSOCK],
    # Its other words are behind a pointer, which no filter can follow, so it opens no socket of any kind.
    [SAME, 0, 3, $_->[2] & 0xffffffff],
    [LOAD, 0, 0, FIRST],
    [SAME, 0, 1, SOCKETCALL_SOCKET],
    [ANSWER, 0, 0, REFUSED],
    [ANSWER, 0, 0, ALLOWED]
    for @kinds;
  push @steps, [ANSWER, 0, 0, REFUSED];
  my $filter = join('', map { pack('SCCL', @$_) } @steps);
  my $program = pack('S x![P] P', scalar(@steps), $filter);
  return syscall($intel ? 157 : 167, SET_SECCOMP, FILTER, $program, 0, 0) == 0;
}

1;
