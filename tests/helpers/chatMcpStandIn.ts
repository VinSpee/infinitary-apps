/**
 * Google Chat's MCP server, as the Google stand-in serves it
 * (`googleStandIn.ts`): the tools the Google row calls, by Google's own
 * name, input fields and answer shapes as `tools/list` on
 * chatmcp.googleapis.com gave them, over the SDK's 2026-07-28 server.
 *
 * Only what Google's list, its descriptions and its setup guide state is
 * modelled, and what they leave open is assumed here, for only a call to
 * Google's own server proves it:
 * - search_conversations finds named spaces by a part of their name in any
 *   case, a direct message by its one participant, and with neither lists
 *   the named spaces; only conversations the person is in. Only a search by
 *   participant has a next page, and it takes the permission to see members
 *   too, as Google's reference for the tool says.
 * - create_conversation with one member answers the direct message there is,
 *   or starts it.
 * - send_message refuses more than 10 `chat-user` tags and a mention of
 *   everyone. Google's guide says sending needs a Chat app configured in the
 *   project and reading does not; the refusal without one is the Chat API's
 *   own, "Google Chat app not found.", which starting a conversation is
 *   assumed to answer too.
 * - list_messages and search_messages answer the newest message first.
 * A tool answers a key without its permission Google's insufficient-scopes
 * refusal.
 */

import { type CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type ApprovalWorld, askingFirst } from "./googleMcpStandIn";

export type StandInChatUser = { userId: string; displayName: string; email?: string };

/** One message as Google's `ChatMessage` names its fields. */
export type StandInChatMessage = {
  messageId: string;
  threadId: string;
  plaintextBody: string;
  sender: StandInChatUser;
  createTime: string;
};

export type StandInConversation = {
  conversationId: string;
  conversationType: "NAMED_SPACE" | "GROUP_CHAT" | "DIRECT_MESSAGE";
  displayName: string;
  /** Who is in it besides the person signed in. */
  members: StandInChatUser[];
  messages: StandInChatMessage[];
};

export type ChatWorld = {
  conversations: Map<string, StandInConversation>;
  /** The person signed in. */
  me: () => StandInChatUser;
  /** The permissions the request's key was granted. */
  granted: () => string[];
  now: () => number;
  /** The person's Google Cloud project has a Chat app configured. */
  chatApp: () => boolean;
  /** Google took a message. */
  took: () => void;
  /** Google's question before the tools it names, as Gmail's stand-in asks it. */
  asks: ApprovalWorld;
};

const ANSWER = z.looseObject({});
const READS = { readOnlyHint: true };
const paging = { pageSize: z.number().int().optional(), pageToken: z.string().optional() };

const text = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value as Record<string, unknown>,
});
const refused = (words: string): CallToolResult => ({
  content: [{ type: "text", text: words }],
  isError: true,
});
const NO_CHAT_APP =
  "Google Chat app not found. To create a Chat app, you must turn on the Chat API and configure the app in the Google Cloud console.";

