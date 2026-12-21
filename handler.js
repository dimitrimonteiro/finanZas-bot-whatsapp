// Lógica de comandos do bot, independente do transporte (Cloud API em index.js).
// sendReply(fromDigits, text) e api (axios) são injetados.
const {
    TZ, semAcento, hojeSP, mesAtualSP, formatarDataBR,
    CATEGORIAS_SAIDA, CATEGORIAS_ENTRADA,
    interpretarTransacao, classificarTransacao, extrairCodigoVinculo,
} = require("./parser");

// Cloud API entrega só dígitos (5561996198155); vínculos antigos foram
// gravados pelo whatsapp-web.js como 5561996198155@c.us e o backend busca
// por igualdade exata — normalizar mantém os vínculos existentes válidos.
const normalizarWhatsappId = (from) => `${String(from).replace(/\D/g, "")}@c.us`;

function createHandler({ api, botApiKey, siteUrl, sendReply, log }) {
const SITE_URL = siteUrl;
const apiHeaders = (whatsappId) => ({ "X-Bot-Key": botApiKey, "X-Whatsapp-Id": whatsappId });
const logErroApi = (event, error) => log("error", event, {
    status: error.response?.status ?? null,
    codigo: error.response?.data?.erro ?? error.code ?? null,
});
const VINCULO_TTL_MS = 10 * 60 * 1000;
const vinculados = new Map();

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

async function tratarDesvinculo(error, whatsappId, reply) {
    if (error.response?.status === 401 && error.response.data?.erro === "nao_vinculado") {
        vinculados.delete(whatsappId);
        await reply('Sua conta foi desconectada. Envie "oi" para conectar novamente.');
        return true;
    }
    return false;
}

async function conectar(whatsappId, body, reply) {
    const codigo = extrairCodigoVinculo(body);

    if (!codigo) {
        await reply(
            "❌ Código inválido. No site, vá em *Configurações*, clique em *Gerar código de conexão* e envie aqui:\n\nCONECTAR SEU_CODIGO"
        );
        return;
    }

    try {
        await api.post("/whatsapp/vincular", { codigo }, { headers: apiHeaders(whatsappId) });
        vinculados.set(whatsappId, Date.now());
        await reply(`✅ Pronto, você está conectado!\n\n${textoAjuda()}`);
    } catch (error) {
        const erro = error.response?.data?.erro;
        if (erro === "muitas_tentativas") {
            await reply("⛔ Muitas tentativas incorretas. Aguarde 10 minutos e gere um novo código no site.");
        } else if (erro === "codigo_invalido") {
            await reply("❌ Código inválido ou expirado. Gere um novo código no site (Configurações) e tente de novo.");
        } else {
            logErroApi("link_failed", error);
            await reply("⚠️ Não consegui concluir a conexão agora. Tente novamente em instantes.");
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

async function registrar(whatsappId, t, reply) {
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

        await reply(
            `✅ *${isEntrada ? "Entrada" : "Saída"} registrada!*
${isEntrada ? "💰" : "💸"} ${formatCurrency(t.valor)} · ${descricao}
${detalhe} · ${quando}

Errou? Envie *desfazer*.`
        );

        // Alerta de orçamento (só para saídas do mês atual)
        if (!isEntrada && data.startsWith(mesAtualSP())) {
            const aviso = await avisoOrcamento(whatsappId, categoria);
            if (aviso) await reply(aviso);
        }
    } catch (error) {
        if (await tratarDesvinculo(error, whatsappId, reply)) return;

        logErroApi("register_failed", error);
        if (error.response?.status === 400) {
            await reply("❌ Não consegui registrar: confira o valor e a descrição.");
        } else {
            await reply("⚠️ Não consegui registrar agora. Tente novamente em instantes.");
        }
    }
}

async function desfazer(whatsappId, reply) {
    // O backend apaga o lançamento mais recente do usuário (entrada ou
    // saída) e devolve o que foi removido. O bot não pode apagar por id:
    // a allowlist de rotas do bot bloqueia DELETE /entradas|saidas/{id}.
    try {
        const { data } = await api.post(
            "/lancamentos/desfazer-ultimo",
            {},
            { headers: apiHeaders(whatsappId) }
        );
        const detalhe = data?.descricao
            ? `: ${data.descricao} · ${formatCurrency(data.valor)}`
            : "";
        await reply(`↩️ Lançamento desfeito${detalhe}.`);
    } catch (error) {
        if (await tratarDesvinculo(error, whatsappId, reply)) return;

        if (error.response?.status === 404) {
            await reply("Não encontrei um lançamento recente para desfazer.");
        } else if (error.response?.status === 409) {
            await reply(
                "⚠️ O último lançamento é um aporte de meta e só pode ser removido pela tela de Metas no site."
            );
        } else {
            logErroApi("undo_failed", error);
            await reply("⚠️ Não consegui desfazer agora. Tente novamente em instantes.");
        }
    }
}

async function resumoDoMes(whatsappId, reply) {
    const headers = apiHeaders(whatsappId);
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

        await reply(texto);
    } catch (error) {
        if (await tratarDesvinculo(error, whatsappId, reply)) return;
        logErroApi("summary_failed", error);
        await reply("⚠️ Não consegui buscar o resumo agora. Tente novamente em instantes.");
    }
}

async function extrato(whatsappId, reply) {
    const headers = apiHeaders(whatsappId);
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
            await reply("Você ainda não tem lançamentos.");
            return;
        }

        let texto = "*🕐 Últimos lançamentos*\n";
        todos.forEach((x) => {
            const sinal = x._tipo === "entrada" ? "💰 +" : "💸 -";
            const dia = formatarDataBR(x.data).slice(0, 5);
            texto += `\n${sinal}${formatCurrency(x.valor)} · ${x.descricao || "Sem descrição"} · ${dia}`;
        });

        await reply(texto);
    } catch (error) {
        if (await tratarDesvinculo(error, whatsappId, reply)) return;
        logErroApi("statement_failed", error);
        await reply("⚠️ Não consegui buscar o extrato agora. Tente novamente em instantes.");
    }
}

