require("dotenv").config();

const { Client, LocalAuth } = require("whatsapp-web.js");
const qrcode = require("qrcode-terminal");
const axios = require("axios");
const {
    TZ,
    semAcento,
    hojeSP,
    mesAtualSP,
    formatarDataBR,
    CATEGORIAS_SAIDA,
    CATEGORIAS_ENTRADA,
    interpretarTransacao,
    classificarTransacao,
    extrairCodigoVinculo,
} = require("./parser");

const API_BASE_URL =
    process.env.API_BASE_URL || "https://finanzas-backend-rmik.onrender.com/api";
const BOT_API_KEY = process.env.BOT_API_KEY;
const SITE_URL = process.env.SITE_URL || "https://finanzas.dev.br";

// Log estruturado (uma linha JSON por evento). Nunca registrar corpo de
// mensagem, número do usuário, payload da API ou a BOT_API_KEY.
const log = (level, event, meta = {}) => {
    const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...meta });
    if (level === "error") console.error(line);
    else console.log(line);
};

// Resume um erro de API sem despejar a resposta (que pode conter dados do usuário).
const logErroApi = (event, error) =>
    log("error", event, {
        status: error.response?.status ?? null,
        codigo: error.response?.data?.erro ?? error.code ?? null,
    });

if (!BOT_API_KEY) {
    log("error", "config_missing", { variavel: "BOT_API_KEY" });
    console.error("Defina a variável de ambiente BOT_API_KEY antes de iniciar o bot.");
    process.exit(1);
}

const api = axios.create({ baseURL: API_BASE_URL, timeout: 30000 });
const apiHeaders = (whatsappId) => ({
    "X-Bot-Key": BOT_API_KEY,
    "X-Whatsapp-Id": whatsappId,
});

// Cache de vínculos com TTL: desvincular pelo site passa a valer aqui em
// até 10 min mesmo sem nenhuma chamada falhar com 401 antes.
const VINCULO_TTL_MS = 10 * 60 * 1000;
const vinculados = new Map(); // whatsappId -> timestamp da confirmação

const client = new Client({
    authStrategy: new LocalAuth({ clientId: "finanzas-bot" }),
    puppeteer: {
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
    },
});

// Reconexão com backoff exponencial (1s, 2s, 4s, ...) limitado a 60s,
// para não martelar o WhatsApp Web quando a sessão cai em loop.
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 60000;
let reconnectAttempts = 0;
let reconnectTimer = null;

function agendarReconexao(motivo) {
    if (reconnectTimer) return;
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempts, RECONNECT_MAX_MS)
        + Math.floor(Math.random() * 1000); // jitter
    reconnectAttempts += 1;
    log("warn", "reconnect_scheduled", { motivo, tentativa: reconnectAttempts, delayMs: delay });
    reconnectTimer = setTimeout(async () => {
        reconnectTimer = null;
        try {
            await client.initialize();
        } catch (error) {
            logErroApi("reconnect_failed", error);
            agendarReconexao("initialize_failed");
        }
    }, delay);
}

client.on("qr", (qr) => {
    qrcode.generate(qr, { small: true });
    log("info", "qr_received");
    console.log("Escaneie o QR code acima em WhatsApp > Aparelhos conectados.");
});

client.on("ready", () => {
    reconnectAttempts = 0;
    // Só a origem: a URL configurada poderia conter credenciais.
    let apiOrigin = null;
    try { apiOrigin = new URL(API_BASE_URL).origin; } catch { /* mantém null */ }
    log("info", "ready", { apiOrigin });
});

client.on("auth_failure", () => {
    log("error", "auth_failure");
    agendarReconexao("auth_failure");
});

client.on("disconnected", (reason) => {
    log("warn", "disconnected", { reason: String(reason) });
    agendarReconexao("disconnected");
});

const formatCurrency = (value) =>
    new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);

