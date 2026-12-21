// Funções puras do webhook da WhatsApp Cloud API (Meta), testáveis.
const crypto = require("node:crypto");

// GET /webhook: a Meta valida a URL com hub.mode/hub.verify_token/hub.challenge.
function verificarWebhook(query, verifyToken) {
    if (!verifyToken) return null;
    if (query["hub.mode"] === "subscribe" && query["hub.verify_token"] === verifyToken) {
        return query["hub.challenge"] ?? "";
    }
    return null;
}

// X-Hub-Signature-256: sha256=<HMAC-SHA256 do corpo cru com o app secret>.
function assinaturaValida(rawBody, signatureHeader, appSecret) {
    if (!appSecret) return true; // sem secret configurado, não bloqueia (dev)
    if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
    const esperado = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
    const recebido = signatureHeader.slice("sha256=".length);
    const a = Buffer.from(esperado);
    const b = Buffer.from(recebido);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Extrai mensagens de texto do payload; ignora statuses e outros tipos.
function extrairMensagens(payload) {
    const mensagens = [];
    for (const entry of payload?.entry ?? []) {
        for (const change of entry?.changes ?? []) {
            for (const msg of change?.value?.messages ?? []) {
                if (msg?.type !== "text" || !msg.from || !msg.text?.body) continue;
                mensagens.push({ id: msg.id ?? null, from: msg.from, text: msg.text.body });
            }
        }
    }
    return mensagens;
}

// Dedupe por message id (a Meta reentrega em caso de timeout/erro).
function criarDedupe(max = 500) {
    const vistos = new Set();
    return (id) => {
        if (!id) return false;
        if (vistos.has(id)) return true;
        vistos.add(id);
        if (vistos.size > max) vistos.delete(vistos.values().next().value);
        return false;
    };
}

module.exports = { verificarWebhook, assinaturaValida, extrairMensagens, criarDedupe };
