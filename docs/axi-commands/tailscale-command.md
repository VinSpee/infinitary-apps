# The crew's programs and the Tailscale command

`infinitary tailscale` refuses the crew by the same two checks as `infinitary-axi` ("Never the crew's" in `docs/axi-commands.md`):

- The command refuses a shell that carries a task's key, `INFINITARY_AXI_KEY`, before it reads the door (`inCrewShell`, `src/main/tailscaleCommand.ts`).
  That stops a program a crewmate detached with setsid or tmux, which the door cannot tell from the person's.
- The door refuses a program Infinitary started, one in a crewmate shell's group and one it cannot name (`callerRefusalOf`, `src/core/axi/commandDoor.ts`).

It asks on a path of its own on the local door, which the switch in Integrations does not close (`docs/run.md`, "Tailscale by command").
