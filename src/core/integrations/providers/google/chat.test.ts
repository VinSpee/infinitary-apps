import { GOOGLE_CHAT_APP_PAGE, NOTICE_ACCEPTED } from "@shared/integrations";
import { fencedSpans } from "@shared/outsideData";
import { afterEach, describe, expect, it } from "vitest";
import type { StandInConversation } from "../../../../../tests/helpers/chatMcpStandIn";
import {
  type GoogleWorld,
  googleWorld,
  probeArrived,
} from "../../../../../tests/helpers/googleWorld";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { GOOGLE_SCOPES } from "./client";

/**
 * Issue #1071: Google Chat joins the Google row through Google's Chat MCP
 * server. The crew finds and reads conversations and sends one message to a
 * space, to a thread or to one person; "Treat sending a message like a Slack
 * post: ask first, with a yes covering one conversation". Each Chat
 * permission is optional, as Drive's is, so an older sign-in keeps its other
 * services.
 *
 * Google is the stand-in (`tests/helpers/googleStandIn.ts`, its Chat server
 * in `tests/helpers/chatMcpStandIn.ts`).
 */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

const REASON = "Lena asked for the call time.";
const chatScope = (name: string) => `https://www.googleapis.com/auth/${name}`;

const LENA = {
  userId: "users/2002",
  displayName: "Lena Ortiz",
  email: "lena@ortiz-studio.com",
};
const SHOOT = { id: "spaces/AAAAshoot01", name: "October shoot" };
const BUDGET = { id: "spaces/AAAAbudget02", name: "October shoot budget" };
const THREAD = `${SHOOT.id}/threads/roof1`;

const space = (
  { id, name }: { id: string; name: string },
  messages: StandInConversation["messages"] = [],
): StandInConversation => ({
  conversationId: id,
  conversationType: "NAMED_SPACE",
  displayName: name,
  members: [LENA],
  messages,
});

/** Signed in with every box ticked unless told otherwise, two spaces in Chat and reads allowed. */
async function signedIn(grant: readonly string[] = GOOGLE_SCOPES): Promise<GoogleWorld> {
  const world = await googleWorld(cleanup);
  const shoot = space(SHOOT, [
    {
      messageId: `${SHOOT.id}/messages/roof1.roof1`,
      threadId: THREAD,
      plaintextBody: "When do we meet on the roof?",
      sender: LENA,
      createTime: "2026-10-22T14:05:00.000Z",
    },
  ]);
  for (const each of [shoot, space(BUDGET)])
    world.google.conversations.set(each.conversationId, each);
  world.google.knobs.consent.grant = [...grant];
  await world.integrations.signIn("google", NOTICE_ACCEPTED);
  await probeArrived(world);
  allowIntegrationReads(world.integrations);
  return world;
}

/** An answer's JSON, read from the one span Google's words are fenced in. */
function parsed(text: string) {
  const [span] = fencedSpans(text);
  if (!span) throw new Error(`Not fenced as data from outside: ${text.slice(0, 120)}`);
  return JSON.parse(span.words) as Record<string, unknown>;
}

const call = (world: GoogleWorld, action: string, input: unknown) =>
  world.integrations.forTask("task-1").call("Google", action, input, undefined, REASON);
const asksOf = (world: GoogleWorld) => world.tasks.get("task-1")?.delivery?.writeAsks ?? [];
const messagesOf = (world: GoogleWorld, id: string) =>
  (world.google.conversations.get(id)?.messages ?? []).map((message) => message.plaintextBody);
/** The Chat tools called since the sign-in's own probe. */
const chatCalls = (world: GoogleWorld) =>
  world.google
    .calls("chat")
    .slice(1)
    .map((seen) => seen.tool);

/** The crew asks to send, which waits having reached nothing; the captain allows it. */
async function send(world: GoogleWorld, input: unknown, allow?: "task") {
  const before = world.google.seen.length;
  expect((await call(world, "send_chat_message", input)).refused).toBe("refused");
  expect(world.google.seen).toHaveLength(before);
  return world.integrations.sendAsk("task-1", asksOf(world).at(0)?.id ?? "", allow);
}

