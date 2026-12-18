// Parser de linguagem natural do FinanZas (PT-BR).
//
// Funções puras, sem I/O: recebem o texto da mensagem e devolvem a transação
// interpretada. Ficam separadas do index.js (que cuida do WhatsApp e da API)
// para poderem ser testadas com `node --test` (ver parser.test.js).

const TZ = "America/Sao_Paulo";

const semAcento = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const hojeSP = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ }); // AAAA-MM-DD
const mesAtualSP = () => hojeSP().slice(0, 7);
const formatarDataBR = (iso) => iso.split("-").reverse().join("/");

const somarDias = (iso, dias) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + dias)).toISOString().slice(0, 10);
};

const CATEGORIAS_SAIDA = {
    alimentacao: {
        icone: "🍽️",
        nome: "Alimentação",
        palavras: ["mercado", "supermercado", "padaria", "restaurante", "lanche", "almoco", "jantar", "cafe", "pizza", "ifood", "comida", "coca", "refrigerante", "bebida", "acai", "hamburguer", "feira", "acougue", "sorvete", "delivery", "marmita", "agua", "suco", "cerveja", "hortifruti"],
    },
    transporte: {
        icone: "🚗",
        nome: "Transporte",
        palavras: ["uber", "taxi", "onibus", "metro", "gasolina", "combustivel", "estacionamento", "pedagio", "passagem", "oficina", "ipva", "corrida", "etanol", "trem", "carro", "moto"],
    },
    moradia: {
        icone: "🏠",
        nome: "Moradia",
        palavras: ["aluguel", "condominio", "luz", "energia", "gas", "iptu", "internet", "reforma", "moveis", "limpeza"],
    },
    lazer: {
        icone: "🎮",
        nome: "Lazer",
        palavras: ["cinema", "bar", "festa", "show", "jogo", "viagem", "passeio", "balada", "ingresso", "parque", "hotel", "game"],
    },
    saude: {
        icone: "💊",
        nome: "Saúde",
        palavras: ["farmacia", "remedio", "medico", "consulta", "dentista", "exame", "hospital", "psicologo", "academia", "plano", "vacina", "terapia"],
    },
    educacao: {
        icone: "📚",
        nome: "Educação",
        palavras: ["curso", "faculdade", "escola", "livro", "mensalidade", "matricula", "udemy", "apostila", "material", "alura", "aula"],
    },
    assinaturas: {
        icone: "📺",
        nome: "Assinaturas",
        palavras: ["netflix", "spotify", "disney", "prime", "hbo", "youtube", "icloud", "assinatura", "deezer", "globoplay", "max", "chatgpt"],
    },
    outros: { icone: "💸", nome: "Outros", palavras: [] },
};

const CATEGORIAS_ENTRADA = {
    salario: {
        icone: "💼",
        nome: "Salário",
        palavras: ["salario", "ordenado", "holerite", "ferias", "13o", "decimo", "contracheque"],
    },
    freelance: {
        icone: "💻",
        nome: "Freelance",
        palavras: ["freela", "freelance", "freelancer", "bico", "servico", "projeto"],
    },
    investimento: {
        icone: "📈",
        nome: "Investimento",
        palavras: ["rendimento", "dividendo", "dividendos", "juros", "cdb", "tesouro", "fii", "acoes", "lucro"],
    },
    presente: {
        icone: "🎁",
        nome: "Presente",
        palavras: ["presente", "mesada", "doacao", "premio", "aniversario"],
    },
    reembolso: {
        icone: "↩️",
        nome: "Reembolso",
        palavras: ["reembolso", "estorno", "devolucao", "cashback"],
    },
    outros: { icone: "💰", nome: "Outros", palavras: [] },
};

const PALAVRAS_FIXAS = [
    "aluguel", "condominio", "luz", "energia", "agua", "internet", "iptu", "netflix", "spotify",
    "disney", "prime", "hbo", "youtube", "icloud", "globoplay", "deezer", "assinatura",
    "mensalidade", "seguro", "financiamento", "parcela", "fixa", "fixo",
];

