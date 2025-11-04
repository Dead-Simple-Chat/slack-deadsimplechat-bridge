interface SendChatRoomMessageOptions {
  chatRoomId: string;
  message: string;
  systemMessage: boolean;
  username?: string;
  externalProfilePic?: string;
  uniqueUserIdentifier?: string;
  userAccessToken?: string;
}

export interface DeadSimpleChatClientOptions {
  baseUrl: string;
  authToken: string;
}

export class DeadSimpleChatClient {
  private readonly baseUrl: string;
  private readonly authToken: string;

  constructor(options: DeadSimpleChatClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.authToken = options.authToken;
  }

  async sendChatRoomMessage(options: SendChatRoomMessageOptions): Promise<void> {
    const { chatRoomId, message, systemMessage } = options;

    const url = new URL(`${this.baseUrl}/chatroom/${chatRoomId}/message`);
    url.searchParams.set("auth", this.authToken);

    const body: Record<string, unknown> = {
      message,
    };

    if (systemMessage) {
      body.systemMessage = true;
    } else if (options.userAccessToken) {
      body.userAccessToken = options.userAccessToken;
    } else if (options.username) {
      body.user = {
        username: options.username,
        ...(options.externalProfilePic ? { externalProfilePic: options.externalProfilePic } : {}),
        ...(options.uniqueUserIdentifier
          ? { uniqueUserIdentifier: options.uniqueUserIdentifier }
          : {}),
      };
    } else {
      // fallback: send as system if no user details provided
      body.systemMessage = true;
    }

    try {
      const response = await fetch(url.toString(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(
          `DeadSimpleChat send message failed with status ${response.status}: ${errorBody}`,
        );
      }
    } catch (error) {
      console.error("Failed to send message to DeadSimpleChat", {
        chatRoomId,
        error,
      });
      throw error;
    }
  }
}