describe("Google Chat on the Google row", () => {
  it("finds a space, lists who is in it, and reads and searches its messages", async () => {
    const world = await signedIn();
    const ask = async (action: string, input: unknown) =>
      parsed((await call(world, action, input)).text);

    expect(await ask("search_chat_conversations", { name: "shoot", max: 1000 })).toEqual({
      conversations: [
        { ...SHOOT, type: "space", last_active: "2026-10-22T14:05:00.000Z" },
        expect.objectContaining({ ...BUDGET, type: "space" }),
      ],
    });
    expect(await ask("list_chat_members", { space: SHOOT.id, max: 10 })).toEqual({
      members: [
        { id: "users/1001", name: "Ada Park", email: "ada.park@gmail.com" },
        { id: LENA.userId, name: LENA.displayName, email: LENA.email },
      ],
    });
    const roof = {
      messages: [
        {
          id: `${SHOOT.id}/messages/roof1.roof1`,
          thread: THREAD,
          from: { id: LENA.userId, name: LENA.displayName, email: LENA.email },
          at: "2026-10-22T14:05:00.000Z",
          text: "When do we meet on the roof?",
        },
      ],
    };
    expect(await ask("list_chat_messages", { space: SHOOT.id, thread: THREAD, max: 5 })).toEqual(
      roof,
    );
    expect(
      await ask("search_chat_messages", { words: ["roof"], from: LENA.email, max: 5 }),
    ).toEqual(roof);
  });

  it("reads a conversation's messages page by page, newest first", async () => {
    const world = await signedIn();
    world.google.conversations.get(SHOOT.id)?.messages.push({
      messageId: `${SHOOT.id}/messages/gear1.gear1`,
      threadId: `${SHOOT.id}/threads/gear1`,
      plaintextBody: "Who brings the tripod?",
      sender: LENA,
      createTime: "2026-10-22T15:00:00.000Z",
    });
    const read = async (page: object) =>
      parsed((await call(world, "list_chat_messages", { space: SHOOT.id, max: 1, ...page })).text);
    const newest = await read({});
    expect(newest).toMatchObject({ messages: [{ text: "Who brings the tripod?" }] });
    const older = await read({ page: newest.next_page });
    expect(older).toMatchObject({ messages: [{ text: "When do we meet on the roof?" }] });
    expect(older).not.toHaveProperty("next_page");
  });

  // Google's reference for search_messages: `isUnread` also takes chat.users.readstate, which the sign-in never asks for.
  it("refuses a search for unread messages before anything reaches Google", async () => {
    const world = await signedIn();
    const refused = await call(world, "search_chat_messages", { unread: true, max: 5 });
    expect(refused.refused).toBe("invalid");
    expect(refused.text).toContain("unread");
    expect(chatCalls(world)).toEqual([]);
  });

  it("sends to a space and into a thread once the captain allows it, with a mention where the text has it", async () => {
    const world = await signedIn();
    const text = `<chat-user data-user="${LENA.userId}"/> 6am, by the lift`;
    const first = await send(world, { space: SHOOT, text });
    expect(first.outcome).toEqual({ kind: "ran" });
    expect(parsed(first.answer ?? "")).toEqual({
      sent: `${SHOOT.id}/messages/m2.m2`,
      thread: `${SHOOT.id}/threads/t2`,
      conversation: SHOOT.id,
    });

    const reply = await send(world, { space: SHOOT, text: "Bring the 85mm", thread: THREAD });
    expect(parsed(reply.answer ?? "")).toMatchObject({ thread: THREAD });
    expect(messagesOf(world, SHOOT.id).slice(1)).toEqual([text, "Bring the 85mm"]);
    expect(messagesOf(world, BUDGET.id)).toEqual([]);
  });

  it("sends to one person by email, in the one direct message started for them", async () => {
    const world = await signedIn();
    const first = await send(world, { person: LENA.email, text: "6am works" });
    const { conversation } = parsed(first.answer ?? "");
    await send(world, { person: LENA.email, text: "Bring the 85mm" });

    expect(messagesOf(world, String(conversation))).toEqual(["6am works", "Bring the 85mm"]);
    expect([...world.google.conversations.keys()]).toEqual([SHOOT.id, BUDGET.id, conversation]);
  });

  it.each([
    [
      "a thread of another space",
      { space: BUDGET, text: "6am", thread: THREAD },
      "thread belongs to another conversation",
    ],
    [
      "11 mentions",
      { space: SHOOT, text: '<chat-user data-email="lena@ortiz-studio.com"/> '.repeat(11) },
      "at most 10 mentions",
    ],
    ["@all", { space: SHOOT, text: "@all 6am" }, "mention everyone"],
    [
      "a tag for users/all",
      { space: SHOOT, text: '6am <chat-user data-user="users/all"/>' },
      "mention everyone",
    ],
    [
      "a space and a person at once",
      { space: SHOOT, person: LENA.email, text: "6am" },
      "one of the two",
    ],
  ])("refuses %s before any card or call to Google", async (_what, input, words) => {
    const world = await signedIn();
    const refused = await call(world, "send_chat_message", input);
    expect(refused.refused).toBe("invalid");
    expect(refused.text).toContain(words);
    expect(asksOf(world)).toEqual([]);
    expect(chatCalls(world)).toEqual([]);
  });

  it("sends ten mentions and words that only look like @all", async () => {
    const world = await signedIn();
    const text = `${'<chat-user data-email="lena@ortiz-studio.com"/> '.repeat(10)}ask @allison or ada@all.example`;
    expect((await send(world, { space: SHOOT, text })).outcome).toEqual({ kind: "ran" });
    expect(messagesOf(world, SHOOT.id).at(-1)).toBe(text);
  });

  it("sends nothing when the space's id has another name than the captain was shown", async () => {
    const world = await signedIn();
    const sent = await send(world, { space: { id: BUDGET.id, name: SHOOT.name }, text: "6am" });
    const why = sent.outcome.kind === "refused" ? sent.outcome.why : "";
    expect(why).toContain(`lists no space ${BUDGET.id} named "${SHOOT.name}"`);
    expect(why).toContain("search_chat_conversations");
    // Its own name is words others in the space can write, which a refusal would hand on unmarked.
    expect(why).not.toContain(BUDGET.name);
    expect(chatCalls(world)).toEqual(["search_conversations"]);
    expect(messagesOf(world, BUDGET.id)).toEqual([]);
  });

  it("names the Chat app a project is missing, and where to set it up", async () => {
    const world = await signedIn();
    world.google.knobs.chatApp = false;
    const sent = await send(world, { space: SHOOT, text: "6am" });
    const why = sent.outcome.kind === "refused" ? sent.outcome.why : "";
    expect(why).toContain("has no Chat app yet");
    expect(why).toContain(`open ${GOOGLE_CHAT_APP_PAGE}?authuser=ada.park%40gmail.com,`);
  });
});

