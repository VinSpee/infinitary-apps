# Downloads that give way

A crewmate starts a download of a few gigabytes with `infinitary-load-axi run --download -- <program> [arguments]`.
While someone uses that computer, the download gives way to everything else on its link; with nobody there it runs at full speed.
The words a crewmate is served say so (`DOWNLOADS` in `src/core/pi/piResources.ts`),
as the rest of the line's words do only where that computer's scheduler is on ([heavy-runs.md](heavy-runs.md),
"When the scheduler is off").
The flag works with the scheduler on or off.
An Antigravity crewmate's words do not name it.

## Starting one

- **Alone**, `--download` starts the program at once.
  It asks the line for nothing, so it takes no place or room there, delays no other run and has no id to cancel.
- **Beside `--processors` and `--memory-mib`** the run waits in the line as any run does, and its download gives way once it starts.

The wrapper (`_paced` in `resources/axi-bin/infinitary-load-run`) asks the app for this computer's relay as the program starts (`infinitary-load-axi pace`), however long the run waited.
The relay is `infinitary-tailscale pace` (`tailscale-helper/pace/`), a mode of the Go helper the app already ships for each system, since an installed app has no Node a shell can run.
On macOS and Linux the relay runs in the run's own process group, starts the program there, hands it the caller's streams and ends with its status.
A program ended by a signal gives the shell's number for it, 128 plus the signal, and its crash stays its own to report.
On Windows only Git Bash can start its own programs, so the relay runs beside the program, prints the variables it needs and ends when the wrapper closes its input.
When the relay is missing or cannot start, the program starts as it would have without the flag, and one line on standard error says it runs at full speed.
A download inside a paced one goes through the relay it already has.

## What the relay does

It listens on `127.0.0.1` at a port the system picks, for this run alone, and ends with it.
The run gets `http_proxy`, `https_proxy` and `all_proxy` in both spellings and `NODE_USE_ENV_PROXY=1`; nothing else on the computer changes.

- **A password made for the run.**
  A request without it is answered 407 and nothing is carried.
  Git offers a proxy password that worked to the person's credential helper, so the run also gets an empty helper for the relay's address, and no keychain keeps one.
- **Nothing opened or kept.**
  Encrypted traffic passes as it came, and no host, address or content is written anywhere.
- **The person's own proxy stays.**
  The relay reads the run's proxy variables before it replaces them and goes on through that proxy, HTTP, HTTPS or SOCKS5, and goes straight to the hosts `NO_PROXY` names.
- **Loopback stays direct**, for the program and inside the relay.
- **Never a model's traffic.**
  Only the run's own program gets the variables ([architecture.md](architecture.md), "No proxy anywhere").

## How it decides the speed

The relay times one connection to the download's own server, or to the proxy it goes through, at most once a second, and compares it with that server's quickest of the last two minutes (`control.go`).
A download that takes parts from several servers is timed by one of them for as long as that one sends about as much as any other.

- Two answers in a row more than 40 ms over that quiet time, one more than 80 ms over, or a lost one, mean the link is full: the download drops to two thirds of what it really got.
- A link that queues little answers only slightly late; three such answers in a row while the download cannot reach its speed count the same.
- It then stays at two thirds of what the link held when it was last full, and looks for more every 30 seconds.
  One late answer can come from anything, so it looks again 4 seconds after the first one and waits twice as long after each look that finds no more.
- When someone comes back, it drops at once to two thirds of what it was getting.
  If that was much more than the link was known to hold, the early looks start again.
- It is never held below 256 KB a second.
- A server slower than the link is not cut: its download keeps its own speed.

It slows its reads, and the sender's own flow control does the rest.

## Whether someone is there

The app writes `away` or `in-use` with the time into `<load folder>/downloads/presence` every two seconds,
and stops after five passes in a row with no relay asking (`src/core/placed/downloadPresence.ts`).
It counts passes and not the clock, so a download goes on being told after the computer slept.
A relay runs at full speed only on a whole, fresh `away`.
A word that is missing,
over six seconds old,
from the future or cut short counts as in use,
so a computer that cannot tell,
such as a Linux server with no screen,
and an app that is not running both do too.
A change takes effect within ten seconds, and an app restart neither ends a download nor changes that.

- A computer that runs work answers for itself.
- On the first mate's computer someone at any connected window or phone counts too (`SomeoneHere.anywhere`), since what they see comes over that computer's link.

## What does not give way

- **Uploads.**
- **Git with the project's own host**, where the app holds the sign-in ([forge.md](forge.md)).
  Those clones and fetches reach the app over loopback, and the app's own connection brings them.
  Git with any other host gives way.
- **Tart and Docker image pulls**, and any other program that does not read the proxy variables.
  When a program ran for five seconds and sent nothing through the relay, one line on standard error says so.
- **A run behind a proxy on the computer itself.**
  It answers at once however full the link is, so the download runs at full speed and says why; so does one behind a kind of proxy the relay cannot follow.
- **A crewmate's shell in a container.**
  The app's command tool there refuses the wrapper, as it does for every heavy run.
- **A computer on an older Infinitary.**
  Its wrapper refuses the flag in plain words, and nothing starts.
- **A link that drops data instead of queueing it.**
  The download gives way less there, and everything else on the link can stay slow at times, as it does without the relay.
  Measured on an 11.6 MB/s link with 60 ms of queue, on macOS, Windows and Linux:
  a 2.4 MB list that takes 0.7 seconds alone typically took 1.4 to 2.2 seconds beside a paced download and 1.9 to 4.8 beside an unpaced one.
  The paced download kept 77 to 88% of the link, but about three times as many packets were dropped.
  Forty paced downloads in a row came to their end whole there, ten of them from a server on Linux's own network stack.
  Not tried: a download on Windows from a real server over such a link, and a fault so rare that ten downloads in a row can miss it.
- **A slow link asked for much at once.**
  Below about 5 MB a second, back-to-back loads leave the download less than half the link.

## Checks

- `tailscale-helper/pace/rules_test.go` holds the rules that stand in every case:
  every byte arrives once and in order over generated transfers,
  everything but a fresh `away` counts as in use,
  no order of answers takes the speed under the floor or makes a read wait longer than the floor allows,
  and nothing is carried without the password.
  It also runs the control over a link that queues, in virtual time, and with one late or lost answer in each of its first 15 seconds.
- `tailscale-helper/pace/relay_test.go` runs programs through the relay: the person's proxy, an exit status and signals passed on, and a presence change.
- `src/core/placed/downloadPresence.bounded.test.ts` tries every answer a computer, window and phone can give.
- `src/core/placed/loadDownload.integration.test.ts` runs the real wrapper through the task channel, with a stand-in relay, beside a full line.
- `src/core/placed/loadDownload.windows.integration.test.ts` runs only on Windows,
  in the Windows check's tests job:
  a native program and a Git Bash script beside a stand-in relay that must end with them.
