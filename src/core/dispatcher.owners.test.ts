import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { type ModelSlotsView, offeringKey } from "@shared/modelSlots";
import type { AuthPromptView } from "@shared/providers";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../tests/helpers/database";
import { type HomeComputerOptions, homeComputer } from "./computers/homeComputer";
import type { CoreServices } from "./coreServices";
import { createCoreDispatcher } from "./dispatcher";
import type { HostCapabilities } from "./host";
import { Flagship, type FlagshipVaultView } from "./orchestrator/flagship";
import type { AuthInteractionBridge } from "./pi/piAuth";
import type { ModelRuntime } from "./pi/types";
import { type AccountModels, ModelSlots } from "./routing/modelSlots";
import { SettingsStore } from "./storage/settingsStore";

/**
 * Intent (docs/testing.md, "The split tasks": a split keeps behavior): what the dispatcher
 * answered itself before its owners moved to files of their own, always asked through
 * `dispatch`, as a window asks it. The parts beside an owner are real where they decide
 * something: the home's side of the computer port, the seat's rules, the settings and the levels.
 */
function dispatcher(services: object, host: object = {}) {
  const sent: { channel: string; payload: unknown }[] = [];
  const dispatch = createCoreDispatcher({
    services: {
      broadcastEvent: () => {},
      activityRun: () => undefined,
      ticker: { now: () => Date.UTC(2026, 11, 31) },
      tasks: { capture: { fileOperation: ({ id }: { id: string }) => ({ id }) } },
      ...services,
    } as unknown as CoreServices,
    host: {
      app: { version: "1.0.0", platform: "darwin" },
      ...host,
    } as unknown as HostCapabilities,
    emit: (channel, payload) => sent.push({ channel, payload }),
  });
  return { dispatch, sent, told: (channel: string) => sent.filter((e) => e.channel === channel) };
}

