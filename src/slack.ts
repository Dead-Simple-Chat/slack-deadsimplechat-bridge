import { WebClient, ChatPostMessageArguments } from "@slack/web-api";

interface CachedUser {
  displayName: string;
  expiresAt: number;
}

export class SlackService {
  private readonly client: WebClient;
  private readonly cache = new Map<string, CachedUser>();

  private readonly cacheTtlMs = 60 * 60 * 1000; // 1 hour

  constructor(botToken: string) {
    this.client = new WebClient(botToken);
  }

  async getDisplayName(userId: string): Promise<string> {
    const cached = this.cache.get(userId);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return cached.displayName;
    }

    try {
      const result = await this.client.users.info({ user: userId });
      const profile = result.user?.profile;
      const displayName =
        profile?.display_name?.trim() ||
        profile?.real_name?.trim() ||
        result.user?.name ||
        userId;

      this.cache.set(userId, {
        displayName,
        expiresAt: now + this.cacheTtlMs,
      });

      return displayName;
    } catch (error) {
      console.error("Failed to load Slack user profile", { userId, error });
      return userId;
    }
  }

  async postMessage(args: ChatPostMessageArguments): Promise<void> {
    try {
      await this.client.chat.postMessage(args);
    } catch (error) {
      console.error("Failed to post message to Slack", { args, error });
      throw error;
    }
  }
}

export const escapeSlackMrkdwn = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