async function verificarVinculo(whatsappId) {
    const confirmadoEm = vinculados.get(whatsappId);
    if (confirmadoEm && Date.now() - confirmadoEm < VINCULO_TTL_MS) return true;
    try {
        await api.get("/whatsapp/status", { headers: apiHeaders(whatsappId) });
        vinculados.set(whatsappId, Date.now());
        return true;
    } catch (error) {
        if (error.response?.status === 401 && error.response.data?.erro === "nao_vinculado") {
            return false;
        }
        throw error;
    }
}

async function tratarDesvinculo(error, message) {
    if (error.response?.status === 401 && error.response.data?.erro === "nao_vinculado") {
        vinculados.delete(message.from);
        await message.reply('Sua conta foi desconectada. Envie "oi" para conectar novamente.');
        return true;
    }
    return false;
}

async function conectar(message, body) {
    const whatsappId = message.from;
    const codigo = extrairCodigoVinculo(body);

    if (!codigo) {
        await message.reply(
            "❌ Código inválido. No site, vá em *Configurações*, clique em *Gerar código de conexão* e envie aqui:\n\nCONECTAR SEU_CODIGO"
        );
        return;
    }

    try {
        await api.post("/whatsapp/vincular", { codigo }, { headers: apiHeaders(whatsappId) });
        vinculados.set(whatsappId, Date.now());
        await message.reply(`✅ Pronto, você está conectado!\n\n${textoAjuda()}`);
    } catch (error) {
        const erro = error.response?.data?.erro;
        if (erro === "muitas_tentativas") {
            await message.reply("⛔ Muitas tentativas incorretas. Aguarde 10 minutos e gere um novo código no site.");
        } else if (erro === "codigo_invalido") {
            await message.reply("❌ Código inválido ou expirado. Gere um novo código no site (Configurações) e tente de novo.");
        } else {
            logErroApi("link_failed", error);
            await message.reply("⚠️ Não consegui concluir a conexão agora. Tente novamente em instantes.");
        }
    }
}

const textoBoasVindas = () =>
    `Seja bem-vindo(a) ao WhatsApp do FinanZas! 💰
Para usar, entre no site ${SITE_URL}, faça login e, em *Configurações*, clique em *Gerar código de conexão*.
Depois envie o código aqui, assim:

CONECTAR SEU_CODIGO

(ou só o código, colado da tela de Configurações)`;

const textoAjuda = () =>
    `*FinanZas* 💰
Registre tudo em uma mensagem:

• 35 saida coca-cola
• saida 120 mercado
• gastei 45 uber ontem
• entrada 2000 salário
• recebi 300 freela 10/10

*Comandos*
• *saldo*: resumo do mês
• *extrato*: últimos lançamentos
• *desfazer*: apaga seu lançamento mais recente
• *ajuda*: esta mensagem
• *desconectar*: desvincula o WhatsApp`;

const textoNaoEntendi = () =>
    `Não entendi 🤔
Tente assim: *35 saida coca-cola* ou *entrada 2000 salário*.
Envie *ajuda* para ver mais exemplos.`;

async function avisoOrcamento(whatsappId, categoria) {
    try {
        const headers = apiHeaders(whatsappId);
        const [orcamentos, saidas] = await Promise.all([
            api.get("/orcamentos", { headers }),
            api.get("/saidas", { headers }),
        ]);

        const orcamento = orcamentos.data.find((o) => o.categoria === categoria);
        if (!orcamento) return null;

        const limite = Number(orcamento.limite);
        if (!(limite > 0)) return null;
        const mes = mesAtualSP();
        const gasto = saidas.data
            .filter((s) => !s.metaId && (s.categoria || "outros") === categoria && String(s.data).startsWith(mes))
            .reduce((acc, s) => acc + Number(s.valor), 0);

        const pct = (gasto / limite) * 100;
        const nome = CATEGORIAS_SAIDA[categoria].nome;

        if (pct >= 100) {
            return `🚨 Orçamento de *${nome}* estourado: ${formatCurrency(gasto)} de ${formatCurrency(limite)} (${Math.round(pct)}%).`;
        }
        if (pct >= 80) {
            return `⚠️ Orçamento de *${nome}* em ${Math.round(pct)}%: ${formatCurrency(gasto)} de ${formatCurrency(limite)}.`;
        }
        return null;
    } catch (error) {
        // Alerta é best-effort: não derruba o registro, mas fica no log.
        logErroApi("budget_warning_failed", error);
        return null;
    }
}

