# SIGOT-XMD

SIGOT-XMD is a Node.js 20+ WhatsApp bot with a built-in responsive dashboard and
HTTP API, powered by
[`@whiskeysockets/baileys`](https://github.com/WhiskeySockets/Baileys). It offers a
protected HTTP API for phone-number pairing, connection status, disconnecting,
bot settings, and bot administration. WhatsApp sessions and bot settings are
stored on disk and can be kept across deploys with a Railway volume.

## Requirements

- Node.js 20 or newer
- A WhatsApp account and a phone that can receive the one-time pairing code
- A long random API key (at least 32 characters)
- An international-format owner phone number

## Run locally

```sh
npm ci
cp .env.example .env
```

Edit `.env` and set `BOT_API_KEY` to a unique secret, and `OWNER_NUMBER` to the
bot owner's WhatsApp number in international format (digits only, for example
`15551234567`). Then start the backend:

```sh
npm start
```

The server listens on `PORT` (default `3000`) on all network interfaces. Visit
`http://localhost:3000/health` to check that the HTTP process is responding.
The backend starts a WhatsApp connection automatically; an unpaired session
waits for a pairing request.

## Built-in dashboard

Open the service's public HTTPS URL in a browser and enter the server's
`BOT_API_KEY`. The dashboard is served by SIGOT-XMD itself; Base44 is optional.
From the dashboard you can check live connection status, request a real pairing
code, disconnect the linked WhatsApp session, update bot settings, and manage
automatic replies. The API key is kept in browser session storage and is not
embedded in dashboard files or returned by the API. Only use the dashboard over
HTTPS on a trusted connection.

## API

All `/api/*` routes require the configured API key. Send it as either
`Authorization: Bearer <key>` or `x-api-key: <key>`. `/health` is public and
returns only the HTTP health state. API responses never contain WhatsApp
authentication credentials. Keep the pairing code private: it authorizes
linking your WhatsApp account.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Public HTTP liveness check |
| `GET` | `/api/status` | Live connection state, registration, uptime, and reconnect count |
| `POST` | `/api/pair` | Request a real Baileys pairing code |
| `POST` | `/api/disconnect` | Log out and remove the saved WhatsApp session |
| `GET` | `/api/settings` | Read configurable bot settings |
| `POST` | `/api/settings` | Update one or more configurable bot settings |

Request a pairing code using an E.164 phone number:

```sh
curl -X POST http://localhost:3000/api/pair \
  -H "Authorization: Bearer $BOT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"phoneNumber":"15551234567"}'
```

The response contains `pairingCode`. On the phone, open WhatsApp's **Linked
devices** screen and enter the code to link this bot. The pairing endpoint
returns a conflict if the session is already registered or another pairing
request is active.

Read status and settings:

```sh
curl http://localhost:3000/api/status -H "x-api-key: $BOT_API_KEY"
curl http://localhost:3000/api/settings -H "x-api-key: $BOT_API_KEY"
```

Update settings with a JSON object containing only the fields to change:

```sh
curl -X POST http://localhost:3000/api/settings \
  -H "x-api-key: $BOT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"prefix":"!","mode":"private","autoRead":true}'
```

Supported settings: `botName`, `ownerName`, `prefix`, `mode` (`public` or
`private`), `autoRead`, `autoTyping`, `aiEnabled`, `welcomeEnabled`,
`goodbyeEnabled`, `antiLinkEnabled`, `statusAutoView`, `statusReaction`,
`welcomeMessage`, `goodbyeMessage`, and `autoReplies`. Auto-reply entries have
`trigger` and `response` strings. API requests are rate limited; pairing-code
requests have a separate, lower limit (120 API requests and 5 pairing requests
per minute per process). JSON API bodies are limited to 128 KB.
`POST /api/disconnect` explicitly logs out of WhatsApp and removes Baileys
session files; a new pairing is required afterward.

## Commands and owners

The default command prefix is `.`. In public mode, any user may run `.menu`,
`.help`, `.alive`, `.ping`, `.owner`, `.info`, `.runtime`, and `.react <emoji>`
(as a reply to a message). In private mode, only owners' messages are handled.

Owner-only commands:

| Command | Action |
| --- | --- |
| `.settings` | Show current bot settings |
| `.set <name> <value>` | Change a scalar setting, for example `.set prefix !` |
| `.kick @member` | Remove mentioned group member(s) |
| `.promote @member` / `.demote @member` | Change mentioned members' group roles |
| `.tagall [message]` | Mention up to 100 group members |
| `.antilink on/off` | Delete group links when the bot is a group admin |
| `.welcome on/off` / `.goodbye on/off` | Toggle group join/leave messages |
| `.status on/off` | Toggle automatic viewing of received statuses |
| `.status react <emoji/off>` | Set or disable a reaction to received statuses |
| `.ai on/off` | Toggle AI replies; requires the optional AI API key |
| `.autoreply list` | List configured trigger phrases |
| `.autoreply add <trigger> \| <response>` | Add a case-insensitive substring reply |
| `.autoreply remove <trigger>` / `.autoreply clear` | Remove configured replies |

Set `OWNER_NUMBER` to one E.164 number or a comma-separated list. Owner
commands are checked against the sending WhatsApp number. Bot settings can
also be changed through the authenticated settings API. Participant management
requires the bot to be a group admin. Welcome/goodbye messages and anti-link
moderation are disabled by default. Configure welcome text with `@user` and
`{group}` placeholders.

