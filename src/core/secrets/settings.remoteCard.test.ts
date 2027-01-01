import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync } from "node:fs";
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import { SECRET_DEVICE_WORDS } from "@shared/secrets";
import { expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { untilReleased } from "../../../tests/helpers/heldProgram";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { decisionMessage } from "./approvals";
import { ProtectedSecrets } from "./protected";
import { SecretsSettings } from "./settings";

// The captain's gray phone buttons (reproduced in INF-8083): an accepted
// remote Allow takes the card down without waiting for the recipient to exit.
it("withdraws a remotely allowed card within 500 ms while its program is still running", async () => {
  const dir = scratchDir("secrets-remote-card-");
  const cwd = await realpath(scratchDir("secrets-remote-program-"));
  const cards: Pick<Card, "id" | "actions">[] = [];
  const withdrawn: string[] = [];
  const custody = disposableCustody();
  const settings = new SecretsSettings({
    open: (initialize) =>
      ProtectedSecrets.open({
        dir,
        custody,
        initialize,
        environment: () => ({}),
        authentication: { available: async () => true, confirm: async () => true },
      }),
    raise: (card) => {
      cards.push(card);
    },
    withdraw: (id) => {
      withdrawn.push(id);
    },
    changed: () => {},
  });
  await settings.put({
    ref: "website-staging",
    label: "Website deployment",
    value: "invented-staging-deploy-token",
    expectedVersion: 0,
    expectedRevision: null,
    environment: "Staging",
  });
  const phone = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const device = "3B9E1D52-7A4C-4F18-8D6E-2C5A9F0B7E41";
  await settings.enroll({
    device,
    label: "iPhone",
    key: phone.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  });
  const confirm = cards
    .at(-1)
    ?.actions.find(({ label }) => label === SECRET_DEVICE_WORDS.confirm)?.effect;
  if (confirm?.kind !== "host" || confirm.op !== "secrets-decision" || !confirm.arg)
    throw new Error("No approval enrollment confirmation.");
  await settings.decide(confirm.arg);

  const script = join(cwd, "deploy.sh");
  const release = join(cwd, "release");
  await writeFile(
    script,
    `test -n "$DEPLOY_TOKEN" || exit 3\n: > started\n${untilReleased(release)}\n`,
  );
  const command = settings.commandFor({ task: "deploy-task" });
  const asked = await command.inject({
    id: "deploy-to-staging",
    reason: "Deploy the website to staging and wait for the deployment to finish",
    cwd,
    argv: ["/bin/sh", script],
    env: { DEPLOY_TOKEN: "website-staging" },
  });
  const approvals = await settings.approvals(device);
  const waiting = approvals.waiting.find(({ request }) => request === asked.request);
  if (!waiting?.card || !waiting.nonce || !approvals.home || !approvals.device)
    throw new Error("No approval card and challenge for the enrolled phone.");
  const card = waiting.card;
  expect(cards.at(-1)?.id).toBe(card);
  expect(withdrawn).not.toContain(card);
  const { request, digest, nonce, expires } = waiting;
  const { generation } = approvals.device;
  const signature = sign(
    "sha256",
    Buffer.from(
      decisionMessage({
        home: approvals.home,
        device,
        generation,
        request,
        digest,
        nonce,
        expires,
      }),
    ),
    phone.privateKey,
  ).toString("base64");

  try {
    const answer = await settings.decideRemotely({
      kind: "allow",
      device,
      generation,
      request,
      nonce,
      signature,
    });
    expect(answer.state).toBe("executing");
    await vi.waitFor(() => expect(withdrawn).toContain(card), { timeout: 500 });
    await vi.waitFor(() => expect(existsSync(join(cwd, "started"))).toBe(true));
    expect(await command.status(request)).toMatchObject({ state: "executing" });
  } finally {
    await writeFile(release, "");
    await vi.waitFor(async () =>
      expect(await command.status(request)).toMatchObject({ state: "completed", exitCode: 0 }),
    );
  }
});