async function registrar(message, t) {
    const whatsappId = message.from;
    const { tipo, categoria, fixa } = classificarTransacao(t);
    const isEntrada = tipo === "entrada";

    const descricao = (t.descricao || (isEntrada ? "Entrada via WhatsApp" : "Saída via WhatsApp")).slice(0, 255);
    const data = t.dataISO || hojeSP();

    const payload = isEntrada
        ? { descricao, valor: t.valor, data, categoria }
        : { descricao, valor: t.valor, data, categoria, tipo: fixa ? "fixa" : "variável" };

    try {
        await api.post(isEntrada ? "/entradas" : "/saidas", payload, {
            headers: apiHeaders(whatsappId),
        });

        const cfg = (isEntrada ? CATEGORIAS_ENTRADA : CATEGORIAS_SAIDA)[categoria];
        const quando = data === hojeSP() ? "hoje" : formatarDataBR(data);
        const detalhe = isEntrada ? `${cfg.icone} ${cfg.nome}` : `${cfg.icone} ${cfg.nome} · ${payload.tipo}`;

        await message.reply(
            `✅ *${isEntrada ? "Entrada" : "Saída"} registrada!*
${isEntrada ? "💰" : "💸"} ${formatCurrency(t.valor)} · ${descricao}
${detalhe} · ${quando}

Errou? Envie *desfazer*.`
        );

        // Alerta de orçamento (só para saídas do mês atual)
        if (!isEntrada && data.startsWith(mesAtualSP())) {
            const aviso = await avisoOrcamento(whatsappId, categoria);
            if (aviso) await message.reply(aviso);
        }
    } catch (error) {
        if (await tratarDesvinculo(error, message)) return;

        logErroApi("register_failed", error);
        if (error.response?.status === 400) {
            await message.reply("❌ Não consegui registrar: confira o valor e a descrição.");
        } else {
            await message.reply("⚠️ Não consegui registrar agora. Tente novamente em instantes.");
        }
    }
}

async function desfazer(message) {
    // O backend apaga o lançamento mais recente do usuário (entrada ou
    // saída) e devolve o que foi removido. O bot não pode apagar por id:
    // a allowlist de rotas do bot bloqueia DELETE /entradas|saidas/{id}.
    try {
        const { data } = await api.post(
            "/lancamentos/desfazer-ultimo",
            {},
            { headers: apiHeaders(message.from) }
        );
        const detalhe = data?.descricao
            ? `: ${data.descricao} · ${formatCurrency(data.valor)}`
            : "";
        await message.reply(`↩️ Lançamento desfeito${detalhe}.`);
    } catch (error) {
        if (await tratarDesvinculo(error, message)) return;

        if (error.response?.status === 404) {
            await message.reply("Não encontrei um lançamento recente para desfazer.");
        } else if (error.response?.status === 409) {
            await message.reply(
                "⚠️ O último lançamento é um aporte de meta e só pode ser removido pela tela de Metas no site."
            );
        } else {
            logErroApi("undo_failed", error);
            await message.reply("⚠️ Não consegui desfazer agora. Tente novamente em instantes.");
        }
    }
}