`autoRead` marks incoming messages read and `autoTyping` sends typing presence
before command replies. Status viewing/reactions only apply to statuses
delivered to this linked account. Anti-link protection can delete detected
links only when the bot has group-admin rights; it logs a warning rather than
claiming deletion if it lacks permission.

## Optional AI replies

AI replies are off by default. Configure `AI_API_KEY` in the hosting service,
then enable them with `.ai on` or `{"aiEnabled":true}` through the authenticated
settings API. `AI_API_URL` can point to an OpenAI-compatible chat-completions
endpoint and must use HTTPS except for localhost; it defaults to OpenAI's API.
`AI_MODEL` defaults to `gpt-4o-mini`. When enabled, normal incoming text that
does not match an auto-reply or command is sent to that provider and the reply
is returned to WhatsApp. This may incur provider charges. SIGOT-XMD does not
store AI conversation history.

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | No | HTTP port; defaults to `3000` |
| `BOT_API_KEY` | Yes | API secret, minimum 32 characters |
| `API_KEY` | Alternative | Used only when `BOT_API_KEY` is unset |
| `OWNER_NUMBER` | Yes | One or more owner numbers, comma-separated |
| `SESSION_DIR` | No | Baileys session directory; defaults to `./auth_info` |
| `SETTINGS_FILE` | No | Settings JSON path; defaults to `./data/settings.json` |
| `LOG_LEVEL` | No | Pino log level; defaults to `info` |
| `AI_API_KEY` | No | Optional API key for an OpenAI-compatible AI provider |
| `AI_API_URL` | No | AI chat-completions URL; defaults to OpenAI |
| `AI_MODEL` | No | AI model name; defaults to `gpt-4o-mini` |

Do not commit `.env`, API keys, pairing codes, or WhatsApp session files.
Session files contain account credentials; the process creates them with
owner-only file permissions on POSIX systems.

## GitHub setup

1. Push this repository to a private GitHub repository (or otherwise ensure
   that secrets and session files are never committed).
2. Keep `.env`, WhatsApp session files, pairing codes, and API keys out of Git.
   Configure runtime secrets in the hosting service rather than committing
   them or placing them in source files.
3. GitHub repositories do not run a persistent Node.js service themselves.
   Connect the repository to Railway using the instructions below, or deploy
   it through your preferred Node.js host/GitHub Actions workflow.
4. Any hosting workflow must use Node.js 20+, run `npm ci` and `npm start`,
   provide the required environment variables, and mount persistent storage
   for both `SESSION_DIR` and `SETTINGS_FILE`. A public HTTPS host URL is
   required for Base44.

## Railway deployment

1. Push the repository to GitHub and create a Railway project from that
   repository. Railway detects `railway.json`; its build and start commands are
   `npm ci` and `npm start`.
2. In the Railway service's **Variables**, set `BOT_API_KEY` to a random secret
   of at least 32 characters and `OWNER_NUMBER` to the owner's international
   number. Set `LOG_LEVEL` if needed.
3. In the service's **Volumes**, create and attach a persistent volume mounted
   at `/data`. Railway volumes are configured on the service; they cannot be
   created by the repository's `railway.json`.
4. Set `SESSION_DIR=/data/auth_info` and
   `SETTINGS_FILE=/data/settings.json`. The deployment health check uses
   `/health`.
5. Deploy, wait for the HTTP service to become healthy, and copy its public
   HTTPS domain. Request `/api/pair` using the API key, then enter the returned
   code in WhatsApp's Linked devices flow.
6. Open the Railway HTTPS origin (for example
   `https://your-service.up.railway.app`) to use the built-in dashboard. Sign
   in with `BOT_API_KEY`; Base44 is not required. If you do choose to connect a
   separate client such as Base44, configure its `BOT_API_URL` to the HTTPS
   origin and `BOT_API_KEY` to the same secret as the Railway service, then
   send `Authorization: Bearer <BOT_API_KEY>` or `x-api-key`.

Keep the Railway volume attached to the service and do not share it between
multiple live bot instances. The backend enforces a single WhatsApp socket per
process; running multiple replicas against one session directory is not
supported.

## Checks

```sh
npm ci
npm test
npm audit --omit=dev
```

Tests exercise settings validation/persistence, API authentication/rate limits,
and invalid pairing-number rejection. A successful local test does not
establish a WhatsApp connection or verify a pairing; those require a real
WhatsApp account and deployed public HTTPS endpoint.

## Troubleshooting

- **API returns `401`:** Use the same `BOT_API_KEY` as the service, in the
  `Authorization: Bearer ...` header or `x-api-key` header.
- **Pairing returns `409`:** The session is already registered or a pairing
  request is in progress. Check `/api/status`; disconnect only if you intend
  to remove the current login.
- **No pairing code or connection keeps reconnecting:** Check Railway logs,
  outbound network access, and that WhatsApp can link another device. Do not
  expose the code in public logs or dashboards.
- **Links are not removed / group actions fail:** Promote the bot to group
  admin and verify the owner's number is in `OWNER_NUMBER`.
- **AI does not reply:** Set `AI_API_KEY`, confirm the provider URL/model, and
  enable `aiEnabled`. Provider failures are logged and the chat receives a
  generic temporary-unavailable reply.
- **Session disappears after redeploy:** Confirm the Railway volume is mounted
  at `/data` and that `SESSION_DIR` and `SETTINGS_FILE` use paths on that
  volume.
