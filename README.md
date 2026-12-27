# SIGOT-XMD

SIGOT-XMD is a Node.js WhatsApp bot backend powered by
[`@whiskeysockets/baileys`](https://github.com/WhiskeySockets/Baileys). It offers a
protected HTTP API for phone-number pairing, connection status, disconnecting,
and bot settings. WhatsApp sessions are stored on disk and can be kept across
deploys with a Railway volume.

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

## API

All `/api/*` routes require the configured API key. Send it as either
`Authorization: Bearer <key>` or `x-api-key: <key>`. `/health` is public and
returns only the HTTP health state. API responses never contain WhatsApp
authentication credentials. Keep the pairing code private: it authorizes
linking your WhatsApp account.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Public HTTP liveness check |
| `GET` | `/api/status` | WhatsApp connection state and reconnect count |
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
`private`), `autoRead`, `autoTyping`, and `aiEnabled`. `aiEnabled` is persisted
as a setting; no AI provider or AI message generation is configured by this
backend. `POST /api/disconnect` explicitly logs out of WhatsApp and deletes the
local session; a new pairing is required afterward.

## Commands and owners

The default command prefix is `.`. In public mode, any user may run `.help`,
`.menu`, and `.ping`. The configured owner(s) may also use `.settings` and
`.set <setting> <value>`, for example `.set prefix !` or
`.set autoRead true`. In private mode, commands are handled only for owners.

Set `OWNER_NUMBER` to one E.164 number or a comma-separated list. Owner
commands are checked against the sending WhatsApp number. Bot settings can
also be changed through the authenticated settings API.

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
6. Configure Base44 with `BOT_API_URL` set to the Railway HTTPS origin (for
   example `https://your-service.up.railway.app`) and `BOT_API_KEY` set to the
   same secret as the Railway service. Have Base44 call the `/api/...` paths
   above and send `Authorization: Bearer <BOT_API_KEY>` or `x-api-key`.

Keep the Railway volume attached to the service and do not share it between
multiple live bot instances. The backend enforces a single WhatsApp socket per
process; running multiple replicas against one session directory is not
supported.

## Checks

```sh
npm test
```

Tests exercise settings validation and API authentication. A successful local
test does not establish a WhatsApp connection or verify a pairing; those must
be completed with a real WhatsApp account and deployed public HTTPS endpoint.
