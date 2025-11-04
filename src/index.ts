import crypto from "crypto";
import express, { Request, Response } from "express";
import { config } from "./config";
import { DeadSimpleChatClient } from "./deadsimplechat";
import { SlackService, escapeSlackMrkdwn } from "./slack";
import { InMemoryMirrorStore } from "./storage";

interface SlackEventEnvelope {
  token: string;
  type: string;
  challenge?: string;
  event?: SlackMessageEvent;
}

interface SlackMessageEvent {
  type: string;
  subtype?: string;
  channel?: string;
  user?: string;
  text?: string;
  ts?: string;
  client_msg_id?: string;
  thread_ts?: string;
  bot_id?: string;
}

interface DeadSimpleChatWebhookBody {
  event: string;
  data?: {
    chatMessage?: DeadSimpleChatMessage;
  };
}

interface DeadSimpleChatMessage {
  _id: string;
  chatRoom: string;
  message: string;
  created?: string;
  user?: {
    _id?: string;
    username?: string;
    uniqueUserIdentifier?: string;
  } | null;
}

const app = express();
const store = new InMemoryMirrorStore(config.mirrorTtlMs);
const slackService = new SlackService(config.slack.botToken);
const dscClient = new DeadSimpleChatClient({
  baseUrl: config.deadSimpleChat.baseUrl,
  authToken: config.deadSimpleChat.authToken,
});

const SLACK_SIGNING_VERSION = "v0";

app.get("/healthz", (_req, res) => {
  res.json({ status: "ok" });
});

app.post(
  "/slack/events",
  express.raw({ type: "application/json" }),
  (req: Request, res: Response) => {
    const rawBody =
      req.body instanceof Buffer ? req.body.toString("utf-8") : JSON.stringify(req.body ?? {});

    if (!verifySlackRequest(req, rawBody)) {
      res.status(401).send("Invalid Slack signature");
      return;
    }

    let payload: SlackEventEnvelope;
    try {
      payload = JSON.parse(rawBody) as SlackEventEnvelope;
    } catch (error) {
      console.error("Failed to parse Slack payload", { error });
      res.status(400).send("Invalid JSON");
      return;
    }

    if (payload.type === "url_verification" && payload.challenge) {
      res.status(200).send(payload.challenge);
      return;
    }

    res.status(200).send();

    if (payload.type === "event_callback" && payload.event) {
      void handleSlackEvent(payload.event);
    }
  },
);

app.post(
  "/dsc/webhook",
  express.json({ type: "application/json" }),
  (req: Request, res: Response) => {
    if (config.deadSimpleChat.webhookSecret) {
      const providedSecret = req.header("x-webhook-secret");
      if (providedSecret !== config.deadSimpleChat.webhookSecret) {
        res.status(401).send("Invalid webhook secret");
        return;
      }
    }

    const payload = req.body as DeadSimpleChatWebhookBody;
    res.status(200).send();
    void handleDeadSimpleChatEvent(payload);
  },
);

const handleSlackEvent = async (event: SlackMessageEvent): Promise<void> => {
  if (event.type !== "message") {
    return;
  }
  if (event.subtype && event.subtype !== "file_share") {
    // Ignore message edits, bot messages, etc.
    return;
  }
  if (event.bot_id || !event.channel || !event.user) {
    return;
  }

  if (config.slack.botUserId && event.user === config.slack.botUserId) {
    return;
  }

  const messageId = event.client_msg_id ?? event.ts;
  if (!messageId) {
    return;
  }

  const mapping = config.channelMappings.find(
    (entry) => entry.slackChannelId === event.channel,
  );
  if (!mapping) {
    console.warn("No DeadSimpleChat mapping for Slack channel", { channel: event.channel });
    return;
  }

  const text = event.text?.trim();
  if (!text) {
    console.warn("Skipping Slack message with empty text body", { event });
    return;
  }

  const preparedText = await normalizeSlackText(text);
  const displayName = await slackService.getDisplayName(event.user);
  const dscMessage = `[Slack | ${displayName}] ${preparedText}`;
  const contentSignature = createContentSignature(mapping.chatRoomId, dscMessage);

  if (store.has("slack", messageId) || store.hasContent("slack->dsc", contentSignature)) {
    return;
  }

  try {
    await dscClient.sendChatRoomMessage({
      chatRoomId: mapping.chatRoomId,
      message: dscMessage,
      systemMessage: config.deadSimpleChat.sendAsSystemMessage,
      username: config.deadSimpleChat.sendAsSystemMessage ? undefined : displayName,
    });
    store.set("slack", messageId);
    store.setContent("slack->dsc", contentSignature);
    console.info("Mirrored Slack message to DeadSimpleChat", {
      slackChannel: mapping.slackChannelId,
      chatRoom: mapping.chatRoomId,
    });
  } catch (error) {
    console.error("Failed to mirror Slack message to DeadSimpleChat", { error, event });
  }
};

