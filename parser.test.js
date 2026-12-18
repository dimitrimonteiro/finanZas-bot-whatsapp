const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
    parseValor,
    parseData,
    interpretarTransacao,
    classificarTransacao,
    hojeSP,
    somarDias,
} = require("./parser");

test("parseValor aceita formatos BR e ponto decimal", () => {
    assert.equal(parseValor("50"), 50);
    assert.equal(parseValor("35,50"), 35.5);
    assert.equal(parseValor("35.50"), 35.5);
    assert.equal(parseValor("1.234,56"), 1234.56);
    assert.equal(parseValor("R$50"), 50);
});

test("parseValor rejeita lixo, zero e datas", () => {
    assert.equal(parseValor("mercado"), null);
    assert.equal(parseValor("0"), null);
    assert.equal(parseValor("10/10"), null);
    assert.equal(parseValor("1.2.3"), null);
});

test("parseData entende hoje/ontem/anteontem", () => {
    assert.equal(parseData("hoje"), hojeSP());
    assert.equal(parseData("ontem"), somarDias(hojeSP(), -1));
    assert.equal(parseData("anteontem"), somarDias(hojeSP(), -2));
});

test("parseData entende dd/mm e dd/mm/aaaa e rejeita data impossível", () => {
    assert.equal(parseData("10/10/2025"), "2025-10-10");
    assert.equal(parseData("5/3/26"), "2026-03-05");
    assert.equal(parseData("31/02/2025"), null);
    assert.equal(parseData("mercado"), null);
});

test("'gastei 50 no mercado' vira saída de alimentação", () => {
    const t = interpretarTransacao("gastei 50 no mercado");
    assert.deepEqual(t, { tipo: "saida", valor: 50, dataISO: null, descricao: "Mercado" });
    assert.deepEqual(classificarTransacao(t), {
        tipo: "saida",
        categoria: "alimentacao",
        fixa: false,
    });
});

test("'gastei 45 uber ontem' captura data e transporte", () => {
    const t = interpretarTransacao("gastei 45 uber ontem");
    assert.equal(t.valor, 45);
    assert.equal(t.dataISO, somarDias(hojeSP(), -1));
    assert.equal(classificarTransacao(t).categoria, "transporte");
});

test("'entrada 2000 salário' vira entrada de salário", () => {
    const t = interpretarTransacao("entrada 2000 salário");
    assert.equal(t.tipo, "entrada");
    assert.equal(t.valor, 2000);
    assert.equal(classificarTransacao(t).categoria, "salario");
});

test("'recebi 300 freela 10/10/2025' captura freelance e a data", () => {
    const t = interpretarTransacao("recebi 300 freela 10/10/2025");
    assert.equal(t.tipo, "entrada");
    assert.equal(t.dataISO, "2025-10-10");
    assert.equal(classificarTransacao(t).categoria, "freelance");
});

test("valor com centavos e R$ é interpretado", () => {
    const t = interpretarTransacao("paguei R$ 35,50 na padaria");
    assert.equal(t.tipo, "saida");
    assert.equal(t.valor, 35.5);
    assert.equal(classificarTransacao(t).categoria, "alimentacao");
});

test("despesa fixa é detectada (aluguel, netflix)", () => {
    assert.equal(classificarTransacao(interpretarTransacao("paguei 1500 aluguel")).fixa, true);
    const netflix = classificarTransacao(interpretarTransacao("saida 39,90 netflix"));
    assert.equal(netflix.categoria, "assinaturas");
    assert.equal(netflix.fixa, true);
});

test("sem palavra de tipo, a categoria infere entrada vs. saída", () => {
    assert.equal(classificarTransacao(interpretarTransacao("2000 salário")).tipo, "entrada");
    assert.equal(classificarTransacao(interpretarTransacao("80 farmacia")).tipo, "saida");
    assert.equal(classificarTransacao(interpretarTransacao("80 farmacia")).categoria, "saude");
});

test("descrição desconhecida cai em 'outros'", () => {
    const c = classificarTransacao(interpretarTransacao("gastei 20 presente misterioso"));
    // "presente" é palavra de entrada, mas o tipo explícito (gastei) manda
    assert.equal(c.tipo, "saida");
    assert.equal(c.categoria, "outros");
});