async function desconectar(whatsappId, reply) {
    try {
        await api.delete("/whatsapp/vinculo", { headers: apiHeaders(whatsappId) });
    } catch (error) {
        const jaDesvinculado =
            error.response?.status === 401 && error.response.data?.erro === "nao_vinculado";
        if (!jaDesvinculado) {
            // Não confirmar desconexão que o servidor não fez.
            logErroApi("unlink_failed", error);
            await reply("⚠️ Não consegui desconectar agora. Tente novamente em instantes.");
            return;
        }
    }
    vinculados.delete(whatsappId);
    await reply('Você foi desconectado. 👋\n\nPara usar o bot novamente, envie "oi".');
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


async function handleMessage({ from, text: texto }) {
    const reply = (t) => sendReply(from, t);
    const whatsappId = normalizarWhatsappId(from);
    const body = (texto || "").trim();
    if (!body) return;
    if (body.length > 500) {
        await reply("Mensagem muito longa 😅 Envie um lançamento curto, por exemplo: *gastei 50 no mercado*.");
        return;
    }
    // "saldo!", "ajuda." e "oi!" são os mesmos comandos ("?" sozinho é comando).
    const cmd = semAcento(body.toLowerCase()).replace(/[!…]+$/, "").replace(/\.$/, "").trim();

    try {
        if (/^conectar(\s|:|$)/i.test(body)) {
            await conectar(whatsappId, body, reply);
            return;
        }

        if (!(await verificarVinculo(whatsappId))) {
            // Código colado direto da tela de Configurações também vincula.
            if (extrairCodigoVinculo(body)) {
                await conectar(whatsappId, body, reply);
                return;
            }
            await reply(textoBoasVindas());
            return;
        }

        if (["ajuda", "menu", "help", "?", "comandos"].includes(cmd) || SAUDACOES.includes(cmd)) {
            await reply(textoAjuda());
            return;
        }
        if (AGRADECIMENTOS.includes(cmd)) {
            await reply("De nada! 💚 Precisando, envie *ajuda*.");
            return;
        }
        if (["saldo", "resumo", "mes"].includes(cmd)) {
            await resumoDoMes(whatsappId, reply);
            return;
        }
        if (["extrato", "ultimos", "historico"].includes(cmd)) {
            await extrato(whatsappId, reply);
            return;
        }
        if (cmd === "desfazer") {
            await desfazer(whatsappId, reply);
            return;
        }
        if (["desconectar", "sair"].includes(cmd)) {
            await desconectar(whatsappId, reply);
            return;
        }

        // Qualquer outra mensagem: tenta entender como um lançamento
        const transacao = interpretarTransacao(body);
        if (transacao?.erro) {
            await reply(ERROS_PARSER[transacao.erro] || textoNaoEntendi());
            return;
        }
        const temDescricao = transacao && transacao.descricao;
        if (transacao && (transacao.tipo || temDescricao)) {
            await registrar(whatsappId, transacao, reply);
            return;
        }

        await reply(textoNaoEntendi());
    } catch (error) {
        logErroApi("message_failed", error);
        await reply("⚠️ Não consegui falar com o servidor agora. Tente novamente em instantes.");
    }
}
return { handleMessage };
}
module.exports = { createHandler, normalizarWhatsappId };