describe("Who a yes to a Chat message covers", () => {
  it("covers one space for the rest of the task, and asks again for another or for that space under another name", async () => {
    const world = await signedIn();
    await send(world, { space: SHOOT, text: "6am" }, "task");
    expect(
      (await call(world, "send_chat_message", { space: SHOOT, text: "By the lift" })).refused,
    ).toBeUndefined();
    expect(messagesOf(world, SHOOT.id).slice(1)).toEqual(["6am", "By the lift"]);

    for (const other of [BUDGET, { id: SHOOT.id, name: BUDGET.name }])
      expect((await call(world, "send_chat_message", { space: other, text: "6am" })).refused).toBe(
        "refused",
      );
    expect(messagesOf(world, BUDGET.id)).toEqual([]);
  });

  it("starts one direct message and sends one message when Google asks before each step", async () => {
    const world = await signedIn();
    for (const tool of ["create_conversation", "send_message"])
      world.google.knobs.confirm.add(tool);
    let sent = await send(world, { person: LENA.email, text: "6am works" });
    const questions: unknown[] = [];
    while (sent.outcome.kind === "refused" && sent.outcome.confirming && questions.length < 5) {
      const { confirming } = sent.outcome;
      const question = asksOf(world).find((ask) => ask.id === confirming);
      const confirm = question?.kind === "integration" ? question.confirm : undefined;
      questions.push([confirm?.asker, confirm?.tool, confirm?.step]);
      sent = await world.integrations.sendAsk("task-1", confirming, "once", "ALLOW_ONCE");
    }

    expect(sent.outcome).toEqual({ kind: "ran" });
    // The send's question carries the action's own name, by which the card
    // and Settings tell it from an earlier one's, and neither reads as a
    // read's, which `step` would name.
    expect(questions).toEqual([
      ["Google Chat", "create_conversation", undefined],
      ["Google Chat", "send_chat_message", undefined],
    ]);
    const { conversation } = parsed(sent.answer ?? "");
    expect(messagesOf(world, String(conversation))).toEqual(["6am works"]);
    expect(world.google.conversations.size).toBe(3);
  });
});

describe("A sign-in without all of Chat", () => {
  it("keeps the other services and says Chat was not added when no Chat permission was granted", async () => {
    const world = await signedIn(GOOGLE_SCOPES.filter((scope) => !scope.includes("/chat.")));
    expect(world.integrations.view().integrations[0]?.client).toMatchObject({ withoutChat: true });
    expect((await call(world, "list_calendars", {})).refused).toBeUndefined();

    const refused = await call(world, "send_chat_message", { space: SHOOT, text: "6am" });
    expect(refused.refused).toBe("refused");
    expect(refused.text).toContain("chooses Sign in again on the Google row");
    expect(asksOf(world)).toEqual([]);
    expect(world.google.calls("chat")).toEqual([]);
  });

  it("sends without the permission to read messages, and names it when the crew reads", async () => {
    const world = await signedIn(
      GOOGLE_SCOPES.filter((scope) => scope !== chatScope("chat.messages.readonly")),
    );
    expect(world.integrations.view().integrations[0]?.client).not.toHaveProperty("withoutChat");
    expect((await send(world, { space: SHOOT, text: "6am" })).outcome).toEqual({ kind: "ran" });
    expect((await call(world, "list_chat_messages", { space: SHOOT.id, max: 5 })).text).toContain(
      "to read messages (chat.messages.readonly)",
    );
  });

  // Google's reference for search_conversations: `participants` also takes chat.memberships or chat.memberships.readonly.
  it("finds a space by name without the permission to see members, and names it when the crew looks for a person", async () => {
    const world = await signedIn(
      GOOGLE_SCOPES.filter((scope) => scope !== chatScope("chat.memberships.readonly")),
    );
    const byPerson = await call(world, "search_chat_conversations", {
      person: LENA.email,
      max: 10,
    });
    expect(byPerson.refused).toBe("refused");
    expect(byPerson.text).toContain("to see a conversation's members (chat.memberships.readonly)");
    expect(chatCalls(world)).toEqual([]);

    const byName = await call(world, "search_chat_conversations", { name: "budget", max: 10 });
    expect(parsed(byName.text)).toMatchObject({ conversations: [{ ...BUDGET }] });
  });
});
