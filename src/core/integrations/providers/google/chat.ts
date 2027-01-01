import { z } from "zod";
import type { IntegrationActionSpec, IntegrationAnswer } from "../../binding";
import { chatScope } from "../../scopes";
import { answer } from "./drive";
import { type GoogleTool, GoogleToolRefused } from "./mcp";

/**
 * Google Chat on the Google row (docs/integrations.md, "Google"): find a
 * conversation, list its members, read and search messages, and send one
 * message to a space, to a thread or to one person, through Chat's MCP
 * server as the person's own sign-in. No action makes a named space or a
 * group chat, changes members, or edits or deletes a message, and none of
 * the permissions below allows an edit or a delete.
 */

const scopeUrl = (name: string) => `https://www.googleapis.com/auth/${name}`;

/** Chat's permissions, each with the words a refusal names it by. */
// i18n-exempt: served to the crew, which stays English
const PERMISSIONS = {
  "chat.spaces.readonly": "see conversations",
  "chat.memberships.readonly": "see a conversation's members",
  "chat.messages.readonly": "read messages",
  "chat.messages.create": "send messages",
  "chat.spaces.create": "start a direct message",
} as const;
type Permission = keyof typeof PERMISSIONS;

/**
 * What the sign-in asks for Chat, each of which the person may leave
 * unticked. `chat.messages` is left out on purpose: it would also allow
 * edits and deletes.
 */
export const CHAT_SCOPES: readonly string[] = Object.keys(PERMISSIONS).map(scopeUrl);

/** The permission the sign-in's probe reads with. */
export const CHAT_PROBE_SCOPE = scopeUrl("chat.spaces.readonly");

/** The action that sends, and Google's own name for the tool it sends with. */
const SEND_ACTION = "send_chat_message";
const SEND_TOOL = "send_message";

/** Google's limits for one message: its mentions, and its size in bytes. */
const MOST_MENTIONS = 10;
const MOST_BYTES = 32_000;

// i18n-exempt: served to the crew, which stays English
const conversationId = z
  .string()
  .regex(
    /^spaces\/[\w-]{1,128}$/,
    "a conversation's id, spaces/…, as search_chat_conversations answers it",
  );
// i18n-exempt: served to the crew, which stays English
const threadId = z
  .string()
  .regex(
    /^spaces\/[\w-]{1,128}\/threads\/[\w.-]{1,256}$/,
    "a thread's id, spaces/…/threads/…, as list_chat_messages answers it",
  );
const instant = z.iso.datetime({ offset: true });
const page = z.string().min(1).max(4096).optional();

const inConversation = (thread: string | undefined, conversation: string | undefined) =>
  thread === undefined ||
  conversation === undefined ||
  thread.startsWith(`${conversation}/threads/`);
// i18n-exempt: served to the crew, which stays English
const OTHER_THREAD = {
  message: "thread belongs to another conversation; name one of this conversation's own threads",
  path: ["thread"],
};

const mentions = (text: string) => text.match(/<chat-user\b/gi)?.length ?? 0;
/** `@all` as a word of its own, so ada@all.example and @allison pass, or a tag that names users/all. */
const mentionsEveryone = (text: string) =>
  /(?<![\w.+-])@all(?![\w-])/i.test(text) || /<[^>]*\busers\/all(?![\w-])[^>]*>/i.test(text);

