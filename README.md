# FinanZas WhatsApp Bot

[![CI](https://github.com/dimitrimonteiro/finanZas-bot-whatsapp/actions/workflows/ci.yml/badge.svg)](https://github.com/dimitrimonteiro/finanZas-bot-whatsapp/actions/workflows/ci.yml)

WhatsApp companion for **FinanZas**, a personal finance manager. Users register
income and expenses in natural language (PT-BR) and check their monthly summary
without leaving the chat:

```text
gastei 45 uber ontem
entrada 2000 salário
recebi 300 freela 10/10
saldo
```

The bot is a Node.js HTTP service on the official
[WhatsApp Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api)
(webhook in, Graph API out) that talks to
the [FinanZas backend API](https://github.com/dimitrimonteiro/finanZas-backend)
(Spring Boot). The web dashboard is
[finanZas-frontend](https://github.com/dimitrimonteiro/finanZas-frontend);
see the [hub repository](https://github.com/dimitrimonteiro/finanZas) for the
whole ecosystem.

## How it works

1. In the web app, the user opens **Configurações → Integração WhatsApp Bot**
   and generates a single-use linking code (6 characters, expires in 10
   minutes, rate-limited by the backend).
2. The user sends `CONECTAR <code>` to the bot number (pasting just the
   code, as shown in Settings, also works). The bot exchanges the code with
   the backend and the number is linked to the account — no user ID is ever
   pasted into the chat.
3. From then on, any message is either a command or a transaction in natural
   language. The parser (`parser.js`, pure functions with unit tests)
   understands amounts in BR format (`1.234,56`, `35,50`, `35.50`, `2 mil`),
   dates (`hoje`, `ontem`, `anteontem`, `dd/mm[/aaaa]`, `dia 10`,
   America/Sao_Paulo) and infers the category (8 expense, 6 income
   categories) and fixed/variable type from keywords. Because registration
   happens without a confirmation step, ambiguous phrases are rejected with
   a clarifying reply instead of guessed: two unmarked amounts
   (`comprei 3 pizzas 90` — a marked amount wins, as in
   `comprei 3 pizzas por R$ 90`), income and expense verbs together, an
   impossible date (`31/02`) or a non-positive amount. After registering an
   expense, the bot warns when that category's monthly budget passes 80% or
   100%. Repeated message deliveries are deduplicated so a transaction is
   never recorded twice.
4. Non-text messages and delivery statuses are ignored; repeated webhook deliveries are deduplicated by message id.

## Commands

| Message | What it does |
|---|---|
| `CONECTAR <code>` (or just the code) | Link this WhatsApp number to a FinanZas account |
| `gastei 50 no mercado` | Register an expense (category inferred) |
| `entrada 2000 salário` / `recebi 300 freela` | Register income |
| `saldo` (also `resumo`, `mes`) | Month summary: income, expenses, goal deposits, balance, top 3 categories |
| `extrato` (also `ultimos`, `historico`) | Last 8 transactions |
| `desfazer` | Undo the most recent transaction (via `POST /api/lancamentos/desfazer-ultimo`; goal contributions are refused) |
| `ajuda` (also `menu`, `help`, `?`, greetings) | Help message |
| `desconectar` (also `sair`) | Unlink this number from the account |

## Configuration

Copy `.env.example` to `.env` (loaded via `dotenv`) or set the variables in
the process environment:

| Variable | Required | Description |
|---|---|---|
| `BOT_API_KEY` | **Yes** | Shared secret sent as `X-Bot-Key` to the backend (with `X-Whatsapp-Id` identifying the sender). Must match the backend's key. |
| `WHATSAPP_ACCESS_TOKEN` | **Yes** | Cloud API access token (temporary 24h token from API Setup, or a permanent system-user token). |
| `WHATSAPP_PHONE_NUMBER_ID` | **Yes** | Sender phone number ID. Test number +1 555 200-6378 → `1463062676901484`. |
| `WHATSAPP_VERIFY_TOKEN` | **Yes** | String you choose; must match the webhook configuration in the Meta app. |
| `WHATSAPP_APP_SECRET` | Recommended | App secret used to verify `X-Hub-Signature-256`. Without it, webhook signatures are not checked. |
| `API_BASE_URL` | No | Backend API base URL including `/api`. Default: `https://finanzas-backend.fly.dev/api`. |
| `SITE_URL` | No | Public site URL shown in the welcome message. Default: `https://finanzas.dev.br`. |
| `PORT` | No | HTTP port. Default: `3000`. |

`.env` is git-ignored — never commit real tokens or secrets.

## Running

Prerequisites: Node.js 18+, the FinanZas backend reachable at `API_BASE_URL`,
a public HTTPS URL for the webhook, and a Meta app with the WhatsApp product
(current setup: app `1643270074219176`, WABA `1803107474099082`, test sender
+1 555 200-6378 — test mode only talks to up to 5 verified recipients).

```bash
git clone https://github.com/dimitrimonteiro/finanZas-bot-whatsapp.git
cd finanZas-bot-whatsapp
npm ci
cp .env.example .env   # fill BOT_API_KEY + WHATSAPP_* vars
npm start              # listens on PORT (default 3000)
```

Then, in Meta for Developers → app FinanZas → WhatsApp → Configuration, set
the webhook callback URL to `https://<your-host>/webhook`, enter the same
`WHATSAPP_VERIFY_TOKEN`, and subscribe to the `messages` field. The server
answers Meta's verification challenge, verifies `X-Hub-Signature-256` when
`WHATSAPP_APP_SECRET` is set, replies `200` immediately and processes messages
asynchronously. `GET /health` returns `{"status":"ok"}`. Logs are structured
JSON lines (no message bodies, numbers or secrets).

> **ID compatibility:** the Cloud API identifies senders by digits only
> (`5561996198155`), while links created under the old whatsapp-web.js bot
> were stored as `5561996198155@c.us` and the backend matches exactly. The
> bot normalizes to the legacy `@c.us` form before calling the backend, so
> existing links keep working.

## Scripts

| Command | Description |
|---|---|
| `npm start` | Run the bot (`node index.js`) |
| `npm run dev` | Run with nodemon (auto-restart on changes) |
| `npm test` | Unit tests: parser + webhook (`node --test`) |

## Project structure

```text
index.js        HTTP server: webhook verify/receive, Graph API sender
handler.js      Command routing + backend calls (transport-independent)
webhook.js      Pure webhook helpers: verify, signature, parsing, dedupe
parser.js       Pure PT-BR parser: amounts, dates, categories, classification
*.test.js       node:test unit tests (parser + webhook)
```

---

Built by [Dimitri Monteiro](https://github.com/dimitrimonteiro).