async function resumoDoMes(message) {
    const headers = apiHeaders(message.from);
    try {
        const [e, s] = await Promise.all([
            api.get("/entradas", { headers }),
            api.get("/saidas", { headers }),
        ]);

        const mes = mesAtualSP();
        const doMes = (x) => String(x.data || "").startsWith(mes);
        const soma = (arr) => arr.reduce((acc, x) => acc + Number(x.valor), 0);

        const entradas = e.data.filter(doMes);
        const saidas = s.data.filter(doMes);
        const gastos = saidas.filter((x) => !x.metaId);
        const aportes = soma(saidas.filter((x) => x.metaId));

        const totalEntradas = soma(entradas);
        const totalGastos = soma(gastos);
        const saldo = totalEntradas - totalGastos - aportes;

        const porCategoria = {};
        gastos.forEach((x) => {
            const c = CATEGORIAS_SAIDA[x.categoria] ? x.categoria : "outros";
            porCategoria[c] = (porCategoria[c] || 0) + Number(x.valor);
        });
        const top = Object.entries(porCategoria).sort((a, b) => b[1] - a[1]).slice(0, 3);

        const nomeMes = new Date().toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: TZ });

        let texto = `*📊 Resumo de ${nomeMes}*

💰 Entradas: ${formatCurrency(totalEntradas)}
💸 Saídas: ${formatCurrency(totalGastos)}`;
        if (aportes > 0) texto += `\n🎯 Guardado em metas: ${formatCurrency(aportes)}`;
        texto += `\n💎 *Saldo: ${formatCurrency(saldo)}*`;

        if (top.length > 0) {
            texto += "\n\n*Maiores gastos*";
            top.forEach(([c, v]) => {
                texto += `\n${CATEGORIAS_SAIDA[c].icone} ${CATEGORIAS_SAIDA[c].nome}: ${formatCurrency(v)}`;
            });
        }

        await message.reply(texto);
    } catch (error) {
        if (await tratarDesvinculo(error, message)) return;
        logErroApi("summary_failed", error);
        await message.reply("⚠️ Não consegui buscar o resumo agora. Tente novamente em instantes.");
    }
}

async function extrato(message) {
    const headers = apiHeaders(message.from);
    try {
        const [e, s] = await Promise.all([
            api.get("/entradas", { headers }),
            api.get("/saidas", { headers }),
        ]);

        const todos = [
            ...e.data.map((x) => ({ ...x, _tipo: "entrada" })),
            ...s.data.map((x) => ({ ...x, _tipo: "saida" })),
        ]
            .filter((x) => x.data)
            .sort((a, b) => String(b.data).localeCompare(String(a.data)) || b.id - a.id)
            .slice(0, 8);

        if (todos.length === 0) {
            await message.reply("Você ainda não tem lançamentos.");
            return;
        }

        let texto = "*🕐 Últimos lançamentos*\n";
        todos.forEach((x) => {
            const sinal = x._tipo === "entrada" ? "💰 +" : "💸 -";
            const dia = formatarDataBR(x.data).slice(0, 5);
            texto += `\n${sinal}${formatCurrency(x.valor)} · ${x.descricao || "Sem descrição"} · ${dia}`;
        });

        await message.reply(texto);
    } catch (error) {
        if (await tratarDesvinculo(error, message)) return;
        logErroApi("statement_failed", error);
        await message.reply("⚠️ Não consegui buscar o extrato agora. Tente novamente em instantes.");
    }
}

async function desconectar(message) {
    const whatsappId = message.from;
    try {
        await api.delete("/whatsapp/vinculo", { headers: apiHeaders(whatsappId) });
    } catch (error) {
        const jaDesvinculado =
            error.response?.status === 401 && error.response.data?.erro === "nao_vinculado";
        if (!jaDesvinculado) {
            // Não confirmar desconexão que o servidor não fez.
            logErroApi("unlink_failed", error);
            await message.reply("⚠️ Não consegui desconectar agora. Tente novamente em instantes.");
            return;
        }
    }
    vinculados.delete(whatsappId);
    await message.reply('Você foi desconectado. 👋\n\nPara usar o bot novamente, envie "oi".');
}

const SAUDACOES = ["oi", "ola", "bom dia", "boa tarde", "boa noite", "eai", "opa", "ei"];
const AGRADECIMENTOS = ["obrigado", "obrigada", "valeu", "brigado", "brigada"];