const palavrasDe = (descNorm) => descNorm.split(/[^a-z0-9]+/).filter(Boolean);

// Frases que vencem a palavra isolada: "conta de agua" é moradia, não
// alimentação (onde "agua" sozinha cai), igual ao parser do backend.
const FRASES_SAIDA = [
    ["conta de agua", "moradia"],
    ["conta de luz", "moradia"],
    ["plano de saude", "saude"],
];

function inferirCategoria(mapa, descNorm) {
    if (mapa === CATEGORIAS_SAIDA) {
        const palavras = palavrasDe(descNorm).join(" ");
        for (const [frase, categoria] of FRASES_SAIDA) {
            if (` ${palavras} `.includes(` ${frase} `)) return categoria;
        }
    }
    const palavras = palavrasDe(descNorm);
    for (const [chave, cfg] of Object.entries(mapa)) {
        // Plural simples: "pizzas"/"ingressos" casam com "pizza"/"ingresso".
        const casa = (p) =>
            cfg.palavras.includes(p) || (p.endsWith("s") && cfg.palavras.includes(p.slice(0, -1)));
        if (palavras.some(casa)) return chave;
    }
    return null;
}

const PALAVRAS_SAIDA = new Set(["saida", "saidas", "gasto", "gastei", "despesa", "paguei", "comprei", "compra", "debito", "saiu", "debitou"]);
const PALAVRAS_ENTRADA = new Set(["entrada", "entradas", "recebi", "ganhei", "receita", "recebimento", "credito", "entrou", "depositou", "creditou"]);
const RUIDO = new Set(["r$", "reais", "real"]);
const SUFIXOS_VALOR = new Set(["mil", "k", "reais", "real"]);

