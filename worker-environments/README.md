# Worker Environment Protocol

Draft 0.1 · [MIT licence](LICENSE) · [Changes and versions](GOVERNANCE.md)

The Worker Environment Protocol is the contract between an agent orchestrator and a driver that provisions a container, virtual machine or cloud sandbox and runs commands there. The orchestrator can keep the agent loop outside or use the optional profile for an agent inside. Neither setup requires the driver to speak the agent's own protocol.

```text
Orchestrator ── serve: JSON-RPC on stdin/stdout ──▶ Driver ── provider API/CLI ──▶ Environment
             ── exec: command and process I/O ──▶
```

The orchestrator sends the driver a spec and asks it to create an environment, then starts commands through `exec`. A base can be an Open Container Initiative (OCI) image, a `devcontainer.json`, a VM image or a provider template, depending on the driver. Git carries work in and out over `exec`; Agent Client Protocol (ACP) can use the same stream for an agent inside. The orchestrator destroys the environment when the work is done.

## Run the conformance kit

Copy this whole directory and open a terminal in the copy. You need Node.js 24, Git, a POSIX shell and a running Docker engine for this example. You do not need an Infinitary installation, a parent checkout, `npm install` or an account. The first run may pull the kit's pinned image from Docker Hub.

```sh
node kit/run.ts --report report.json -- node "$PWD/drivers/container/main.ts" --runtime docker
```

The kit creates disposable environments and tries to destroy them on exit. Run it against a test runtime or account, not a production one; if interrupted, check for leftovers. Use the same command with `--runtime podman` or `--runtime container` for a running Podman or Apple container runtime. For a third-party driver, replace everything after `--` with the executable and its arguments, without `serve` or `exec`: the kit adds the face it needs.