const handleDeadSimpleChatEvent = async (payload: DeadSimpleChatWebhookBody): Promise<void> => {
  if (payload.event !== "new_chatroom_message" || !payload.data?.chatMessage) {
    return;
  }

  const chatMessage = payload.data.chatMessage;
  const mapping = config.channelMappings.find(
    (entry) => entry.chatRoomId === chatMessage.chatRoom,
  );
  if (!mapping) {
    console.warn("No Slack mapping for DeadSimpleChat room", { chatRoom: chatMessage.chatRoom });
    return;
  }

  const messageId = chatMessage._id;
  if (store.has("deadsimplechat", messageId)) {
    return;
  }

  const text = chatMessage.message?.trim();
  if (!text) {
    return;
  }

  const slackText = buildSlackMessage(chatMessage);
  const contentSignature = createContentSignature(mapping.chatRoomId, chatMessage.message);

  if (store.hasContent("slack->dsc", contentSignature)) {
    // Message originated from Slack; skip to avoid echo.
    store.set("deadsimplechat", messageId);
    return;
  }

  if (store.hasContent("dsc->slack", contentSignature)) {
    return;
  }

  try {
    await slackService.postMessage({
      channel: mapping.slackChannelId,
      text: slackText,
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: slackText,
          },
        },
      ],
      metadata: {
        event_type: "deadsimplechat.mirrored_message",
        event_payload: {
          chatMessageId: chatMessage._id,
          chatRoomId: chatMessage.chatRoom,
        },
      },
    });
    store.set("deadsimplechat", messageId);
    store.setContent("dsc->slack", contentSignature);
    console.info("Mirrored DeadSimpleChat message to Slack", {
      chatRoom: chatMessage.chatRoom,
      slackChannel: mapping.slackChannelId,
    });
  } catch (error) {
    console.error("Failed to mirror DeadSimpleChat message to Slack", { error, chatMessage });
  }
};

const normalizeSlackText = async (text: string): Promise<string> => {
  let output = text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const mentionRegex = /<@([A-Z0-9]+)(?:\|[^>]+)?>/g;
  const mentions = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = mentionRegex.exec(output)) !== null) {
    mentions.add(match[1]);
  }

  for (const userId of mentions) {
    const displayName = await slackService.getDisplayName(userId);
    output = output.replace(
      new RegExp(`<@${userId}(?:\\|[^>]+)?>`, "g"),
      `@${displayName}`,
    );
  }

  return output;
};

const buildSlackMessage = (chatMessage: DeadSimpleChatMessage): string => {
  const username =
    chatMessage.user?.username ??
    chatMessage.user?.uniqueUserIdentifier ??
    "DeadSimpleChat";
  const escapedMessage = escapeSlackMrkdwn(chatMessage.message ?? "");
  return `*${escapeSlackMrkdwn(username)}*: ${escapedMessage}`;
};

const verifySlackRequest = (req: Request, rawBody: string): boolean => {
  const timestamp = req.header("x-slack-request-timestamp");
  const signature = req.header("x-slack-signature");

  if (!timestamp || !signature) {
    return false;
  }

  const requestAge = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (requestAge > 60 * 5) {
    console.warn("Rejecting Slack request that is too old", { timestamp });
    return false;
  }

  const hmac = crypto.createHmac("sha256", config.slack.signingSecret);
  hmac.update(`${SLACK_SIGNING_VERSION}:${timestamp}:${rawBody}`);
  const expectedSignature = `${SLACK_SIGNING_VERSION}=${hmac.digest("hex")}`;

  const expectedBuffer = Buffer.from(expectedSignature, "utf8");
  const providedBuffer = Buffer.from(signature, "utf8");

  if (expectedBuffer.length !== providedBuffer.length) {
    return false;
  }

  const digestMatches = crypto.timingSafeEqual(expectedBuffer, providedBuffer);

  if (!digestMatches) {
    console.warn("Slack signature verification failed");
  }

  return digestMatches;
};

const createContentSignature = (chatRoomId: string, message: string): string => {
  return crypto
    .createHash("sha256")
    .update(`${chatRoomId}:${message}`)
    .digest("hex");
};

const port = config.port;
app.listen(port, () => {
  console.info(`Slack ↔ DeadSimpleChat bridge listening on port ${port}`);
});