// Pontuação colada não pode quebrar o entendimento: "mercado 50,00.",
// "saida: 50 mercado", "gastei 50 no mercado!".
const limparToken = (tok) => tok.replace(/^[.,;:!?()"']+|[.,;:!?()"']+$/g, "");

function parseValor(tok) {
    const t = limparToken(tok).replace(/^r\$/i, "");
    // Sufixo colado: "2mil", "1,5k", "50reais" (o sufixo solto, "2 mil",
    // é tratado em interpretarTransacao).
    const m = t.match(/^(\d[\d.,]*?)(mil|k|reais|real)?$/i);
    if (!m) return null;
    const base = parseNumeroBR(m[1]);
    if (base === null) return null;
    const multiplicador = m[2] && /^(mil|k)$/i.test(m[2]) ? 1000 : 1;
    const v = base * multiplicador;
    return v > 0 && v < 1e9 ? Math.round(v * 100) / 100 : null;
}

function parseNumeroBR(t) {
    if (!/^\d[\d.,]*$/.test(t)) return null;

    let limpo;
    if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(t)) {
        limpo = t.replace(/\./g, "").replace(",", ".");
    } else if (/^\d+(,\d{1,2})?$/.test(t)) {
        limpo = t.replace(",", ".");
    } else if (/^\d+\.\d{1,2}$/.test(t)) {
        limpo = t; // 35.50
    } else {
        return null;
    }

    const v = Number(limpo);
    return v > 0 && v < 1e9 ? Math.round(v * 100) / 100 : null;
}

// Um candidato a valor na frase. "Marcado" (R$, separador decimal/de milhar
// ou sufixo mil/k/reais) vence inteiro solto, que costuma ser quantidade:
// "comprei 3 pizzas por R$ 90" é R$ 90, não R$ 3. Mesma regra do backend.
function candidatoValor(tokLimpo) {
    const m = tokLimpo.match(/^(r\$)?(\d[\d.,]*?)(mil|k|reais|real)?$/i);
    if (!m) return null;
    const valor = parseValor(tokLimpo);
    if (valor === null) return null;
    return {
        valor,
        marcado: Boolean(m[1] || m[3] || /[.,]/.test(m[2])),
    };
}

function parseData(norm) {
    const hoje = hojeSP();
    if (norm === "hoje") return hoje;
    if (norm === "ontem") return somarDias(hoje, -1);
    if (norm === "anteontem") return somarDias(hoje, -2);

    const m = norm.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
    if (!m) return null;

    const dia = Number(m[1]);
    const mes = Number(m[2]);
    let ano = m[3] ? Number(m[3]) : Number(hoje.slice(0, 4));
    if (m[3] && m[3].length === 2) ano += 2000;

    const teste = new Date(Date.UTC(ano, mes - 1, dia));
    if (teste.getUTCFullYear() !== ano || teste.getUTCMonth() !== mes - 1 || teste.getUTCDate() !== dia) {
        return null;
    }

    let iso = teste.toISOString().slice(0, 10);
    if (!m[3] && iso > hoje) iso = `${ano - 1}-${iso.slice(5)}`;
    return iso;
}

// "dia 5" / "no dia 10": dia do mês corrente; se ainda não chegou (ou não
// existe neste mês), é o mês passado — mesma lógica do dd/mm sem ano.
function parseDiaDoMes(dia) {
    if (!Number.isInteger(dia) || dia < 1 || dia > 31) return null;
    const hoje = hojeSP();
    const [ano, mes] = hoje.split("-").map(Number);
    for (const deslocamento of [0, -1]) {
        const teste = new Date(Date.UTC(ano, mes - 1 + deslocamento, dia));
        if (teste.getUTCDate() !== dia) continue;
        const iso = teste.toISOString().slice(0, 10);
        if (iso <= hoje) return iso;
    }
    return null;
}

const PREPOSICOES = new Set([
    "no", "na", "nos", "nas", "em", "de", "do", "da", "dos", "das",
    "com", "para", "pra", "pro", "por", "um", "uma", "ao", "a", "o",
]);

// Devolve { tipo, valor, dataISO, descricao }, ou { erro } quando a frase
// tem valor mas é ambígua/inválida (o bot registra sem confirmação, então
// chutar aqui grava dinheiro errado), ou null quando não há valor nenhum.
function interpretarTransacao(texto) {
    const tokens = texto.trim().replace(/\s+/g, " ").split(" ").map(limparToken).filter(Boolean);
    const tipos = new Set();
    const candidatos = [];
    const consumidos = new Set();
    let dataISO = null;
    let proximoValorMarcado = false; // "R$ 90": o R$ solto marca o valor seguinte

    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        const norm = semAcento(tok.toLowerCase());

        if (RUIDO.has(norm)) {
            consumidos.add(i);
            if (norm === "r$") proximoValorMarcado = true;
            continue;
        }
        if (PALAVRAS_SAIDA.has(norm)) { tipos.add("saida"); consumidos.add(i); continue; }
        if (PALAVRAS_ENTRADA.has(norm)) { tipos.add("entrada"); consumidos.add(i); continue; }

        if (!dataISO && ["hoje", "ontem", "anteontem"].includes(norm)) {
            dataISO = parseData(norm);
            consumidos.add(i);
            continue;
        }
        if (/^\d{1,2}\/\d{1,2}(\/\d{2,4})?$/.test(norm)) {
            // Data com cara de data mas impossível ("31/02") não pode virar
            // "hoje" em silêncio.
            const d = parseData(norm);
            if (!d) return { erro: "data_invalida" };
            if (!dataISO) { dataISO = d; consumidos.add(i); continue; }
        }
        if (!dataISO && norm === "dia" && /^\d{1,2}$/.test(tokens[i + 1] || "")) {
            const d = parseDiaDoMes(Number(tokens[i + 1]));
            if (!d) return { erro: "data_invalida" };
            dataISO = d;
            consumidos.add(i);
            consumidos.add(i + 1);
            i++;
            continue;
        }

        if (/^-\d/.test(tok) || /^\d+,\d{3,}$/.test(tok) || /^\d+\.\d{4,}$/.test(tok)) {
            return { erro: "valor_invalido" };
        }
        const candidato = candidatoValor(tok);
        if (candidato) {
            if (proximoValorMarcado) candidato.marcado = true;
            proximoValorMarcado = false;
            candidato.indice = i;
            // Sufixo solto: "2 mil", "1,5 mil", "50 reais".
            const proximo = semAcento((tokens[i + 1] || "").toLowerCase());
            if (SUFIXOS_VALOR.has(proximo)) {
                if (proximo === "mil" || proximo === "k") candidato.valor *= 1000;
                candidato.valor = Math.round(candidato.valor * 100) / 100;
                candidato.marcado = true;
                consumidos.add(i + 1);
                i++;
            }
            if (candidato.valor <= 0 || candidato.valor >= 1e9) return { erro: "valor_invalido" };
            candidatos.push(candidato);
            continue;
        }
        if (/^0([.,]0{1,2})?$/.test(tok)) return { erro: "valor_invalido" };
    }

    if (candidatos.length === 0) return null;
    if (tipos.size > 1) return { erro: "tipo_ambiguo" };

    const marcados = candidatos.filter((c) => c.marcado);
    const escolhiveis = marcados.length > 0 ? marcados : candidatos;
    if (escolhiveis.length > 1) return { erro: "valores_ambiguos" };
    const escolhido = escolhiveis[0];
    consumidos.add(escolhido.indice);

    const descTokens = tokens.filter((_, i) => !consumidos.has(i));
    while (descTokens.length && PREPOSICOES.has(semAcento(descTokens[0].toLowerCase()))) descTokens.shift();
    while (descTokens.length && PREPOSICOES.has(semAcento(descTokens[descTokens.length - 1].toLowerCase()))) descTokens.pop();

    let descricao = descTokens.join(" ").trim();
    if (descricao) descricao = descricao.charAt(0).toUpperCase() + descricao.slice(1);

    return {
        tipo: tipos.size === 1 ? [...tipos][0] : null,
        valor: escolhido.valor,
        dataISO,
        descricao,
    };
}

