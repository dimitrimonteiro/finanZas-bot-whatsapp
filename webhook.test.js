const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { verificarWebhook, assinaturaValida, extrairMensagens, criarDedupe } = require("./webhook");
const { normalizarWhatsappId } = require("./handler");

test("verify: token certo devolve o challenge", () => {
    const q = { "hub.mode": "subscribe", "hub.verify_token": "segredo", "hub.challenge": "12345" };
    assert.equal(verificarWebhook(q, "segredo"), "12345");
});

test("verify: token errado ou mode errado rejeita", () => {
    assert.equal(verificarWebhook({ "hub.mode": "subscribe", "hub.verify_token": "x", "hub.challenge": "1" }, "segredo"), null);
    assert.equal(verificarWebhook({ "hub.mode": "unsubscribe", "hub.verify_token": "segredo" }, "segredo"), null);
    assert.equal(verificarWebhook({}, ""), null);
});

test("assinatura: HMAC válido passa, inválido não", () => {
    const body = Buffer.from('{"a":1}');
    const sig = "sha256=" + crypto.createHmac("sha256", "appsecret").update(body).digest("hex");
    assert.equal(assinaturaValida(body, sig, "appsecret"), true);
    assert.equal(assinaturaValida(body, "sha256=deadbeef", "appsecret"), false);
    assert.equal(assinaturaValida(body, undefined, "appsecret"), false);
    assert.equal(assinaturaValida(body, undefined, ""), true); // sem secret: dev
});

test("extrairMensagens: texto sim, statuses e outros tipos não", () => {
    const payload = { entry: [{ changes: [{ value: {
        messages: [
            { id: "wamid.1", from: "5561996198155", type: "text", text: { body: "saldo" } },
            { id: "wamid.2", from: "5561996198155", type: "image", image: {} },
        ],
        statuses: [{ id: "wamid.0", status: "delivered" }],
    } }] }] };
    assert.deepEqual(extrairMensagens(payload), [{ id: "wamid.1", from: "5561996198155", text: "saldo" }]);
    assert.deepEqual(extrairMensagens({}), []);
    assert.deepEqual(extrairMensagens(null), []);
});

test("dedupe: mesmo id só processa uma vez", () => {
    const ja = criarDedupe(2);
    assert.equal(ja("a"), false);
    assert.equal(ja("a"), true);
    assert.equal(ja(null), false);
});

test("normalizarWhatsappId mantém formato legado @c.us", () => {
    assert.equal(normalizarWhatsappId("5561996198155"), "5561996198155@c.us");
    assert.equal(normalizarWhatsappId("+55 61 99619-8155"), "5561996198155@c.us");
});