test("mensagem sem valor não é transação", () => {
    assert.equal(interpretarTransacao("oi, tudo bem?"), null);
    assert.equal(interpretarTransacao("gastei no mercado"), null);
});

test("acentos não quebram a inferência de categoria", () => {
    const c = classificarTransacao(interpretarTransacao("gastei 60 no açaí"));
    assert.equal(c.categoria, "alimentacao");
});

const { extrairCodigoVinculo, parseDiaDoMes } = require("./parser");

test("quantidade não vira valor quando há valor marcado", () => {
    const t = interpretarTransacao("comprei 3 pizzas por R$ 90");
    assert.equal(t.valor, 90);
    assert.equal(t.descricao, "3 pizzas");
    assert.equal(classificarTransacao(t).categoria, "alimentacao"); // plural
    assert.equal(interpretarTransacao("comprei 2 ingressos por 120,00").valor, 120);
});

test("dois valores sem marcação são ambíguos, não chute", () => {
    assert.deepEqual(interpretarTransacao("comprei 3 pizzas 90"), { erro: "valores_ambiguos" });
    assert.deepEqual(interpretarTransacao("gastei 50 e 30 no mercado"), { erro: "valores_ambiguos" });
});

test("sufixo mil/k multiplica por mil (solto ou colado)", () => {
    assert.equal(interpretarTransacao("recebi 2 mil de salario").valor, 2000);
    assert.equal(interpretarTransacao("recebi 2 mil de salario").descricao, "Salario");
    assert.equal(interpretarTransacao("recebi 1,5 mil de freela").valor, 1500);
    assert.equal(interpretarTransacao("entrada 2mil salario").valor, 2000);
    assert.equal(parseValor("1,5k"), 1500);
    assert.equal(interpretarTransacao("gastei 50 reais no mercado").valor, 50);
});

test("pontuação colada não quebra valor, tipo nem descrição", () => {
    assert.equal(interpretarTransacao("mercado 50,00.").valor, 50);
    const t = interpretarTransacao("saida: 50 mercado!");
    assert.equal(t.tipo, "saida");
    assert.equal(t.descricao, "Mercado");
});

test("data impossível é erro, não vira hoje em silêncio", () => {
    assert.deepEqual(interpretarTransacao("gastei 45 uber 31/02"), { erro: "data_invalida" });
});

test("'dia N' vira data do mês (ou do anterior, se ainda não chegou)", () => {
    const t = interpretarTransacao("paguei 50,00 de luz dia 10");
    assert.equal(t.dataISO, parseDiaDoMes(10));
    assert.equal(t.descricao, "Luz");
    assert.equal(classificarTransacao(t).categoria, "moradia");
});

test("valor negativo, zero ou malformado é erro específico", () => {
    assert.deepEqual(interpretarTransacao("gastei -50 mercado"), { erro: "valor_invalido" });
    assert.deepEqual(interpretarTransacao("gastei 0 mercado"), { erro: "valor_invalido" });
    assert.deepEqual(interpretarTransacao("gastei 50,999 mercado"), { erro: "valor_invalido" });
});

test("entrada e saída na mesma frase é ambíguo", () => {
    assert.deepEqual(interpretarTransacao("recebi e gastei 50"), { erro: "tipo_ambiguo" });
});

test("frases de categoria vencem palavra isolada", () => {
    assert.equal(classificarTransacao(interpretarTransacao("paguei 200 conta de agua")).categoria, "moradia");
    assert.equal(classificarTransacao(interpretarTransacao("paguei 350 plano de saude")).categoria, "saude");
});

test("código de vínculo: CONECTAR com extras e código solto com dígito", () => {
    assert.equal(extrairCodigoVinculo("CONECTAR ABC234"), "ABC234");
    assert.equal(extrairCodigoVinculo("conectar: abc234 por favor"), "ABC234");
    assert.equal(extrairCodigoVinculo("ABC234"), "ABC234");
    assert.equal(extrairCodigoVinculo("abc234"), "ABC234");
    // Palavra comum de 6 letras não é tentativa de vínculo.
    assert.equal(extrairCodigoVinculo("freela"), null);
    assert.equal(extrairCodigoVinculo("CONECTAR"), null);
    assert.equal(extrairCodigoVinculo("oi"), null);
});