export const CHAT_ACTIONS: readonly IntegrationActionSpec[] = [
  {
    name: "search_chat_conversations",
    label: "Find Chat conversations",
    effect: "reads",
    // i18n-exempt: served to the crew, which stays English
    description:
      "Find the captain's Google Chat conversations: name finds named spaces whose name contains the words, person finds the direct message with that email address, and neither lists the named spaces the captain is in. max is at most 1000. Google gives named spaces no next page, so an answer as long as max may leave some out: ask with a greater max or a longer name. page continues a search by person from its answer's next_page, given with the same input. Each conversation comes with its id, name, type (space, group or direct) and last activity.",
    input: z
      .strictObject({
        name: z.string().trim().min(1).max(128).optional(),
        person: z.email().optional(),
        max: z.number().int().min(1).max(1000),
        page,
      })
      // i18n-exempt: served to the crew, which stays English
      .refine((value) => value.name === undefined || value.person === undefined, {
        message: "give name or person, not both",
      }),
  },
  {
    name: "list_chat_members",
    label: "List a Chat conversation's members",
    effect: "reads",
    // i18n-exempt: served to the crew, which stays English
    description:
      "List who is in one Google Chat conversation by its id. max is at most 50; page continues from an answer's next_page. Each member comes with an id (users/…), which a mention in send_chat_message takes, a name, and an email address when Google gives one.",
    input: z.strictObject({
      space: conversationId,
      max: z.number().int().min(1).max(50),
      page,
    }),
  },
  {
    name: "list_chat_messages",
    label: "Read Chat messages",
    effect: "reads",
    // i18n-exempt: served to the crew, which stays English
    description:
      "Read one Google Chat conversation's messages by its id, newest first, or one thread's with thread. after and before are times with an offset, such as 2026-10-22T09:00:00Z. max is at most 50; page continues from an answer's next_page, given with the same input. Each message comes with its id, its thread, which send_chat_message replies in, who sent it, when, and its text in Markdown.",
    input: z
      .strictObject({
        space: conversationId,
        thread: threadId.optional(),
        after: instant.optional(),
        before: instant.optional(),
        max: z.number().int().min(1).max(50),
        page,
      })
      .refine((value) => inConversation(value.thread, value.space), OTHER_THREAD),
  },
  {
    name: "search_chat_messages",
    label: "Search Chat messages",
    effect: "reads",
    // i18n-exempt: served to the crew, which stays English
    description:
      "Search messages across the captain's Google Chat conversations. words are keywords; space keeps one conversation, by its id; from is a sender's email address or id (users/…); mentions_me keeps messages that mention the captain; after and before are times with an offset. Give at least one. max is at most 100; page continues from an answer's next_page, given with the same input. Messages come as list_chat_messages answers them.",
    input: z
      .strictObject({
        words: z.array(z.string().trim().min(1).max(128)).min(1).max(10).optional(),
        space: conversationId.optional(),
        from: z.union([z.email(), z.string().regex(/^users\/[\w.-]{1,128}$/)]).optional(),
        mentions_me: z.literal(true).optional(),
        after: instant.optional(),
        before: instant.optional(),
        max: z.number().int().min(1).max(100),
        page,
      })
      .refine(
        ({ max: _max, page: _page, ...given }) =>
          Object.values(given).some((value) => value !== undefined),
        // i18n-exempt: served to the crew, which stays English
        {
          message: "name at least one of words, space, from, mentions_me, after or before",
        },
      ),
  },
  {
    name: SEND_ACTION,
    label: "Send a Chat message",
    effect: "sends",
    scope: chatScope,
    // i18n-exempt: served to the crew, which stays English
    description: `Send one Google Chat message as the captain, to space (a named space's id and its exact name, as search_chat_conversations answers them) or to person (one email address, whose direct message is started when there is none). Give one of the two. thread replies in that thread of the same conversation; without it the message starts a new one. text is Markdown. To mention someone, write Google's tag anywhere in text: <chat-user data-user="users/ID"/> with an id from list_chat_members, or <chat-user data-email="name@example.com"/>. A plain @Name notifies nobody. At most ${MOST_MENTIONS} mentions, and never everyone. Its approval state controls whether the host asks before sending, for each space and person.`,
    input: z
      .strictObject({
        space: z
          .strictObject({ id: conversationId, name: z.string().trim().min(1).max(128) })
          .optional(),
        person: z.email().optional(),
        text: z.string().trim().min(1),
        thread: threadId.optional(),
      })
      // i18n-exempt: served to the crew, which stays English
      .refine((value) => (value.space === undefined) !== (value.person === undefined), {
        message: "give space or person, one of the two",
      })
      .refine((value) => inConversation(value.thread, value.space?.id), OTHER_THREAD)
      // i18n-exempt: served to the crew, which stays English
      .refine((value) => Buffer.byteLength(value.text) <= MOST_BYTES, {
        message: `Google Chat takes at most ${MOST_BYTES} bytes in one message`,
        path: ["text"],
      })
      // i18n-exempt: served to the crew, which stays English
      .refine((value) => mentions(value.text) <= MOST_MENTIONS, {
        message: `Google Chat takes at most ${MOST_MENTIONS} mentions in one message`,
        path: ["text"],
      })
      // i18n-exempt: served to the crew, which stays English
      .refine((value) => !mentionsEveryone(value.text), {
        message:
          "Google Chat lets no AI tool mention everyone (@all or users/all); mention people one by one",
        path: ["text"],
      }),
  },
];

/**
 * The permissions each action's calls take. The send's row covers both ways of
 * sending together: a space's name is looked up, a person's direct message is
 * started. A search by person takes one more (`chatUnavailable`).
 */