describe("a sign-in's questions", () => {
  /** Pi's own questions come with no id; the window needs one to answer by. */
  const CODE = {
    promptId: "",
    providerId: "openai-codex",
    kind: "text",
    message: "Paste the code from the page.",
  } as const;

  /** A sign-in on this computer that does what `flow` says with the bridge Pi's own flows get. */
  function signingIn(flow: (bridge: AuthInteractionBridge) => Promise<unknown>) {
    const opened: string[] = [];
    const home = homeComputer({
      vault: {
        add: async (_provider: string, _type: string, bridge: AuthInteractionBridge) => {
          await flow(bridge);
          return { id: "acct-1" };
        },
        views: async () => [{ id: "acct-1", label: "Work Codex" }],
      },
      upkeep: {
        slots: { reconcile: () => {} },
        served: { refresh: () => {} },
        firstmate: { boundAccount: () => null },
        emit: () => {},
      },
      firstRun: () => ({ reconcile: () => {} }),
    } as unknown as HomeComputerOptions);
    const over = dispatcher(
      {
        computerPort: {
          at: () => home,
          forSignIn: (signInId?: string) => (signInId === "ended" ? undefined : home),
        },
      },
      { openExternal: async (url: string) => void opened.push(url) },
    );
    const asked = () => over.told("inf:auth:prompt").map((e) => e.payload as AuthPromptView);
    return {
      ...over,
      opened,
      asked,
      add: () => over.dispatch("inf:accounts:add", ["openai-codex", "oauth"]),
    };
  }

  it("reach the window, each under an id of its own, and take the person's answers", async () => {
    const typed: string[] = [];
    const { add, asked, dispatch } = signingIn(async (bridge) => {
      const answers = [
        bridge.prompt(CODE),
        bridge.prompt({ ...CODE, message: "Your organization?", promptId: "org" }),
      ];
      typed.push(...(await Promise.all(answers)));
    });
    const added = add();
    await expect.poll(() => asked().length).toBe(2);
    const [code, organization] = asked();
    expect(code).toEqual({ ...CODE, promptId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(organization).toEqual({ ...CODE, message: "Your organization?", promptId: "org" });

    expect(await dispatch("inf:auth:prompt-reply", ["org", "octo"])).toEqual({ ok: true });
    expect(await dispatch("inf:auth:prompt-reply", [code?.promptId, "WXYZ-4242"])).toEqual({
      ok: true,
    });
    expect(await added).toMatchObject({ id: "acct-1" });
    expect(typed).toEqual(["WXYZ-4242", "octo"]);
  });

  it("end the sign-in when the person cancels one", async () => {
    const { add, asked, dispatch } = signingIn((bridge) => bridge.prompt(CODE));
    const added = add();
    const refused = expect(added).rejects.toThrow("Sign in cancelled");
    await expect.poll(() => asked().length).toBe(1);
    await dispatch("inf:auth:prompt-reply", [asked()[0]?.promptId, null]);
    await refused;
  });

  it("all end at Cancel, which stops each sign-in still running and none that has ended", async () => {
    const signals: AbortSignal[] = [];
    let waits = false;
    const { add, asked, dispatch } = signingIn(async (bridge) => {
      signals.push(bridge.signal as AbortSignal);
      if (waits) await bridge.prompt(CODE);
    });
    await add();
    waits = true;
    const running = [add(), add()].map((added) =>
      expect(added).rejects.toThrow("Sign in cancelled"),
    );
    await expect.poll(() => asked().length).toBe(2);
    expect(await dispatch("inf:auth:cancel", [])).toEqual({ ok: true });
    await Promise.all(running);
    expect(signals.map((signal) => signal.aborted)).toEqual([false, true, true]);
  });

  it("refuse an answer to a sign-in that is no longer running, whose Cancel has nothing to stop", async () => {
    const { add, asked, dispatch } = signingIn((bridge) => bridge.prompt(CODE));
    const added = add();
    await expect.poll(() => asked().length).toBe(1);
    const promptId = asked()[0]?.promptId;
    await expect(dispatch("inf:auth:prompt-reply", [promptId, "4242", "ended"])).rejects.toThrow(
      "That sign-in is no longer running.",
    );
    expect(await dispatch("inf:auth:cancel", ["ended"])).toEqual({ ok: true });
    await dispatch("inf:auth:prompt-reply", [promptId, "4242"]);
    expect(await added).toMatchObject({ id: "acct-1" });
  });

  it("come with its notices, and open only a page a sign-in may open", async () => {
    const notice = { providerId: "openai-codex", kind: "progress", message: "Waiting." } as const;
    const page = "https://auth.openai.com/codex/device";
    const { add, opened, told } = signingIn(async (bridge) => {
      bridge.notify(notice);
      await bridge.openExternal(page);
      await bridge.openExternal("file:///Applications/Calculator.app");
    });
    await expect(add()).rejects.toThrow("Could not open the sign-in page.");
    expect(told("inf:auth:notice").map((e) => e.payload)).toEqual([notice]);
    expect(opened).toEqual([page]);
  });
});

describe("another computer's own sign-ins", () => {
  it("are read there, and an account signed in again there keeps its place", async () => {
    const started: unknown[][] = [];
    const read = [{ deviceId: "studio", name: "Studio", signIns: null }];
    const { dispatch } = dispatcher({
      deviceSignIns: {
        read: async () => read,
        start: async (...args: unknown[]) => {
          started.push(args);
          return { signInId: "sign-in-7" };
        },
      },
    });
    expect(await dispatch("inf:devices:sign-ins", [])).toEqual(read);
    const again = ["studio", "openai-codex", "oauth", "acct-1"];
    expect(await dispatch("inf:devices:sign-in", again)).toEqual({ signInId: "sign-in-7" });
    expect(started).toEqual([again]);
  });
});

describe("the models the first mate and the crew run on", () => {
  const ACME = "fm-custom-0123456789abcdef";
  type Account = { id: string; providerId: string; label: string; enabled: boolean };
  const CODEX: Account = {
    id: "codex-1",
    providerId: "openai-codex",
    label: "Work Codex",
    enabled: true,
  };
  const HOME_CODEX: Account = { ...CODEX, id: "codex-2", label: "Home Codex" };
  const CLAUDE: Account = {
    id: "claude-1",
    providerId: "anthropic-claude",
    label: "Claude Max",
    enabled: true,
  };
  const CUSTOM: Account = { id: "acme-1", providerId: ACME, label: "Acme", enabled: true };
  const SOL = { provider: "openai-codex", id: "gpt-6.1-sol" };
  const RIVET = { provider: ACME, id: "rivet-1" };

  /** What Settings sees of a custom model another computer holds. */
  const onMini = (heldBy: string, checked: boolean) => ({
    accounts: [{ id: "mini-acme", providerId: heldBy }],
    custom: [{ accountId: "mini-acme", enabled: true, models: [{ id: RIVET.id, checked }] }],
  });

  function home(accounts: Account[], checked: string[] = [], mini = onMini(ACME, false)) {
    const settings = new SettingsStore(freshDatabase());
    const vault = {
      list: (providerId?: string) =>
        accounts.filter((account) => !providerId || account.providerId === providerId),
      get: (id: string) => accounts.find((account) => account.id === id),
      servesSync: () => true,
      connectedSync: () => true,
      withheldReason: () => undefined,
      withheldDetail: () => undefined,
      keepsGoingOnCredits: () => false,
      cutOff: () => undefined,
      accessSync: () => undefined,
      binding: (id: string) => ({ via: id === CLAUDE.id ? "default-login" : "pi-runtime" }),
      customChecked: (_id: string, modelId: string) => checked.includes(modelId),
    };
    const models = [
      {
        ...SOL,
        reasoningCapabilities: { levels: ["low", "high", "max"], persistent: true },
        speeds: ["fast"],
      },
      RIVET,
    ];
    const slots = new ModelSlots({
      settings,
      accounts: () =>
        accounts.map(({ id, label, providerId }) => ({
          accountId: id,
          accountLabel: label,
          providerId,
          models: models.filter((model) => model.provider === providerId),
        })) as AccountModels[],
      quotaModels: () => undefined,
    });
    slots.reconcile();
    const seat: unknown[] = [];
    let reconciled = 0;
    const over = dispatcher({
      settings,
      vault,
      slots,
      flagship: new Flagship({
        vault: vault as unknown as FlagshipVaultView,
        settings,
        quota: { latest: () => undefined },
        baseRuntime: {} as ModelRuntime,
      }),
      firstmate: {
        applyModelSetting: async (model: typeof SOL | null) => settings.setFirstmateModel(model),
        applyAccountSetting: async (from: string | null) => void seat.push(from),
      },
      firstRun: { reconcile: () => void reconciled++ },
      localOrchestrator: {
        view: () => ({ on: false }),
        set: async (setting: unknown) => ({ on: true, setting }),
      },
      availableModels: () => [SOL, { provider: "openai-codex", id: "gpt-5" }],
      deviceSignIns: { view: () => [{ signIns: null }, { signIns: mini }] },
    });
    return {
      ...over,
      settings,
      seat,
      reconciled: () => reconciled,
      moved: () => over.told("inf:models:changed").map((e) => e.payload),
    };
  }

  it("seat the first mate on a model a signed-in account serves, or on none", async () => {
    const { dispatch, moved, reconciled, settings } = home([CODEX, HOME_CODEX]);
    settings.setFirstmateAccount(HOME_CODEX.id);
    expect(await dispatch("inf:settings:firstmate-model:set", [SOL])).toEqual(SOL);
    expect(await dispatch("inf:settings:firstmate-model:get", [])).toEqual(SOL);
    expect(settings.getFirstmateAccount()).toBe(HOME_CODEX.id);
    expect([moved(), reconciled()]).toEqual([[{ ok: true }], 1]);
    expect(await dispatch("inf:settings:firstmate-model:set", [null])).toBeNull();
  });

  it.each([
    [
      "no account of its provider",
      [],
      { provider: "anthropic-claude", id: "claude-opus-5-5" },
      "Claude is not connected.",
    ],
    [
      "a provider only the crew uses",
      [],
      { provider: ANTIGRAVITY_PROVIDER_ID, id: "gemini-3-pro" },
      "Antigravity cannot run your first mate.",
    ],
    ["a paused account", [{ ...CODEX, enabled: false }], SOL, "Work Codex is paused."],
    ["a custom model no check passed", [CUSTOM], RIVET, "Acme cannot run your first mate."],
  ] as const)(
    "refuse the first mate a model of %s, and keep what it had",
    async (_what, accounts, model, words) => {
      const { dispatch, moved, settings } = home([...accounts]);
      await expect(dispatch("inf:settings:firstmate-model:set", [model])).rejects.toThrow(words);
      expect([settings.getFirstmateModel(), moved()]).toEqual([null, []]);
    },
  );

  it("seat a checked custom model on the one account that holds it, unless it is paused", async () => {
    const { dispatch, settings } = home([CODEX, CUSTOM], [RIVET.id]);
    settings.setFirstmateAccount(CODEX.id);
    expect(await dispatch("inf:settings:firstmate-model:set", [RIVET])).toEqual(RIVET);
    expect(settings.getFirstmateAccount()).toBe(CUSTOM.id);
    const paused = home([{ ...CUSTOM, enabled: false }], [RIVET.id]);
    await expect(paused.dispatch("inf:settings:firstmate-model:set", [RIVET])).rejects.toThrow(
      "Acme is paused.",
    );
  });

  it("seat the first mate on an account of its model's provider, told where it stood", async () => {
    const { dispatch, moved, seat, settings } = home([CODEX, HOME_CODEX, CLAUDE]);
    settings.setFirstmateModel(SOL);
    settings.setFirstmateAccount(CODEX.id);
    expect(await dispatch("inf:settings:firstmate-account:set", [HOME_CODEX.id])).toBe(
      HOME_CODEX.id,
    );
    expect(await dispatch("inf:settings:firstmate-account:get", [])).toBe(HOME_CODEX.id);
    expect([seat, moved()]).toEqual([[CODEX.id], [{ ok: true }]]);

    await expect(dispatch("inf:settings:firstmate-account:set", [CLAUDE.id])).rejects.toThrow(
      "Claude Max is a Claude account, and your first mate answers with Codex. Choose a Claude model for your first mate first.",
    );
    await expect(dispatch("inf:settings:firstmate-account:set", ["gone"])).rejects.toThrow(
      "That account no longer exists.",
    );
    expect(settings.getFirstmateAccount()).toBe(HOME_CODEX.id);
    expect(await dispatch("inf:settings:firstmate-account:set", [null])).toBeNull();
  });

  it.each([
    ["no model is chosen", null],
    ["the saved model is one only the crew uses", { provider: ANTIGRAVITY_PROVIDER_ID, id: "g" }],
  ])("take any account the first mate can stand on while %s", async (_when, model) => {
    const { dispatch, settings } = home([CLAUDE]);
    settings.setFirstmateModel(model);
    expect(await dispatch("inf:settings:firstmate-account:set", [CLAUDE.id])).toBe(CLAUDE.id);
  });

  it("follow a local model turned on, which the welcome screen counts", async () => {
    const { dispatch, reconciled } = home([]);
    expect(await dispatch("inf:settings:local-orchestrator:get", [])).toEqual({ on: false });
    const setting = { enabled: true, baseUrl: "http://localhost:11434/v1", model: "qwen3:8b" };
    expect(await dispatch("inf:settings:local-orchestrator:set", [setting])).toEqual({
      on: true,
      setting,
    });
    expect(reconciled()).toBe(1);
  });

  it("offer a picker the listed ones alone", async () => {
    expect(await home([CODEX]).dispatch("inf:models:available", [])).toEqual([SOL]);
  });

  it("change the crew's levels, speed and reasoning, each told to every open window", async () => {
    const { dispatch, told } = home([CODEX]);
    const key = "openai-codex/gpt-6.1-sol";
    const change = async (
      channel:
        | "inf:models:slots:set"
        | "inf:models:speed:set"
        | "inf:models:reasoning:set"
        | "inf:models:reasoning:persistent:set"
        | "inf:models:slots:reset",
      args: unknown[],
    ) => {
      const before = told("inf:models:changed").length;
      const { models } = (await dispatch(channel, args)) as ModelSlotsView;
      expect(told("inf:models:changed").slice(before)).toEqual([
        { channel: "inf:models:changed", payload: { ok: true } },
      ]);
      expect(((await dispatch("inf:models:slots", [])) as ModelSlotsView).models).toEqual(models);
      return models.find((model) => offeringKey(model) === key);
    };
    expect(await change("inf:models:slots:set", [key, "premium", true])).toMatchObject({
      slots: ["high", "premium"],
    });
    expect(await change("inf:models:slots:set", [key, "high", false])).toMatchObject({
      slots: ["premium"],
    });
    expect(await change("inf:models:speed:set", [key, "fast"])).toMatchObject({ speed: "fast" });
    expect(await change("inf:models:reasoning:set", [key, "premium", "high"])).toMatchObject({
      reasoning: { premium: { chosen: "high" } },
    });
    expect(await change("inf:models:reasoning:persistent:set", [key, "premium"])).toMatchObject({
      reasoning: { premium: { chosen: "max", persistent: true } },
    });
    expect(await change("inf:models:slots:reset", ["openai-codex"])).toMatchObject({
      slots: ["high"],
    });
  });

  it.each([
    ["checked on this computer", [RIVET.id], onMini(ACME, false)],
    ["checked on another computer", [], onMini(ACME, true)],
  ])("give the crew a custom model %s", async (_where, checked, mini) => {
    const { dispatch, settings } = home([CUSTOM], checked, mini);
    await dispatch("inf:models:slots:set", [`${ACME}/${RIVET.id}`, "high", true]);
    expect(settings.getModelSlots().assignments).toEqual({ [`${ACME}/${RIVET.id}`]: ["high"] });
  });

  it.each([
    ["anywhere", onMini(ACME, false)],
    ["but another connection's of the same name", onMini("fm-custom-fedcba9876543210", true)],
  ])(
    "give the crew no custom model checked %s, though its level turns off",
    async (_where, mini) => {
      const { dispatch, moved } = home([CUSTOM], [], mini);
      const key = `${ACME}/${RIVET.id}`;
      await expect(dispatch("inf:models:slots:set", [key, "high", true])).rejects.toThrow(
        "Check and enable this custom model before assigning it to crew.",
      );
      expect(moved()).toEqual([]);
      await dispatch("inf:models:slots:set", [key, "high", false]);
      expect(moved()).toEqual([{ ok: true }]);
    },
  );
});

describe("the projects in Settings", () => {
  const ORIGIN = "https://github.com/acme/harbour.git";
  const HARBOUR = {
    id: "repo-harbour",
    name: "harbour",
    kind: "project",
    path: "/Users/person/harbour",
    origin: null as string | null,
    delivery: "local-only",
  };

  /** Settings over one project: what each owner beside the registry was asked, in order. */
  function settings(repo = HARBOUR, services: object = {}) {
    const asked: unknown[][] = [];
    const ask =
      (what: string, answer?: unknown) =>
      async (...args: unknown[]) => {
        asked.push([what, ...args]);
        return answer;
      };
    const over = dispatcher({
      repos: {
        list: () => [repo],
        get: (id: string) => (id === repo.id ? repo : undefined),
        projectOf: () => ({ id: "project-harbour", repositories: 1 }),
        check: async () => ({ existing: repo }),
        setup: async () => ({ repo, created: true }),
        checkDetails: async () => {},
        configure: (_id: string, changes: object) => ({ ...repo, ...changes }),
      },
      forges: { knownHosts: () => [], nameOf: () => "GitHub", isSignedIn: () => true },
      forgeAccountToAdd: async () => ({ kind: "use" }),
      homeForges: {
        projectBlock: ask("what blocks it", {
          kind: "not-approved",
          host: "github.com",
          organization: "acme",
          page: `${ORIGIN}/policy`,
        }),
      },
      projectContributions: {
        discover: async () => {},
        choose: ask("contribute to", { ...repo, contributionDestination: "fork" }),
        clearPushAddress: async () => {},
      },
      projectFiles: { applySettings: ask("apply its file") },
      projectSetups: { offerFolder: ask("offer the folder", { name: "harbour" }) },
      batches: {
        refuseSquashOnly: ask("may it batch"),
        checksReading: () => undefined,
        practiceSnapshot: () => undefined,
      },
      batchNames: { files: ask("who names the branch", { files: ["ci.yml"] }) },
      ...services,
    });
    return { ...over, asked };
  }

  it("refuse the personal workspace, which the app already manages", async () => {
    const { dispatch } = settings({ ...HARBOUR, kind: "personal" });
    await expect(
      dispatch("inf:repos:setup", [{ kind: "adopt", path: HARBOUR.path }]),
    ).rejects.toThrow("Your personal workspace is already managed and cannot be added here.");
  });

  it("add a project, naming each account that could not be let into it", async () => {
    const letIn: unknown[] = [];
    const { dispatch } = settings(HARBOUR, {
      computerPort: {
        at: (deviceId: string | null) => ({
          signIns: {
            set: async (change: unknown) => {
              if (deviceId === "studio") throw new Error("Studio is out of reach.");
              letIn.push([deviceId, change]);
            },
          },
        }),
      },
    });
    const accounts = [{ accountId: "acct-there", deviceId: "studio" }, { accountId: "acct-here" }];
    expect(
      await dispatch("inf:repos:setup", [{ kind: "init", name: "harbour" }, accounts]),
    ).toEqual({ repo: HARBOUR, created: true, accountAccessFailed: [accounts[0]] });
    expect(letIn).toEqual([
      [null, { kind: "allow-new-project", accountId: "acct-here", projectId: "project-harbour" }],
    ]);
  });

  it("say which organization keeps a clone out, read as the account it was asked with", async () => {
    const { asked, dispatch } = settings(HARBOUR, {
      repos: {
        list: () => [],
        setup: async () => {
          throw new Error(
            `fatal: unable to access '${ORIGIN}/': The requested URL returned error: 403`,
          );
        },
      },
    });
    const clone = { kind: "clone", origin: ORIGIN };
    for (const spec of [clone, { ...clone, forgeAccount: "583231" }])
      await expect(dispatch("inf:repos:setup", [spec])).rejects.toMatchObject({
        message: expect.stringContaining("acme limits which apps can open its projects"),
        refusal: { text: expect.stringContaining("harbour could not be added.") },
      });
    expect(asked).toEqual([
      ["what blocks it", ORIGIN, {}],
      ["what blocks it", ORIGIN, { account: "583231" }],
    ]);
  });

  it("save where a project contributes, then whatever else changed with it", async () => {
    const { asked, dispatch } = settings();
    const fork = { contributionDestination: "fork" };
    expect(await dispatch("inf:repos:configure", [HARBOUR.id, fork])).toMatchObject(fork);
    expect(await dispatch("inf:repos:configure", [HARBOUR.id, { ...fork, name: "docks" }])).toEqual(
      { ...HARBOUR, name: "docks" },
    );
    expect(asked).toEqual([
      ["contribute to", HARBOUR.id, "fork", false],
      ["contribute to", HARBOUR.id, "fork", false],
    ]);
  });

  it("refuse pull requests to a project kept on this computer", async () => {
    await expect(
      settings().dispatch("inf:repos:configure", [HARBOUR.id, { delivery: "direct-pr" }]),
    ).rejects.toThrow(
      "This project is kept on this computer. Approve where it lives before choosing pull requests.",
    );
  });

  it("ask whether a project can be batched only as batching starts where it already lives", async () => {
    const asks = async (from: object, changes: object) => {
      const { asked, dispatch } = settings({ ...HARBOUR, origin: ORIGIN, ...from });
      await dispatch("inf:repos:configure", [HARBOUR.id, changes]);
      return asked;
    };
    const batched = { delivery: "queue-pr" };
    const pulls = { delivery: "direct-pr" };
    expect(await asks(pulls, batched)).toEqual([["may it batch", HARBOUR.id]]);
    expect(await asks(batched, batched)).toEqual([]);
    expect(await asks(pulls, { ...batched, origin: ORIGIN })).toEqual([]);
  });

  it("read a folder, a batch branch's readers and the batches, and apply a project's own file", async () => {
    const { asked, dispatch } = settings({ ...HARBOUR, delivery: "queue-pr", origin: ORIGIN });
    expect(await dispatch("inf:repos:offer-folder", [HARBOUR.path])).toEqual({ name: "harbour" });
    expect(await dispatch("inf:repos:batch-name-files", [HARBOUR.id, "batch"])).toEqual({
      files: ["ci.yml"],
    });
    const commit = "3f1c9a7be0d24c5f8a6b1e9d7c2f4a5b6c8d9e0f";
    expect(await dispatch("inf:repos:apply-file-settings", [HARBOUR.id, commit])).toMatchObject({
      id: HARBOUR.id,
    });
    await expect(dispatch("inf:repos:apply-file-settings", ["gone", commit])).rejects.toThrow(
      'Unknown repo_id "gone".',
    );
    expect(asked).toEqual([
      ["offer the folder", HARBOUR.path],
      ["who names the branch", HARBOUR.id, "batch"],
      ["apply its file", HARBOUR.id, commit],
      ["apply its file", "gone", commit],
    ]);
    expect(await dispatch("inf:batches:list", [])).toMatchObject({
      repos: [{ repoId: HARBOUR.id, name: "harbour", projectId: "project-harbour" }],
    });
  });
});

describe("what stays saved", () => {
  it("is deleted, kept for a length and removed by the owners of those files", async () => {
    const asked: unknown[][] = [];
    const ask =
      (what: string) =>
      async (...args: unknown[]) => {
        asked.push([what, ...args]);
        return what;
      };
    const { dispatch } = dispatcher({
      integrations: { keptShown: () => false },
      savedOutsideData: { deleteNow: ask("delete outside words") },
      keptFiles: {
        view: () => ({ length: "week" }),
        setLength: ask("keep for"),
        removeAll: ask("remove kept files"),
        computers: ask("read each computer"),
      },
    });
    expect([
      await dispatch("inf:retention:delete-outside", []),
      await dispatch("inf:retention:kept-files:set", ["year"]),
      await dispatch("inf:retention:kept-files:remove", []),
      await dispatch("inf:retention:kept-files:computers", []),
    ]).toEqual(asked.map(([what]) => what));
    expect(asked).toEqual([
      ["delete outside words", undefined],
      ["keep for", "year"],
      ["remove kept files"],
      ["read each computer"],
    ]);
  });
});