See [Conformance](#conformance) for report outcomes and [reference drivers](#the-drivers-in-this-folder) for provider requirements and limits. A passing run checks the driver and the capabilities it claims, not every configuration a provider supports.

## Specification

The words must, should and may carry their RFC 2119 meaning.
Text marked **unproven** describes a design that no real agent has run yet.

| Part | Where | Status |
| --- | --- | --- |
| Environment spec | [`schemas/environment-spec.schema.json`](schemas/environment-spec.schema.json) | core |
| Driver contract | [`schemas/driver.schema.json`](schemas/driver.schema.json) | core |
| Conformance report | [`schemas/conformance.schema.json`](schemas/conformance.schema.json) | core |
| Grants | [`schemas/grant.schema.json`](schemas/grant.schema.json) | with the task file |
| Carried services | [`schemas/service-frame.schema.json`](schemas/service-frame.schema.json) | optional |
| Journal | [`schemas/journal.schema.json`](schemas/journal.schema.json) | profile for an agent inside, unproven |
| Task file | [`schemas/task.schema.json`](schemas/task.schema.json) | profile for an agent inside, unproven |
| Result file | [`schemas/result.schema.json`](schemas/result.schema.json) | profile for an agent inside, unproven |

The schemas are JSON Schema 2020-12, and the text below says what they cannot.

## Terms

- Orchestrator: the program that decides what work happens, and holds the task, its record and the person's consent.
- Provider: a runtime or a service that can make an environment, such as Docker, Tart or E2B.
- Driver: a program that knows one provider and speaks this contract.
- Environment: one container, virtual machine or sandbox that a driver created.
- Worker: whatever works on a task inside an environment, which is the commands an orchestrator runs there or an agent process.

## Where the agent runs

The agent loop is the program that calls the model and acts on its answers.
It stays with the orchestrator, or it runs inside the environment.
The environment spec and the driver contract are the core, and they are the same in both setups.
An agent inside adds an optional profile: a task file in, a result file out, and a session on the exec stream.

## The environment spec

```json environment-spec
{
  "base": { "image": "node:24-bookworm" },
  "platform": { "os": "linux", "arch": "arm64" },
  "resources": { "cpus": 2, "memoryMiB": 4096, "diskMiB": 20480 },
  "isolation": "container",
  "network": { "egress": { "allow": ["registry.npmjs.org"] } },
  "workspace": { "mode": "shared", "path": "/work", "source": "/home/me/project" },
  "setup": ["corepack enable"],
  "lease": { "seconds": 3600 },
  "labels": { "owner": "orchestrator-7f3a", "task": "task-0193" }
}
```

| Field | Meaning | When absent |
| --- | --- | --- |
| `base` | Exactly one of `image` (an OCI reference), `devcontainer` (a `devcontainer.json` in the source), `vmImage` or `template` (a provider's own) | refused |
| `platform` | The guest's operating system and processor architecture | the driver's own |
| `resources` | What the environment needs; the driver gives at least that, enforces the size it gave as a limit, and reports it | the driver's own, still enforced and reported |
| `isolation` | A floor: `none`, `container` or `vm`; `none` is the host itself | `container` |
| `network.egress` | `none`, `open` or a list of allowed hosts | `none` |
| `workspace.mode` | `shared`: a folder of the host appears inside; `inside`: the workspace exists only inside, and arrives by git or by file transfer | `inside` |
| `workspace.path` | The workspace's folder inside, where every command starts | `/workspace` |
| `workspace.source` | The host folder a shared workspace shows; required with `shared`, refused with `inside` | |
| `folders` | More folders of the host, each a `source` that appears inside at its `path` | none |
| `setup` | Shell commands the driver runs once in the workspace, after create and before any worker | none run |
| `lease` | Seconds after which the environment stops itself unless renewed, counted from when it is ready; one whose create or start nobody finished ends some time after | no lease |
| `labels` | `owner` is required, and the others are the orchestrator's own | refused without `owner` |

What a command writes in a shared workspace or folder must belong to the person outside, so a driver whose provider would give it to another user runs commands as the person's own.

A driver must fail a create it cannot honor with an error that names the field.
It must not create a weaker environment.
A field this version does not know is refused in the same way.

## The driver

A driver is one program with two faces.
Its own words come first on the command line, and the face comes after them.

### The six rules

1. Create is idempotent on the caller's id.
   The same id and the same spec give the same environment, and the same id with another spec fails.
2. Every environment has an owner, and a list by owner finds it after a restart.
3. Destroy removes only its owner's environment, and never stops or changes the shared runtime.
4. A field a driver cannot honor is refused by name, never weakened.
5. A paid environment has a lease, and stops when the orchestrator stops renewing it.
6. A failure says whose it is: the provider's, the request's or the task's.

### The serve face

`<driver> serve` reads one JSON-RPC 2.0 message on each line of its input and writes one on each line of its output.
Its error stream is for logs only.
Requests run side by side, and answers may come in another order.
When its input ends, a driver finishes the requests it has begun and exits, and its environments stay.

| Method | Takes | Returns |
| --- | --- | --- |
| `initialize` | The caller's protocol version | The driver's name, version, provider, platforms, isolation and capabilities |
| `environment/create` | The caller's id and a spec | The environment |
| `environment/get` | An id | The environment |
| `environment/list` | An owner | That owner's environments |
| `environment/destroy` | An id and its owner | Nothing |

`initialize` comes first on each connection.
Each optional method a driver answers is named in its capabilities: `environment/stop`, `environment/start`, `environment/pause`, `environment/resume`, `environment/snapshot`, `environment/fork`, `lease/renew`, `file/read`, `file/write`, `port/open`, `network/set` and `template/prepare`.
This draft has schemas for the five required methods, and for `environment/start`, `environment/pause`, `environment/resume` and `lease/renew`.
`environment/start` takes an id and its owner, starts a `stopped` environment again with every file it held and a new lease, and returns the environment.
`environment/pause` takes the same, stops every process of a `ready` environment where it is and keeps its memory, and returns the environment as `paused`.
`environment/resume` makes it `ready` again, with the same processes, files and variables and a clock that tells the right time.
Repeating either succeeds, and a command sent to a paused environment fails as the provider's.

An answer to `initialize`:

```json driver.initialize.result
{
  "protocolVersion": "0.1",
  "driver": { "name": "docker", "version": "0.1.0" },
  "provider": null,
  "platforms": [{ "os": "linux", "arch": "amd64" }],
  "isolation": "container",
  "capabilities": {
    "base": ["image"],
    "exec": { "liveInput": true },
    "workspace": ["shared", "inside"],
    "folders": true,
    "egress": ["none", "open"],
    "lease": "environment",
    "paid": false,
    "setup": true,
    "disk": false,
    "methods": ["environment/start", "lease/renew"]
  }
}
```

`provider` says whose machines the environments run on, by the name a person knows, such as `E2B`.
It is `null` when they run on the computer the driver runs on.
What a command receives in an environment with a provider reaches that provider's machine, so an orchestrator should name the provider when it asks for consent, and a driver must never answer `null` for one.

An answer to `environment/create`:

```json driver.environment
{
  "id": "task-0193",
  "owner": "orchestrator-7f3a",
  "state": "ready",
  "specDigest": "3b8f0f2a4f1f5d9f6a4b8c7d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f",
  "platform": { "os": "linux", "arch": "amd64" },
  "isolation": "container",
  "size": { "cpus": 2, "memoryMiB": 4096 },
  "egress": "none",
  "workspace": { "mode": "inside", "path": "/workspace" },
  "leaseEndsAt": "2027-01-04T16:00:00Z",
  "labels": { "owner": "orchestrator-7f3a", "task": "task-0193" }
}
```

`specDigest` is the SHA-256 of the spec as canonical JSON (RFC 8785), so both sides can tell whether two specs are the same.
The states are `creating`, `ready`, `paused`, `stopped`, `failed` and `destroyed`.

After `environment/destroy` succeeds, no method may start that id again.
A destroy of an id nobody has succeeds and retires the id too, so a create still on its way finds it destroyed.
Repeating a destroy succeeds.
A create that failed in `setup` leaves a `failed` environment, which its owner destroys.

### Who keeps a lease

| `lease` | Whose clock ends the environment |
| --- | --- |
| `provider` | The provider's own timer |
| `environment` | A clock inside the environment |
| `driver` | The driver's, which stops when the driver does |
| `none` | Nobody's; a spec with a lease is refused |

A driver of paid environments refuses a create without a lease.
An orchestrator should refuse a paid environment whose lease is only the driver's.

### Errors

Every error carries a failure in its `data`:

```json driver.failure
{ "kind": "spec", "field": "network.egress", "message": "this driver cannot enforce allow" }
```

`kind` is `provider`, `spec` or `task`.
A `spec` failure names the field, and a `provider` failure says in `retry` whether the same request may work later.
The codes are JSON-RPC's own, and -32000 for a request that was understood and failed.

### The exec face

`<driver> exec [--env NAME]... [--failure-file PATH] <id> -- <command> [argument]...`

The process's input, output, error stream and exit code are the command's own.

- It passes bytes unchanged in both directions and adds no output of its own.
- The command starts in the workspace folder.
- A command the environment does not have ends with 127, as a shell would end it.
- Closing its input ends the command's input.
- Ending the exec process with TERM, INT or HUP ends the command and the processes it started.
  An exec process that is killed outright cannot do that, and may leave the command running until the environment ends.
- `--env NAME` passes one variable, any number of times.
  The driver reads the value from its own environment and hands it on unchanged.
  It refuses a name it cannot hand on, such as one its own programs read or a shell sets for itself, with a `spec` failure on `env.NAME`.
  The value must not appear in any process's arguments or in what the provider stores.
- `--failure-file PATH` tells the driver's failures from the command's.
  When the command never ran or its environment went away, the driver writes a failure there and exits with 125.
  When the command ran to its end, whatever its exit code, the driver writes nothing.

A driver whose provider cannot carry live input says `liveInput: false`.
An orchestrator then reaches it with one-shot commands, or with SSH that the provider offers.

## The profile for an agent inside

**Unproven.**
A stand-in script speaks its messages in the check kit, and no real agent has run it.

The orchestrator starts the agent with exec, and the session on that stream is ACP, the Agent Client Protocol, unchanged.
Three variables name what the agent needs: `WORKENV_TASK` is the task file, `WORKENV_WORKSPACE` the workspace and `WORKENV_HOME` a private folder.
An image needs nothing beyond a shell and common tools, since the helpers are copied in over the stream.

The task file, which the orchestrator writes before the agent starts:

```json task
{
  "id": "task-0193",
  "instructions": "Fix the failing date test.",
  "source": { "git": { "ref": "refs/heads/main", "base": "9f2c41e" } },
  "deliver": { "branch": "work/task-0193" },
  "grants": [
    { "kind": "network", "host": "registry.npmjs.org" },
    {
      "kind": "credential",
      "name": "NPM_TOKEN",
      "host": "registry.npmjs.org",
      "delivery": "brokered"
    }
  ]
}
```

The result file, `result.json` in `WORKENV_HOME`, which the agent writes when it stops:

```json result
{
  "state": "completed",
  "base": "9f2c41e",
  "head": "c07a9d3",
  "branch": "work/task-0193",
  "artifacts": [
    {
      "path": "report.md",
      "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
    }
  ],
  "summary": "The date test passes."
}
```

The eight states are `submitted`, `working`, `input-required`, `auth-required`, `completed`, `failed`, `canceled` and `rejected`. They map one-to-one to A2A 1.0's task states; this protocol does not use A2A's wire format or transport.

In either setup the result is a git commit on a branch inside the environment.
The orchestrator fetches it over exec, so the environment holds no sign-in that can push.

### The journal

A worker started with a journal folder appends every outgoing message to `outbox.ndjson` and reads `inbox.ndjson`.
[`helpers/attach.sh`](helpers/attach.sh) prints the outbox from a given line as numbered frames, and copies its input to the inbox.

```json journal
{ "seq": 12, "message": { "jsonrpc": "2.0", "method": "session/update", "params": {} } }
```

After a dropped stream or a restart, the orchestrator attaches again from the last number it saw.
It must see every later message once and in order.
A message counts once its line is whole, so one still being written waits.
The helper ends with 65 when the outbox holds fewer messages than were seen, as when a new environment took the old one's place.
The orchestrator then starts a session anew, since no later attach can fill the gap.
A message sent to a stream that then drops may not have arrived, so a sender that needs an answer waits for it and sends again.

The worker must run in a session of its own, so that the end of the exec that started it does not end it.
[`lib/journal.ts`](lib/journal.ts) starts a worker that way with `setsid`, attaches, and follows a journal across drops.

## Files and work over exec

An orchestrator needs nothing beyond the exec face to work with a workspace whose mode is `inside`:

- Git moves commits both ways with the driver as its transport, as [`lib/git.ts`](lib/git.ts) writes the address.
  The orchestrator runs both the push in and the fetch out, so the inside starts neither.
- [`lib/files.ts`](lib/files.ts) reads, writes and lists files with a POSIX shell inside.
  Bytes must read back as they were written, and a write whose bytes arrived only in part must leave the old file as it was.
  Once every byte is inside, a dropped stream no longer stops the write; a kill or a full disk in its last copy can still cut the file short.

`file/read` and `file/write` are for a provider whose own interface does this faster.

## Carried services

A service of the orchestrator, such as a git remote or its own commands, can appear on loopback inside.
A relay inside passes each connection out over an exec stream that the orchestrator holds.
Each line is one frame, in both directions:

```json service-frame
{ "conn": "41", "open": "orchestrator" }
```

```json service-frame
{ "conn": "41", "data": "R0VUIC8=" }
```

```json service-frame
{ "conn": "41", "end": true }
```

The relay opens a connection, each side sends any number of data frames, and each side sends one end.
A machine that was paused, or whose stream was cut, can still run the relay from before.
So a relay that starts ends the one that holds its port, and the orchestrator counts a service as ready once a connection from inside reaches it.
[`helpers/relay.sh`](helpers/relay.sh) is a relay for images with BusyBox.
[`helpers/relay.pl`](helpers/relay.pl) is the same relay for images with Perl.
[`helpers/dial.sh`](helpers/dial.sh) goes the other way: it joins its own streams to one port on loopback inside, for a server that a command started.

Three rules bind every way a worker calls its orchestrator, and the draft defines no commands of its own:

1. No network route, open port or stored key inside reaches the orchestrator.
   The orchestrator ties each stream to its task on its own side.
2. A file that a call names is a file inside.
3. A program starts as an exec, and a secret for it travels in that exec's variables.

## Grants

Nothing is ambient inside an environment.
A grant names one network host, one credential or one service.
A credential's grant says how it arrives:

| `delivery` | Where the value is |
| --- | --- |
| `brokered` | Outside, added to requests on their way out |
| `command` | In the variables of one exec |
| `environment` | Readable by every command inside |

Brokered is the default an orchestrator should choose.
A grant may carry an expiry, which its issuer enforces and not the driver.
An orchestrator that cannot deliver a grant as asked must refuse the task, and must not fall back to a weaker delivery.

## Conformance

Conformance is a kit of checks that run against a driver, not a reading of this text.

```sh
node kit/run.ts -- node "$PWD/drivers/container/main.ts" --runtime docker
```

A guest needs a shell, Git and either BusyBox or Perl. `--image` replaces the kit's pinned container image. For a virtual machine, use `--vm-image`; the default guest is Linux. For a cloud sandbox, use `--template` with a template the provider already offers.

```sh
node kit/run.ts --vm-image ghcr.io/cirruslabs/ubuntu:24.04 --report tart.json -- \
  node "$PWD/drivers/tart/main.ts"
```

For a macOS guest, add `--os macos`. `--beside-vm-image` names a Linux image to use as the second guest in a check that needs two at once. `--open-network` leaves networking open except in checks that require it closed. See `node kit/run.ts` for the command's usage.

```sh
node kit/run.ts --template base --one-by-one --report e2b.json -- \
  node "$PWD/drivers/cloud/main.ts" --provider e2b
```

The cloud example requires `E2B_API_KEY` in the process environment and may incur provider charges. Use a disposable account or test project and check the provider's resource list after running. The kit uses disposable content; it does not send your checkout.

The kit prints a progress summary to stderr and the JSON report to stdout, or to `--report PATH`. Exit 0 means the scheduled checks passed or were not claimed. Exit 1 means at least one failed or did not run. `not-claimed` means the driver did not advertise a capability, not that it passed that check. A level with no passing checks does not pass.

| Level | What it holds |
| --- | --- |
| core | The five required methods, the exec face and the six rules: checks 1 to 6, 8, 11 and the named ones |
| inside | The profile for an agent inside: checks 7 and 9 |
| services | Carried services: check 10 |

The numbered checks:

1. Create an environment and run a first command.
2. Run a command 15 times and record the delay.
3. Return the exit code, with output apart from errors.
4. Write a file inside.
5. Read a 1 MiB file back with the same digest.
6. Bring a workspace in by git over the stream.
7. Hold a worker session that asks one permission question.
8. Fetch the result as a git commit over the stream.
9. Drop the stream mid-session, attach again, and see every message once and in order.
10. Reach one of the orchestrator's services from inside.
11. Find the environment by owner, then destroy it.

The named checks hold the six rules, the exec face's promises, files over exec, an image with a user of its own, the start of a stopped environment, and pause then resume.
An optional capability is checked whenever a driver claims it, and reported as not claimed otherwise.
The kit normally gives a check ten minutes. For a VM that stops without a lease, first boot, shutdown and restart each have that budget. The pause check gives first boot and pause-through-resume separate budgets. This lets an offline guest boot twice without changing the isolation it is asked to enforce.

### Reference runs

These runs use only the standalone directory. The drivers and the container and cloud kits come from Infinitary's main revision `1a3f6d7d83d8ca8332e6cd63f3cf2cb47b68476b`. The Tart rerun uses that same driver and the kit's separate phase deadlines described above. All three runs exercise the inside profile with a stand-in worker, not a real agent.

| Runtime | Host and base | Result |
| --- | --- | --- |
| Apple container 1.7.1 | Apple silicon MacBook Pro, macOS 27.2.1; kit's pinned container image | Core, inside and services passed. 26 passed, 0 failed, 2 not claimed (`paid-lease`, `pause`). Exit 0; test containers removed. |
| Tart 2.43.0 | Apple silicon Mac mini, macOS 27.2; Ubuntu 24.04 at digest `sha256:aea9de7faa787bb6552026acd4d822b7b42105fef992406b540616f61b9168d9` | Core, inside and services passed with the guest network closed. 24 passed, 0 failed, 4 not claimed (`paid-lease`, `workspace-shared`, `folders`, `lease`). Exit 0; disposable guests removed. |
| Live E2B | Kit launched from an Apple silicon Mac mini; E2B Linux sandboxes from `base`, with a temporary template for the memory-limit check | Core, inside and services passed. Exit 0; test sandboxes and the temporary template removed, and the temporary key revoked. |

With the original whole-check deadline, Tart's start and pause checks timed out. The same start check took 287 seconds across two healthy offline boots and a shutdown on the passing rerun. The explicit no-network check also passed on that rerun; no check was skipped.

## The drivers in this folder

### Containers, WSL and Hyper-V

[`drivers/container`](drivers/container/main.ts) drives the `docker`, `podman` and Apple `container` command lines.

[`drivers/windows`](drivers/windows/main.ts) gives each environment a Linux of its own on a Windows PC, with `wsl.exe` or Hyper-V.
They and the cloud driver need Node.js 24 and no npm packages.

| | Docker and Podman | Apple container | WSL | Hyper-V |
| --- | --- | --- | --- | --- |
| Isolation | `container` | `vm` | `container` | `vm` |
| Processors | As asked | Rounded up to a whole one | As asked | Rounded up to a whole one |
| Network | `none`, `open` | `none`, `open` | `none`, `open` | `none`, and `open` where Hyper-V has a switch |
| Workspace | `shared`, `inside` | `shared`, `inside` | `inside` | `inside` |
| Refused | `diskMiB`, a list of hosts, every base but `image`, another architecture | the same | the same, a `shared` workspace and `folders` | the same as WSL |

A path of Windows is not a path of Linux, so the two that run there share no folder of the host.

An environment that names no size gets 2 processors and 4096 MiB, or all the runtime has when that is less.
A runtime that cannot limit processors or memory, such as a rootless Podman without those controllers, is refused.
Setup commands run as the image's own user, which is root in most images.
Other commands do too, unless the runtime gives root's files in a shared folder to the host's root, as Docker does on Linux.
They then run as the person's own user and group.
The driver never starts, stops or configures the runtime, and removes no image, network or volume it did not make.

It keeps one small folder for each id it has seen, in a folder of the runtime's name under `WORKENV_DRIVER_STATE`, or else under `~/.local/state/worker-environments`, and on Windows `%LOCALAPPDATA%\worker-environments`.
That record is how a retired id stays retired, so every process that drives one runtime must share it.

The Windows driver keeps more beside those, and nothing clears it:

- `images` holds each part of an image it has downloaded.
  It can be deleted while nothing is being created, and the next environment downloads what it needs again.
- `disks`, for Hyper-V, holds one disk for each version of the system and of an image, which the machines made from it read.
  It must not be deleted while a machine exists.

It refuses to pass a variable whose name the runtime's own program reads, such as `PATH`, `HOME` or `DOCKER_HOST`.

### Cloud providers

[`drivers/cloud`](drivers/cloud/main.ts) drives [E2B](https://e2b.dev), [boat.dev](https://boat.dev) and [Agent37](https://agent37.com), and says that every environment there is paid.
`--provider` names one, and its key is read from a variable.

| | E2B | boat.dev | Agent37 |
| --- | --- | --- | --- |
| Key | `E2B_API_KEY` | `BOAT_API_KEY` | `AGENT37_API_KEY` |
| Isolation | `vm` | `vm` | `container` |
| Exec face over | its process stream | SSH | SSH over a WebSocket |
| Who ends a lease | the provider | the provider | a program inside, and then the provider's sleep |

A stopped environment keeps its files and starts again.
The network is `open`, the workspace is `inside`, and a size is met by the smallest the provider sells that holds it.
An environment starts from a `template` the provider has, and the driver installs nothing.
A port inside has no address that answers without a token or the account's key, unless somebody inside opens it at boat.dev.
E2B sets a size by the template, so the driver builds one there from the template asked for, once for each size, and it stays in the account.

The key goes to the provider alone.
It is in no program the driver starts, in nothing inside and in no error.
A command and its variables travel on the stream's input, so neither is on a command line or in what a provider keeps of the commands it started.
For SSH the driver makes a key of its own, reads none of the person's settings or keys, and checks each machine's host key.

`WORKENV_CLOUD_ADDRESS` names one address that answers in the provider's place, for a run without an account.

### Tart's virtual machines

[`drivers/tart`](drivers/tart/main.ts) drives the `tart` command line on a Mac with Apple silicon, for Linux and macOS guests.
It needs Node 24 and no package, and an image with Tart's guest agent, as Cirrus Labs' have.

| | Tart 2.42 and later | Before 2.42 |
| --- | --- | --- |
| Isolation | `vm` | `vm` |
| Workspace | `inside` | `inside` |
| Network | `none`, `open` | `open` |
| Optional methods | start, pause, resume | start |
| Refused | a lease, `folders`, `diskMiB`, a list of hosts, every base but `vmImage`, another architecture | the same |

A guest that names no size gets 2 processors and 4096 MiB for Linux, and 4 processors and 8192 MiB for macOS.
A macOS guest needs at least 4 processors and 4096 MiB.
Commands run as the image's own user.
Tart has no labels, so the machine's name holds a digest of its owner, and the driver's folder for the id holds the rest.
macOS runs at most two macOS guests at a time on one Mac, and a create past that fails as the provider's.
The driver never changes, stops or deletes a machine or an image it did not make.

## Security considerations

- Everything read back from an environment is untrusted: files, session messages and git objects.
  The orchestrator fetches a result into a ref of its own and runs none of its hooks.
- A carried service acts only within the grants of the task its stream belongs to.
- A secret given to one command can be read by other programs in the same environment while it runs.
  The contract keeps it off command lines, out of stored metadata and out of returned output, and no further.
- Container isolation shares the host's kernel, so a spec that asks for a virtual machine is never met by a container.
- A shared workspace and each entry of `folders` expose a folder of the host, and a driver must mount those folders alone.
- A worker can use a brokered credential toward the hosts it is granted, so grants should be narrow.
- A driver runs with the person's access to the provider, so it is trusted code.

## What this draft leaves out

- Scheduling, queues and warm pools.
- The orchestrator's own commands, and the agent's own protocol.
- Desktop control and graphics processors inside an environment.
- Billing, quotas and accounts at a provider, beyond the lease.
- How drivers are packaged, signed and installed.

## What it reuses

ACP carries the session with an agent inside, git carries work in and out, and OCI images and `devcontainer.json` describe a base.
Only the driver contract is new in the core.
OpenSandbox, an HTTP contract for sandboxes, is its closest neighbour, and one driver could wrap any OpenSandbox server.