const NEEDS: Record<string, readonly Permission[]> = {
  search_chat_conversations: ["chat.spaces.readonly"],
  list_chat_members: ["chat.memberships.readonly"],
  list_chat_messages: ["chat.messages.readonly"],
  search_chat_messages: ["chat.messages.readonly"],
  [SEND_ACTION]: ["chat.messages.create", "chat.spaces.readonly", "chat.spaces.create"],
};

/**
 * Words for a Chat action the sign-in's permissions do not cover; undefined
 * when they do, and for any other action. A call gives its input too, since
 * Google finds a conversation by a participant only for a sign-in that may
 * also see members; the row's list, which has none, keeps the search open.
 */
export function chatUnavailable(
  action: string,
  granted: readonly string[],
  input?: unknown,
): string | undefined {
  const byPerson =
    action === "search_chat_conversations" &&
    (input as { person?: string } | undefined)?.person !== undefined;
  const needs: readonly Permission[] = [
    ...(NEEDS[action] ?? []),
    ...(byPerson ? (["chat.memberships.readonly"] as const) : []),
  ];
  const missing = needs.filter((name) => !granted.includes(scopeUrl(name)));
  if (missing.length === 0) return undefined;
  const named = missing.map((name) => `to ${PERMISSIONS[name]} (${name})`).join(" and ");
  // i18n-exempt: served to the crew, which stays English
  return `Not run: the captain's Google sign-in has no Google Chat permission ${named}, so nothing reached Google. The captain chooses Sign in again on the Google row in Settings -> Integrations and presses Select all on Google's page; everything else on the row keeps working meanwhile.`;
}

/**
 * The tool a question of Google's is about, by the action it is: Google's
 * name for the send differs from the action's, and the card and Settings
 * tell a question about the send itself by the two being one
 * (`integrationConfirmCard`, `IntegrationPlaceKeeps.keptFor`).
 */
export const askedTool = (action: string, tool: string): string =>
  action === SEND_ACTION && tool === SEND_TOOL ? action : tool;

type Conversation = {
  conversationId?: string;
  conversationType?: string;
  displayName?: string;
  lastActiveTimestamp?: string;
};
type User = { displayName?: string; email?: string; userId?: string; userType?: string };
type Message = {
  messageId?: string;
  threadId?: string;
  plaintextBody?: string;
  sender?: User;
  createTime?: string;
  attachments?: { filename?: string; mimeType?: string }[];
};

const TYPES: Record<string, string> = {
  NAMED_SPACE: "space",
  GROUP_CHAT: "group",
  DIRECT_MESSAGE: "direct",
};

const listOf = <T>(value: unknown) => (Array.isArray(value) ? (value as T[]) : []);
const more = (body: Record<string, unknown>) =>
  typeof body.nextPageToken === "string" && body.nextPageToken
    ? { next_page: body.nextPageToken }
    : {};
const who = (user: User | undefined) => ({
  id: user?.userId,
  name: user?.displayName,
  ...(user?.email ? { email: user.email } : {}),
  ...(user?.userType === "APP" ? { app: true } : {}),
});
const read = (message: Message) => ({
  id: message.messageId,
  thread: message.threadId,
  from: who(message.sender),
  at: message.createTime,
  text: message.plaintextBody ?? "",
  ...(message.attachments?.length
    ? {
        attachments: message.attachments.map((file) => ({
          name: file.filename,
          type: file.mimeType,
        })),
      }
    : {}),
});
const messages = (body: Record<string, unknown>) =>
  answer({ messages: listOf<Message>(body.messages).map(read), ...more(body) });

/**
 * Refuse a space whose id Google does not list under the name the captain is
 * shown. The refusal leaves out the name Google gives it: others in the space
 * can write that name, and a refusal reaches the crew as the app's own words.
 */
async function named(chat: GoogleTool, space: { id: string; name: string }): Promise<string> {
  const body = await chat("search_conversations", { spaceNameQuery: space.name, pageSize: 1000 });
  const found = listOf<Conversation>(body.conversations).find(
    (each) => each.conversationId === space.id,
  );
  if (found?.displayName?.trim() !== space.name)
    throw new GoogleToolRefused(
      // i18n-exempt: served to the crew, which stays English
      `Nothing was sent: Google Chat lists no space ${space.id} named "${space.name}" that the captain is in. search_chat_conversations answers each space's id and name.`,
    );
  return space.id;
}

