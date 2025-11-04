# Slack ↔ DeadSimpleChat Bridge Service

This service mirrors messages between a Slack channel and a DeadSimpleChat chat room.  
Messages posted in Slack are pushed into DeadSimpleChat and vice versa, providing a near real-time, bi-directional bridge.

## Features
- Slack Events API listener with signature verification.
- DeadSimpleChat webhook receiver with optional shared-secret validation.
- Loop protection using message IDs and content signatures.
- Simple mapping from Slack channels to DeadSimpleChat rooms via JSON configuration.
- Configurable delivery mode (system messages vs. pseudo-users).

## Prerequisites
- Node.js 18+ and npm.
- Ability to create/manage Slack apps in the target workspace.
- DeadSimpleChat account with access to the Developer section (for API private key) and Webhooks settings.
- Publicly reachable HTTPS endpoint (use a reverse proxy such as Nginx or Cloudflare to terminate TLS).

## Repository Layout
```
.
├── config/
│   └── channel-mappings.sample.json
├── src/
│   └── *.ts
├── dist/
│   └── *.js (generated)
└── .env.example
```

## Local Setup
1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy the sample configuration:
   ```bash
   cp config/channel-mappings.sample.json config/channel-mappings.json
   cp .env.example .env
   ```
3. Update `.env` with real secrets and flags (see [Environment Variables](#environment-variables)).
4. Edit `config/channel-mappings.json` to map Slack channels to DeadSimpleChat rooms.
5. Start the service in watch mode:
   ```bash
   npm run dev
   ```

### Environment Variables
| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default `3000`). |
| `SLACK_SIGNING_SECRET` | From Slack app **Basic Information → App Credentials**. Used to validate incoming events. |
| `SLACK_BOT_TOKEN` | Bot User OAuth token (begins with `xoxb-`). |
| `SLACK_BOT_USER_ID` | Optional. Helps skip echoes if you know the bot user ID (format `U…`). |
| `DEADSIMPLECHAT_AUTH_TOKEN` | DeadSimpleChat private key (`auth` query param). |
| `DEADSIMPLECHAT_BASE_URL` | API base (defaults to official SaaS endpoint). |
| `DEADSIMPLECHAT_SEND_AS_SYSTEM_MESSAGE` | `true` to post as system messages (default). Set `false` to create transient pseudo-users that mirror Slack display names. |
| `DEADSIMPLECHAT_WEBHOOK_SECRET` | Optional shared secret that must match the `x-webhook-secret` header from your webhook gateway. |
| `CHANNEL_MAPPING_PATH` | Absolute/relative path to the JSON mapping file (default `./config/channel-mappings.json`). |
| `MIRROR_MEMORY_TTL_SECONDS` | Retention window for deduplication cache (default `86400`, i.e. 24 hours). |

### Channel Mapping File
`config/channel-mappings.json` must contain an array of mapping objects:
```json
[
  {
    "slackChannelId": "C0123456789",
    "chatRoomId": "D9M-UJi4m",
    "description": "General chat mirror"
  }
]
```

- `slackChannelId`: Copy from Slack (channel details → More → View channel info → About).
- `chatRoomId`: DeadSimpleChat room identifier (`Dashboard → Chat Rooms → Manage → General → Room ID`). IDs use the short format shown in the docs, for example `apQRt7tRn` or `D9M-UJi4m`.

## Slack App Configuration
1. Create a Slack app (https://api.slack.com/apps) in the target workspace.
2. **Basic Information → App Credentials**: copy the `Signing Secret` and place it in `SLACK_SIGNING_SECRET`.
3. **OAuth & Permissions → Scopes**: add the following Bot Token scopes at minimum:
   - `chat:write` (send messages).
   - `chat:write.public` (optional, for channels the bot is not a member of yet).
   - `channels:history`, `groups:history` (read events from public/private channels).
   - `channels:read`, `groups:read` (discover target channels).
   - `users:read` (resolve display names).
4. **Event Subscriptions**:
   - Enable events.
   - Set the Request URL to `https://YOUR_DOMAIN/slack/events`. Slack will send a challenge—start the service locally via a tunnel (ngrok/Cloudflare Tunnel) or deploy first, then paste the URL so Slack can verify.
   - Subscribe to bot events:
     - `message.channels` (public channels).
     - `message.groups` (for private channels / shared private channels).
5. **Install App** to the workspace, authorize the requested scopes, and copy the Bot User OAuth token (`SLACK_BOT_TOKEN`).
6. Invite the bot user to every channel that needs mirroring.
7. Optional: from the channel members list, open the bot profile → copy the User ID (format `U…`) and set `SLACK_BOT_USER_ID` to help the bridge ignore its own posts.

## DeadSimpleChat Configuration
1. Note the target room ID as mentioned earlier.
2. **Dashboard → Developer → Private Key**: copy the value, set `DEADSIMPLECHAT_AUTH_TOKEN`.
3. **Dashboard → Settings → Webhooks**:
   - Enable Webhooks.
   - Set the webhook endpoint to `https://YOUR_DOMAIN/dsc/webhook`.
   - (Recommended) If your reverse proxy supports it, attach a static header `x-webhook-secret: <secret>` and reuse that value in `DEADSIMPLECHAT_WEBHOOK_SECRET`.
4. Ensure the webhook is configured to fire `new_chatroom_message` events (default).

## Running in Production
1. Build once:
   ```bash
   npm run build
   ```
2. Start with Node, PM2, or systemd. Example systemd unit:
   ```
   [Unit]
   Description=Slack DeadSimpleChat Bridge
   After=network.target

   [Service]
   EnvironmentFile=/etc/slack-dsc-bridge.env
   WorkingDirectory=/opt/slack-dsc-bridge
   ExecStart=/usr/bin/node /opt/slack-dsc-bridge/dist/index.js
   Restart=on-failure
   User=slackbridge

   [Install]
   WantedBy=multi-user.target
   ```
3. Place `.env` values into `/etc/slack-dsc-bridge.env`, one `KEY=value` per line.
4. Front the service with Nginx or another reverse proxy to terminate TLS and forward:
   ```nginx
   server {
     listen 443 ssl;
     server_name bridge.example.com;

     ssl_certificate     /etc/letsencrypt/live/bridge.example.com/fullchain.pem;
     ssl_certificate_key /etc/letsencrypt/live/bridge.example.com/privkey.pem;

     location / {
       proxy_pass http://127.0.0.1:3000;
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto https;
     }
   }
   ```
5. Automate deployment (e.g., GitHub Actions → rsync/SSH) or ship a Docker image. A minimal Dockerfile:
   ```dockerfile
   FROM node:20-alpine
   WORKDIR /app
   COPY package*.json ./
   RUN npm ci --only=production
   COPY dist ./dist
   CMD ["node", "dist/index.js"]
   ```

## Operational Notes
- The deduplication cache defaults to 24 hours; adjust `MIRROR_MEMORY_TTL_SECONDS` if your webhook retries span a different window.
- Logs are written to stdout/stderr—integrate with your log shipper of choice (CloudWatch, Loki, etc.).
- To extend support for files or reactions, inspect the Slack event subtype and the DeadSimpleChat webhook payload. The existing structure keeps those enhancements isolated in `handleSlackEvent` / `handleDeadSimpleChatEvent`.
- Always keep your Slack bot in sync with targeted channels; Slack does not deliver channel messages to bots that are not members.

## Development Tips
- Use `ngrok http 3000` (or similar) when testing Slack/DeadSimpleChat webhooks locally.
- Add Jest or another test harness around `normalizeSlackText` and `createContentSignature` if you extend parsing logic.
- For persistent deduplication across restarts, replace `InMemoryMirrorStore` with a backed store (Redis, DynamoDB, etc.). The class implements an interface so you can swap in your own implementation.
