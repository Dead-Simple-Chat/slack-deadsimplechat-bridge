import fs from "fs";
import path from "path";
import dotenv from "dotenv";

dotenv.config();

export interface ChannelMapping {
  slackChannelId: string;
  chatRoomId: string;
  description?: string;
}

export interface AppConfig {
  port: number;
  slack: {
    signingSecret: string;
    botToken: string;
    botUserId?: string;
  };
  deadSimpleChat: {
    baseUrl: string;
    authToken: string;
    sendAsSystemMessage: boolean;
    webhookSecret?: string;
  };
  mirrorTtlMs: number;
  channelMappings: ChannelMapping[];
}

const required = (key: string): string => {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
};

const parseBoolean = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined) {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
};

const parseNumber = (value: string | undefined, fallback: number): number => {
  if (!value) {
    return fallback;
  }
  const parsed = Number(value);
  if (Number.isNaN(parsed)) {
    throw new Error(`Unable to parse numeric environment variable value "${value}"`);
  }
  return parsed;
};

const loadChannelMappings = (): ChannelMapping[] => {
  const mappingPath =
    process.env.CHANNEL_MAPPING_PATH ??
    path.resolve(process.cwd(), "config/channel-mappings.json");

  if (!fs.existsSync(mappingPath)) {
    throw new Error(
      `Channel mapping file not found at ${mappingPath}. Copy config/channel-mappings.sample.json as a starting point.`,
    );
  }

  const raw = fs.readFileSync(mappingPath, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Failed to parse channel mapping JSON: ${(error as Error).message}`);
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("Channel mapping file must contain a non-empty JSON array.");
  }

  return parsed.map((entry, index) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as ChannelMapping).slackChannelId !== "string" ||
      typeof (entry as ChannelMapping).chatRoomId !== "string"
    ) {
      throw new Error(
        `Invalid channel mapping at index ${index}. Each entry requires slackChannelId and chatRoomId.`,
      );
    }
    return entry as ChannelMapping;
  });
};

export const config: AppConfig = {
  port: parseNumber(process.env.PORT, 3000),
  slack: {
    signingSecret: required("SLACK_SIGNING_SECRET"),
    botToken: required("SLACK_BOT_TOKEN"),
    botUserId: process.env.SLACK_BOT_USER_ID,
  },
  deadSimpleChat: {
    baseUrl:
      process.env.DEADSIMPLECHAT_BASE_URL ??
      "https://api.deadsimplechat.com/consumer/api/v1",
    authToken: required("DEADSIMPLECHAT_AUTH_TOKEN"),
    sendAsSystemMessage: parseBoolean(
      process.env.DEADSIMPLECHAT_SEND_AS_SYSTEM_MESSAGE,
      true,
    ),
    webhookSecret: process.env.DEADSIMPLECHAT_WEBHOOK_SECRET,
  },
  mirrorTtlMs: parseNumber(process.env.MIRROR_MEMORY_TTL_SECONDS, 86400) * 1000,
  channelMappings: loadChannelMappings(),
};
