require("dotenv").config();

// Bot do FinanZas via WhatsApp Cloud API oficial (Meta).
// Servidor HTTP sem framework: GET/POST /webhook + GET /health.
const http = require("node:http");
const axios = require("axios");
const { createHandler } = require("./handler");
const { verificarWebhook, assinaturaValida, extrairMensagens, criarDedupe } = require("./webhook");

const API_BASE_URL = process.env.API_BASE_URL || "https://finanzas-backend.fly.dev/api";
const BOT_API_KEY = process.env.BOT_API_KEY;
const SITE_URL = process.env.SITE_URL || "https://finanzas.dev.br";
const PORT = Number(process.env.PORT || 3000);
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN;
const APP_SECRET = process.env.WHATSAPP_APP_SECRET;
const ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN;
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
const GRAPH_VERSION = process.env.WHATSAPP_GRAPH_VERSION || "v21.0";

// Log estruturado; nunca corpo de mensagem, número ou segredos.
const log = (level, event, meta = {}) => {
    const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...meta });
    if (level === "error") console.error(line);
    else console.log(line);
};

for (const [nome, valor] of Object.entries({
    BOT_API_KEY, WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN,
    WHATSAPP_ACCESS_TOKEN: ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID: PHONE_NUMBER_ID,
})) {
    if (!valor) {
        log("error", "config_missing", { variavel: nome });
        console.error(`Defina a variável de ambiente ${nome} antes de iniciar o bot.`);
        process.exit(1);
    }
}
if (!APP_SECRET) log("warn", "app_secret_missing", { efeito: "assinatura do webhook não verificada" });

const api = axios.create({ baseURL: API_BASE_URL, timeout: 30000 });

// Envia texto pela Graph API. `to` são só dígitos, como a Meta entrega.
async function sendReply(to, text) {
    try {
        const resp = await axios.post(
            `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
            { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { body: text } },
            { headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, "Content-Type": "application/json" }, timeout: 30000 }
        );
        log("info", "send_ok", { status: resp.status });
    } catch (error) {
        log("error", "send_failed", { status: error.response?.status ?? null, codigo: error.response?.data?.error?.code ?? error.code ?? null });
    }
}

const { handleMessage } = createHandler({ api, botApiKey: BOT_API_KEY, siteUrl: SITE_URL, sendReply, log });
const jaProcessada = criarDedupe();

const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");

    if (req.method === "GET" && url.pathname === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ status: "ok" }));
    }

    if (req.method === "GET" && url.pathname === "/webhook") {
        const challenge = verificarWebhook(Object.fromEntries(url.searchParams), VERIFY_TOKEN);
        if (challenge === null) {
            res.writeHead(403); return res.end();
        }
        res.writeHead(200, { "Content-Type": "text/plain" });
        return res.end(challenge);
    }

    if (req.method === "POST" && url.pathname === "/webhook") {
        const chunks = [];
        let tamanho = 0;
        req.on("data", (chunk) => {
            tamanho += chunk.length;
            if (tamanho > 1_000_000) req.destroy();
            else chunks.push(chunk);
        });
        req.on("end", () => {
            const raw = Buffer.concat(chunks);
            if (!assinaturaValida(raw, req.headers["x-hub-signature-256"], APP_SECRET)) {
                log("warn", "webhook_bad_signature");
                res.writeHead(403); return res.end();
            }
            // Responde 200 rápido (a Meta reentrega se demorar) e processa depois.
            res.writeHead(200); res.end();
            let payload;
            try { payload = JSON.parse(raw.toString("utf8")); } catch { return; }
            const msgs = extrairMensagens(payload);
            for (const e of payload?.entry ?? []) for (const c of e?.changes ?? []) for (const st of c?.value?.statuses ?? []) log("info", "status", { status: st.status, codigo: st.errors?.[0]?.code ?? null, titulo: st.errors?.[0]?.title ?? null });
            log("info", "webhook_received", { mensagens: msgs.length });
            for (const msg of msgs) {
                if (jaProcessada(msg.id)) continue;
                handleMessage(msg).catch((error) =>
                    log("error", "message_failed", { codigo: error.code ?? null }));
            }
        });
        return;
    }

    res.writeHead(404); res.end();
});

server.listen(PORT, () => log("info", "ready", { port: PORT }));