/** Google Chat's MCP server, one per request. */
export function chatMcpServer(world: ChatWorld): McpServer {
  const server = askingFirst(new McpServer({ name: "chatmcp", version: "ESF" }), world.asks);
  const without = (permission: string) =>
    world.granted().includes(`https://www.googleapis.com/auth/${permission}`)
      ? undefined
      : refused("Request had insufficient authentication scopes.");
  const paged = <T>(all: readonly T[], size: number, token: string | undefined) => {
    const from = Number(token ?? 0);
    return {
      page: all.slice(from, from + size),
      ...(from + size < all.length ? { next: { nextPageToken: String(from + size) } } : {}),
    };
  };
  const shown = ({ members: _members, messages, ...conversation }: StandInConversation) => ({
    ...conversation,
    lastActiveTimestamp: messages.at(-1)?.createTime ?? new Date(world.now()).toISOString(),
  });
  const between = (message: StandInChatMessage, after?: string, before?: string) =>
    (!after || message.createTime > new Date(after).toISOString()) &&
    (!before || message.createTime < new Date(before).toISOString());

  server.registerTool(
    "search_conversations",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({
        spaceNameQuery: z.string().max(1000).optional(),
        participants: z.array(z.string()).optional(),
        ...paging,
      }),
      annotations: READS,
    },
    async ({ spaceNameQuery, participants, pageSize, pageToken }) => {
      const scope =
        without("chat.spaces.readonly") ??
        (participants ? without("chat.memberships.readonly") : undefined);
      if (scope) return scope;
      const found = [...world.conversations.values()].filter((each) =>
        participants
          ? each.conversationType !== "NAMED_SPACE" &&
            each.members.length === participants.length &&
            each.members.every((member) => participants.includes(member.email ?? ""))
          : each.conversationType === "NAMED_SPACE" &&
            each.displayName.toLowerCase().includes((spaceNameQuery ?? "").toLowerCase()),
      );
      const { page, next } = paged(found, pageSize ?? 20, pageToken);
      return text({ conversations: page.map(shown), ...(participants ? next : {}) });
    },
  );
  server.registerTool(
    "list_memberships",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({ conversationId: z.string(), ...paging }),
      annotations: READS,
    },
    async ({ conversationId, pageSize, pageToken }) => {
      const scope = without("chat.memberships.readonly");
      if (scope) return scope;
      const conversation = world.conversations.get(conversationId);
      if (!conversation) return refused("Requested entity was not found.");
      const { page, next } = paged(
        [world.me(), ...conversation.members],
        pageSize ?? 20,
        pageToken,
      );
      return text({
        memberships: page.map((member) => ({
          member: { ...member, userType: "HUMAN" },
          role: "MEMBER",
          state: "JOINED",
        })),
        ...next,
      });
    },
  );
  server.registerTool(
    "list_messages",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({
        conversationId: z.string(),
        threadId: z.string().optional(),
        startTime: z.string().optional(),
        endTime: z.string().optional(),
        ...paging,
      }),
      annotations: READS,
    },
    async ({ conversationId, threadId, startTime, endTime, pageSize, pageToken }) => {
      const scope = without("chat.messages.readonly");
      if (scope) return scope;
      const conversation = world.conversations.get(conversationId);
      if (!conversation) return refused("Requested entity was not found.");
      const { page, next } = paged(
        conversation.messages
          .filter((message) => threadId === undefined || message.threadId === threadId)
          .filter((message) => between(message, startTime, endTime))
          .reverse(),
        pageSize ?? 20,
        pageToken,
      );
      return text({ messages: page, ...next });
    },
  );
  server.registerTool(
    "search_messages",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({
        searchParameters: z.strictObject({
          keywords: z.array(z.string()).optional(),
          conversationId: z.string().optional(),
          sender: z.string().optional(),
          mentionsMe: z.boolean().optional(),
          startTime: z.string().optional(),
          endTime: z.string().optional(),
        }),
        ...paging,
      }),
      annotations: READS,
    },
    async ({ searchParameters: by, pageSize, pageToken }) => {
      const scope = without("chat.messages.readonly");
      if (scope) return scope;
      const found = [...world.conversations.values()]
        .filter((each) => !by.conversationId || each.conversationId === by.conversationId)
        .flatMap((each) => each.messages)
        .filter((message) =>
          (by.keywords ?? []).every((word) =>
            message.plaintextBody.toLowerCase().includes(word.toLowerCase()),
          ),
        )
        .filter(
          (message) =>
            !by.sender || [message.sender.email, message.sender.userId].includes(by.sender),
        )
        .filter((message) => !by.mentionsMe || message.plaintextBody.includes(world.me().userId))
        .filter((message) => between(message, by.startTime, by.endTime))
        .sort((a, b) => b.createTime.localeCompare(a.createTime));
      const { page, next } = paged(found, pageSize ?? 25, pageToken);
      return text({ messages: page, ...next });
    },
  );
  server.registerTool(
    "create_conversation",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({ members: z.array(z.string()).length(1) }),
      annotations: { readOnlyHint: false },
    },
    async ({ members: [email = ""] }) => {
      const scope = without("chat.spaces.create");
      if (scope) return scope;
      if (!world.chatApp()) return refused(NO_CHAT_APP);
      const existing = [...world.conversations.values()].find(
        (each) =>
          each.conversationType === "DIRECT_MESSAGE" &&
          each.members.some((member) => member.email === email),
      );
      if (existing) return text(shown(existing));
      const started: StandInConversation = {
        conversationId: `spaces/dm${world.conversations.size + 1}`,
        conversationType: "DIRECT_MESSAGE",
        displayName: email,
        members: [{ userId: `users/${email}`, displayName: email, email }],
        messages: [],
      };
      world.conversations.set(started.conversationId, started);
      return text(shown(started));
    },
  );
  server.registerTool(
    "send_message",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({
        conversationId: z.string(),
        messageText: z.string(),
        threadId: z.string().optional(),
      }),
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async ({ conversationId, messageText, threadId }) => {
      const scope = without("chat.messages.create");
      if (scope) return scope;
      if (!world.chatApp()) return refused(NO_CHAT_APP);
      const conversation = world.conversations.get(conversationId);
      if (!conversation) return refused("Requested entity was not found.");
      if (threadId && !conversation.messages.some((message) => message.threadId === threadId))
        return refused("Requested entity was not found.");
      if ((messageText.match(/<chat-user /g)?.length ?? 0) > 10)
        return refused("A maximum of 10 mentions are allowed per message.");
      if (/(?<![\w.])@all\b|users\/all\b/.test(messageText))
        return refused("Mentioning all users is not allowed.");
      const at = conversation.messages.length + 1;
      const message: StandInChatMessage = {
        messageId: `${conversationId}/messages/m${at}.m${at}`,
        threadId: threadId ?? `${conversationId}/threads/t${at}`,
        plaintextBody: messageText,
        sender: world.me(),
        createTime: new Date(world.now()).toISOString(),
      };
      conversation.messages.push(message);
      world.took();
      return text({ message });
    },
  );
  return server;
}