// Decide tipo/categoria (e fixa/variável, para saídas) a partir da descrição,
// quando a mensagem não diz explicitamente "entrada"/"saída".
function classificarTransacao(t) {
    const descNorm = semAcento((t.descricao || "").toLowerCase());
    const tipo = t.tipo || (inferirCategoria(CATEGORIAS_ENTRADA, descNorm) ? "entrada" : "saida");
    if (tipo === "entrada") {
        return { tipo, categoria: inferirCategoria(CATEGORIAS_ENTRADA, descNorm) || "outros", fixa: false };
    }
    return {
        tipo,
        categoria: inferirCategoria(CATEGORIAS_SAIDA, descNorm) || "outros",
        fixa: palavrasDe(descNorm).some((p) => PALAVRAS_FIXAS.includes(p)),
    };
}

// Código de vínculo: 6 caracteres do alfabeto do backend (sem I, O, 0, 1).
// Aceita "CONECTAR ABC123" (com pontuação/palavras extras) e o código solto
// colado da tela de Configurações — mas o solto só com letra+ dígito, para
// uma palavra comum de 6 letras ("freela") não virar tentativa de vínculo
// e contar contra o rate limit do backend.
const ALFABETO_CODIGO = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

function extrairCodigoVinculo(texto) {
    const limpo = (texto || "").trim();
    if (/^conectar(\s|:|$)/i.test(limpo)) {
        const resto = limpo.replace(/^conectar/i, "");
        for (const tok of resto.split(/\s+/)) {
            const candidato = tok.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
            if (ALFABETO_CODIGO.test(candidato)) return candidato;
        }
        return null;
    }
    const candidato = limpo.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
    if (
        candidato.length === limpo.length &&
        ALFABETO_CODIGO.test(candidato) &&
        /[A-Z]/.test(candidato) &&
        /\d/.test(candidato)
    ) {
        return candidato;
    }
    return null;
}

module.exports = {
    TZ,
    semAcento,
    hojeSP,
    mesAtualSP,
    formatarDataBR,
    somarDias,
    CATEGORIAS_SAIDA,
    CATEGORIAS_ENTRADA,
    PALAVRAS_FIXAS,
    palavrasDe,
    inferirCategoria,
    parseValor,
    parseData,
    parseDiaDoMes,
    interpretarTransacao,
    classificarTransacao,
    extrairCodigoVinculo,
};