// Mensagens de erro do parser em PT, uma por motivo: o bot registra sem
// confirmação, então ambiguidade vira pergunta, nunca chute.
const ERROS_PARSER = {
    valores_ambiguos:
        "🤔 Encontrei mais de um valor aí. Envie um lançamento por vez, por exemplo: *gastei 90 pizzas* (se 3 era a quantidade, escreva *comprei 3 pizzas por R$ 90*).",
    tipo_ambiguo:
        "🤔 Não ficou claro se é entrada ou saída. Use um verbo só: *gastei 50 mercado* ou *recebi 50 freela*.",
    data_invalida:
        "📅 Essa data não existe. Confira o dia/mês e tente de novo, por exemplo: *gastei 45 uber 10/10*.",
    valor_invalido:
        "💸 Valor inválido: use um valor positivo como *50*, *35,50* ou *1.234,56*.",
};

// Dedupe de entregas repetidas do WhatsApp Web: a mesma mensagem não pode
// registrar o lançamento duas vezes. Conjunto limitado (FIFO simples).
const mensagensVistas = new Set();
const MAX_MENSAGENS_VISTAS = 500;
function jaProcessada(message) {
    const id = message.id?._serialized;
    if (!id) return false;
    if (mensagensVistas.has(id)) return true;
    mensagensVistas.add(id);
    if (mensagensVistas.size > MAX_MENSAGENS_VISTAS) {
        mensagensVistas.delete(mensagensVistas.values().next().value);
    }
    return false;
}

client.on("message", async (message) => {
    if (
        message.fromMe ||
        message.isStatus ||
        message.from === "status@broadcast" ||
        message.from.endsWith("@g.us") ||
        message.type !== "chat" ||
        jaProcessada(message)
    ) {
        return;
    }

    const whatsappId = message.from;
    const body = (message.body || "").trim();
    if (!body) return;
    if (body.length > 500) {
        await message.reply("Mensagem muito longa 😅 Envie um lançamento curto, por exemplo: *gastei 50 no mercado*.");
        return;
    }
    // "saldo!", "ajuda." e "oi!" são os mesmos comandos ("?" sozinho é comando).
    const cmd = semAcento(body.toLowerCase()).replace(/[!…]+$/, "").replace(/\.$/, "").trim();

    try {
        if (/^conectar(\s|:|$)/i.test(body)) {
            await conectar(message, body);
            return;
        }

        if (!(await verificarVinculo(whatsappId))) {
            // Código colado direto da tela de Configurações também vincula.
            if (extrairCodigoVinculo(body)) {
                await conectar(message, body);
                return;
            }
            await message.reply(textoBoasVindas());
            return;
        }

        if (["ajuda", "menu", "help", "?", "comandos"].includes(cmd) || SAUDACOES.includes(cmd)) {
            await message.reply(textoAjuda());
            return;
        }
        if (AGRADECIMENTOS.includes(cmd)) {
            await message.reply("De nada! 💚 Precisando, envie *ajuda*.");
            return;
        }
        if (["saldo", "resumo", "mes"].includes(cmd)) {
            await resumoDoMes(message);
            return;
        }
        if (["extrato", "ultimos", "historico"].includes(cmd)) {
            await extrato(message);
            return;
        }
        if (cmd === "desfazer") {
            await desfazer(message);
            return;
        }
        if (["desconectar", "sair"].includes(cmd)) {
            await desconectar(message);
            return;
        }

        // Qualquer outra mensagem: tenta entender como um lançamento
        const transacao = interpretarTransacao(body);
        if (transacao?.erro) {
            await message.reply(ERROS_PARSER[transacao.erro] || textoNaoEntendi());
            return;
        }
        const temDescricao = transacao && transacao.descricao;
        if (transacao && (transacao.tipo || temDescricao)) {
            await registrar(message, transacao);
            return;
        }

        await message.reply(textoNaoEntendi());
    } catch (error) {
        logErroApi("message_failed", error);
        await message.reply("⚠️ Não consegui falar com o servidor agora. Tente novamente em instantes.");
    }
});

client.initialize().catch((error) => {
    logErroApi("initialize_failed", error);
    agendarReconexao("initialize_failed");
});