/** The direct message with one person: Google answers the one there is, or starts it. */
async function direct(chat: GoogleTool, person: string): Promise<string> {
  // A change even when Google answers one that was there, so its question never reads as a read's.
  const made = (await chat("create_conversation", { members: [person] }, true)) as Conversation;
  if (typeof made.conversationId !== "string")
    throw new Error(`Google Chat named no conversation with ${person}, so nothing was sent.`);
  return made.conversationId;
}

/** Run one Chat action whose input already passed its schema; `appPage` is where the person sets their Chat app up. */
export async function runChatAction(
  chat: GoogleTool,
  action: string,
  input: unknown,
  appPage: string,
): Promise<IntegrationAnswer> {
  switch (action) {
    case "search_chat_conversations": {
      const v = input as { name?: string; person?: string; max: number; page?: string };
      const body = await chat("search_conversations", {
        ...(v.name ? { spaceNameQuery: v.name } : {}),
        ...(v.person ? { participants: [v.person] } : {}),
        pageSize: v.max,
        ...(v.page ? { pageToken: v.page } : {}),
      });
      return answer({
        conversations: listOf<Conversation>(body.conversations).map((each) => ({
          id: each.conversationId,
          name: each.displayName,
          type: TYPES[each.conversationType ?? ""] ?? each.conversationType,
          last_active: each.lastActiveTimestamp,
        })),
        ...more(body),
      });
    }
    case "list_chat_members": {
      const v = input as { space: string; max: number; page?: string };
      const body = await chat("list_memberships", {
        conversationId: v.space,
        pageSize: v.max,
        ...(v.page ? { pageToken: v.page } : {}),
      });
      return answer({
        members: listOf<{ member?: User }>(body.memberships).map((each) => who(each.member)),
        ...more(body),
      });
    }
    case "list_chat_messages": {
      const v = input as {
        space: string;
        thread?: string;
        after?: string;
        before?: string;
        max: number;
        page?: string;
      };
      return messages(
        await chat("list_messages", {
          conversationId: v.space,
          ...(v.thread ? { threadId: v.thread } : {}),
          ...(v.after ? { startTime: v.after } : {}),
          ...(v.before ? { endTime: v.before } : {}),
          pageSize: v.max,
          ...(v.page ? { pageToken: v.page } : {}),
        }),
      );
    }
    case "search_chat_messages": {
      const v = input as {
        words?: string[];
        space?: string;
        from?: string;
        mentions_me?: true;
        after?: string;
        before?: string;
        max: number;
        page?: string;
      };
      return messages(
        await chat("search_messages", {
          searchParameters: {
            ...(v.words ? { keywords: v.words } : {}),
            ...(v.space ? { conversationId: v.space } : {}),
            ...(v.from ? { sender: v.from } : {}),
            ...(v.mentions_me ? { mentionsMe: true } : {}),
            ...(v.after ? { startTime: v.after } : {}),
            ...(v.before ? { endTime: v.before } : {}),
          },
          pageSize: v.max,
          ...(v.page ? { pageToken: v.page } : {}),
        }),
      );
    }
    case SEND_ACTION: {
      const v = input as {
        space?: { id: string; name: string };
        person?: string;
        text: string;
        thread?: string;
      };
      try {
        const to = v.space ? await named(chat, v.space) : await direct(chat, v.person ?? "");
        if (!inConversation(v.thread, to))
          // i18n-exempt: served to the crew, which stays English
          throw new GoogleToolRefused(
            `Nothing was sent: thread ${v.thread} is not in the direct message with ${v.person}.`,
          );
        const body = await chat(
          SEND_TOOL,
          { conversationId: to, messageText: v.text, ...(v.thread ? { threadId: v.thread } : {}) },
          true,
        );
        const sent = (body.message ?? {}) as Message;
        return answer({ sent: sent.messageId, thread: sent.threadId, conversation: to });
      } catch (error) {
        // Google sends as the project's own Chat app, so a project without one sends nothing.
        if (error instanceof Error && /Google Chat app not found/i.test(error.message))
          // i18n-exempt: served to the crew, which stays English
          throw new GoogleToolRefused(
            `Nothing was sent: the captain's Google Cloud project has no Chat app yet, which Google needs before it sends a Chat message. The captain sets one up once: open ${appPage}, fill in the app name, avatar URL and description, turn off interactive features, and press Save. Reading Chat works without it.`,
          );
        throw error;
      }
    }
    default:
      throw new Error(`Google Chat has no action ${action}.`);
  }
}
