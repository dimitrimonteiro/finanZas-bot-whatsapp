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

The bot is a Node.js service built on
[whatsapp-web.js](https://github.com/pedroslopez/whatsapp-web.js) that talks to
the [FinanZas backend API](https://github.com/dimitrimonteiro/finanZas-backend)
(Spring Boot). The web dashboard is
[finanZas-frontend](https://github.com/dimitrimonteiro/finanZas-frontend);
see the [hub repository](https://github.com/dimitrimonteiro/finanZas) for the
whole ecosystem.

> **Unofficial API caveat:** whatsapp-web.js automates WhatsApp Web through a
> headless Chromium (Puppeteer). It is **not** the official WhatsApp Business
> Platform: it can break when WhatsApp Web changes, and automating a personal
> number carries a risk of the number being banned. Use a dedicated number and
> treat the session folder (`.wwebjs_auth/`) like a credential — whoever copies
> it is logged in as the bot. The long-term path is the official WhatsApp
> Cloud API.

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
4. Group messages, status broadcasts and non-text messages are ignored.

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
| `BOT_API_KEY` | **Yes** | Shared secret sent as `X-Bot-Key` to the backend (with `X-Whatsapp-Id` identifying the sender). The bot exits immediately if it is missing. It must match the backend's key — anyone holding it can impersonate a linked user, so keep it secret and rotate it if it leaks. |
| `API_BASE_URL` | No | Backend API base URL including `/api`. Default: `https://finanzas-backend-bw2f.onrender.com/api`. |
| `SITE_URL` | No | Public site URL shown in the welcome message. Default: `https://finanzas.dev.br`. |

`.env` and the WhatsApp session folders (`.wwebjs_auth/`, `.wwebjs_cache/`) are
git-ignored — never commit them.

## Running

Prerequisites: Node.js 18+, the FinanZas backend reachable at `API_BASE_URL`,
and a WhatsApp account for the bot number.

```bash
git clone https://github.com/dimitrimonteiro/finanZas-bot-whatsapp.git
cd finanZas-bot-whatsapp
npm ci
cp .env.example .env   # set BOT_API_KEY
npm start
```

On first run a QR code is printed in the terminal; scan it from the bot
phone under **WhatsApp → Linked devices**. The session is persisted in
`.wwebjs_auth/` (LocalAuth), so restarts do not need a new scan. If the
connection drops, the bot reconnects with exponential backoff (1s → 60s cap,
with jitter) and logs structured JSON lines (no message bodies, numbers or
secrets). Parser tests run in CI on every push to `main`.

## Scripts

| Command | Description |
|---|---|
| `npm start` | Run the bot (`node index.js`) |
| `npm run dev` | Run with nodemon (auto-restart on changes) |
| `npm test` | Unit tests for the natural-language parser (`node --test`) |

## Project structure

```text
index.js        WhatsApp client, command routing, backend calls, reconnection
parser.js       Pure PT-BR parser: amounts, dates, categories, classification
parser.test.js  node:test unit tests for the parser
```

---

Built by [Dimitri Monteiro](https://github.com/dimitrimonteiro).
