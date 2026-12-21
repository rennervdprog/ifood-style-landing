/**
 * Páginas públicas de segmento (SEO) — 21/12/2026, revisadas como
 * páginas de vendas no estilo da home nova do PDV (pedido do Renner
 * em 21/12/2026): hero com a dor do segmento, rotina animada em
 * demonstração, blocos enxutos, números verdadeiros, preço único,
 * bloco honesto e FAQ do segmento.
 *
 * Fonte única do conteúdo das 3 páginas. Preço: R$ 120/mês fixos,
 * sem taxa por venda e sem fidelidade.
 * Nada aqui promete o que o PDV ainda não faz — os limites são
 * ditos na própria página, no bloco honesto.
 * Sem depoimento, número de clientes ou prova inventada: a tela
 * animada é demonstração com dados de exemplo, rotulada como tal.
 */
export interface SegmentoSeoFaq {
  pergunta: string;
  resposta: string;
}

export interface SegmentoSeoBlocoLinha {
  rotulo: string;
  detalhe: string;
  valor: string;
  /** Largura da barrinha de estoque (0-100), quando fizer sentido. */
  barra?: number;
}

export interface SegmentoSeo {
  slug: string;
  path: string;
  /** Nome curto para links internos. */
  nome: string;
  title: string;
  description: string;
  /** Selo pequeno acima do título do hero. */
  badge: string;
  h1: string;
  /** Trecho do h1 pintado de laranja, igual à home. */
  h1Destaque: string;
  /** Uma frase com a dor do segmento e a promessa. */
  heroSub: string;
  /** Selos de confiança do hero. */
  selos: string[];
  passosTitulo: string;
  passos: { titulo: string; texto: string }[];
  /** Blocos alternados: 1 frase curta + visual de demonstração. */
  blocos: {
    kicker: string;
    titulo: string;
    texto: string;
    visualTitulo: string;
    visualNota: string;
    linhas: SegmentoSeoBlocoLinha[];
    rodape: string;
  }[];
  /** Rotina animada do hero (demonstração com dados de exemplo). */
  demoTitulo: string;
  demoProdutos: { nome: string; preco: number }[];
  /** Índices tocados, em ordem, na venda automática lenta. */
  demoSequencia: number[];
  demoPagamento: "Dinheiro" | "Pix" | "Cartão";
  /** Valor recebido na demonstração em dinheiro (para o troco). */
  demoRecebido?: number;
  demoRodape: string;
  demoAlt: string;
  incluido: string[];
  naoFaz: string[];
  faqs: SegmentoSeoFaq[];
  ogImage: string;
  whatsappTexto: string;
}

export const PRECO_MENSAL = 120;
export const WHATSAPP_URL = "https://wa.me/5522992796291";

const SELOS_CONFIANCA = [
  "7 dias grátis, sem cartão",
  "Sem instalar — abre no navegador",
  "Sem taxa por venda",
];

export const SEGMENTOS_SEO: SegmentoSeo[] = [
  {
    slug: "sistema-pdv-para-loja-de-roupa",
    path: "/sistema-pdv-para-loja-de-roupa",
    nome: "Loja de roupa e boutique",
    title: "Sistema PDV para loja de roupa | ItaSuper",
    description:
      "PDV para boutique no navegador: grade tamanho e cor, etiqueta, troca, vale-crédito e fechamento de caixa. R$ 120/mês, sem taxa por venda.",
    badge: "PDV pra loja de roupa e boutique",
    h1: "Sistema PDV para loja de roupa: a grade certa, sem caderno",
    h1Destaque: "loja de roupa",
    heroSub:
      "A cliente prova, decide, e o M preto acabou sem você saber? Aqui cada tamanho e cor tem o seu estoque: vendeu, baixou na variante certa — e troca e vale ficam registrados.",
    selos: SELOS_CONFIANCA,
    passosTitulo: "Do cadastro da peça ao fechamento do dia",
    passos: [
      {
        titulo: "Cadastre o modelo uma vez",
        texto: "Monte a grade com tamanhos e cores e diga quantas peças tem de cada combinação.",
      },
      {
        titulo: "Etiquete a peça",
        texto: "A etiqueta sai com os dados da variante, sem etiqueta escrita à mão.",
      },
      {
        titulo: "Venda pelo tamanho e pela cor",
        texto: "A venda baixa exatamente a variante vendida. Acabou, não aparece como disponível.",
      },
      {
        titulo: "Troque, gere vale e feche",
        texto: "Devolução vira troca ou vale com saldo. O fechamento separa dinheiro, Pix e cartão.",
      },
    ],
    blocos: [
      {
        kicker: "Grade tamanho × cor",
        titulo: "Cada variante com o seu estoque",
        texto: "Nada de somar todas as peças como se fossem iguais: o M preto é um estoque, o G preto é outro.",
        visualTitulo: "Grade do modelo — demonstração",
        visualNota: "estoque por variante",
        linhas: [
          { rotulo: "Vestido Floral · M · Preto", detalhe: "variante que mais sai", valor: "4 peças", barra: 66 },
          { rotulo: "Vestido Floral · G · Preto", detalhe: "hora de repor", valor: "2 peças", barra: 33 },
          { rotulo: "Vestido Floral · M · Vermelho", detalhe: "acabou — não vende por engano", valor: "0 peças", barra: 4 },
        ],
        rodape: "Vendeu 1 M preto: só essa variante baixa.",
      },
      {
        kicker: "Troca e vale-crédito",
        titulo: "Troca sem papelzinho perdido",
        texto: "A troca usa o valor pago de verdade, repõe a peça na variante certa e o vale guarda o saldo.",
        visualTitulo: "Troca e vale — demonstração",
        visualNota: "tudo registrado",
        linhas: [
          { rotulo: "Peça devolvida", detalhe: "volta pra variante certa", valor: "R$ 89,90" },
          { rotulo: "Peça nova levada", detalhe: "diferença calculada na hora", valor: "R$ 129,90" },
          { rotulo: "Vale-crédito em aberto", detalhe: "saldo e validade guardados", valor: "R$ 50,00" },
        ],
        rodape: "Vale resgatado inteiro ou em parte, sem anotação na gaveta.",
      },
      {
        kicker: "Fechamento",
        titulo: "Fecha e bate. Sem discussão",
        texto: "Abertura, sangria com PIN e fechamento com a diferença apontada — o dia termina com número.",
        visualTitulo: "Fechamento do caixa — demonstração",
        visualNota: "hoje · fim do dia",
        linhas: [
          { rotulo: "Dinheiro", detalhe: "troco calculado", valor: "R$ 412,00" },
          { rotulo: "Pix", detalhe: "direto na sua conta", valor: "R$ 628,70" },
          { rotulo: "Cartão", detalhe: "na sua maquininha", valor: "R$ 389,80" },
        ],
        rodape: "Esperado na gaveta conferido com o contado.",
      },
    ],
    demoTitulo: "Caixa — boutique",
    demoProdutos: [
      { nome: "Vestido Floral · M · Preto", preco: 89.9 },
      { nome: "Camiseta Básica · P · Branca", preco: 49.9 },
      { nome: "Calça Jeans · 38 · Azul", preco: 129.9 },
      { nome: "Blusa Tricô · G · Bege", preco: 79.9 },
      { nome: "Saia Midi · M · Preta", preco: 69.9 },
      { nome: "Tênis Casual · 37 · Branco", preco: 159.9 },
    ],
    demoSequencia: [0, 1],
    demoPagamento: "Pix",
    demoRodape: "Estoque de cada variante já baixado.",
    demoAlt:
      "Demonstração animada da frente de caixa de uma loja de roupa: vestido e camiseta entram na venda pelo tamanho e pela cor, o total fecha e o estoque de cada variante baixa.",
    incluido: [
      "Frente de caixa no navegador",
      "Grade tamanho × cor com estoque por variante",
      "Etiqueta, troca e vale-crédito",
      "Reembolso parcial por item",
      "Operadores com PIN e permissões",
      "Fechamento de caixa com diferença",
      "Suporte em português, direto com quem desenvolve",
    ],
    naoFaz: [
      "Não emite nota fiscal nem NFC-e nesta fase. O cupom é não fiscal; se a sua loja precisa emitir nota, isso continua por fora do ItaSuper.",
      "Delivery e cardápio digital não fazem parte desta oferta. Esta página é do PDV de balcão da loja física.",
      "Pix e cartão são registrados de forma manual: a cliente paga no seu Pix ou na sua maquininha e o PDV registra a venda, sem conciliação automática.",
      "Hoje é um turno de caixa por vez. Várias pessoas podem se revezar nele, cada uma com seu PIN.",
    ],
    faqs: [
      {
        pergunta: "Precisa instalar algum programa?",
        resposta:
          "Não. O ItaSuper abre no navegador do celular, tablet ou computador da loja. Nada para instalar e nada para atualizar na mão.",
      },
      {
        pergunta: "Funciona para calçado também?",
        resposta:
          "Funciona. A grade serve para numeração e cor do mesmo jeito: cada combinação tem estoque, preço e código próprios.",
      },
      {
        pergunta: "A troca precisa de autorização?",
        resposta:
          "Troca, vale e ajuste de estoque pedem PIN do gerente. Assim a venda do dia a dia anda rápido, mas o que mexe em estoque e dinheiro fica autorizado e registrado.",
      },
      {
        pergunta: "Emite nota fiscal?",
        resposta:
          "Não nesta fase. O ItaSuper emite cupom não fiscal. Se a sua loja precisa de NFC-e, confirme a exigência com o seu contador antes de assinar.",
      },
      {
        pergunta: "Tem fidelidade?",
        resposta:
          "Não. São R$ 120/mês fixos, sem taxa por venda e sem multa para cancelar. Você testa 7 dias grátis, sem cartão, antes de decidir.",
      },
      {
        pergunta: "Como começo e quem dá suporte?",
        resposta:
          "Você cria a conta, cadastra os modelos com a grade e começa a vender no teste grátis. O suporte é em português, direto com quem desenvolve o sistema.",
      },
    ],
    ogImage: "/seo/pdv-loja-de-roupa.png",
    whatsappTexto:
      "Olá! Tenho uma loja de roupa e quero uma demonstração do ItaSuper PDV.",
  },
  {
    slug: "sistema-pdv-para-marmitaria",
    path: "/sistema-pdv-para-marmitaria",
    nome: "Marmitaria e balcão",
    title: "Sistema PDV para marmitaria | ItaSuper",
    description:
      "PDV para marmitaria e restaurante de balcão: venda rápida, troco automático e fechamento por forma de pagamento. R$ 120/mês fixos.",
    badge: "PDV pra marmitaria e balcão",
    h1: "Sistema PDV para marmitaria: o pico do almoço sem travar",
    h1Destaque: "marmitaria",
    heroSub:
      "Em duas horas sai o movimento do dia, com fila no balcão e troco de cabeça. Aqui você toca no item, o troco sai calculado e o fechamento separa dinheiro, Pix e cartão.",
    selos: SELOS_CONFIANCA,
    passosTitulo: "Do cardápio cadastrado ao caixa fechado",
    passos: [
      {
        titulo: "Cadastre marmitas e bebidas",
        texto: "Marmita P, M e G, suco, sobremesa: cada item com preço próprio, pronto pra tocar.",
      },
      {
        titulo: "Venda tocando no item",
        texto: "O cliente pede, você toca nos itens e escolhe a forma de pagamento. Sem travar a fila.",
      },
      {
        titulo: "Troco calculado sozinho",
        texto: "Informou quanto recebeu, o troco aparece. Faltou, ele avisa quanto falta.",
      },
      {
        titulo: "Feche sem retrabalho",
        texto: "O fechamento mostra o esperado em dinheiro e aponta diferença, se houver.",
      },
    ],
    blocos: [
      {
        kicker: "Pico do almoço",
        titulo: "Fila andando, sem travar",
        texto: "Busca e toque no item pra venda sair rápido — e venda registrada não se perde na correria.",
        visualTitulo: "Venda no balcão — demonstração",
        visualNota: "horário de pico",
        linhas: [
          { rotulo: "Marmita M — frango", detalhe: "item mais pedido", valor: "R$ 22,00" },
          { rotulo: "Suco natural 500 ml", detalhe: "acompanha a marmita", valor: "R$ 8,00" },
          { rotulo: "Total da venda", detalhe: "registrado na hora", valor: "R$ 30,00" },
        ],
        rodape: "Cada venda entra com a forma em que foi paga.",
      },
      {
        kicker: "Troco automático",
        titulo: "Troco sem conta de cabeça",
        texto: "Recebeu em dinheiro, o sistema mostra o troco. Se faltar valor, avisa antes de finalizar.",
        visualTitulo: "Recebimento — demonstração",
        visualNota: "dinheiro no balcão",
        linhas: [
          { rotulo: "Total", detalhe: "marmita + suco", valor: "R$ 30,00" },
          { rotulo: "Recebido", detalhe: "nota entregue pelo cliente", valor: "R$ 50,00" },
          { rotulo: "Troco", detalhe: "calculado na tela", valor: "R$ 20,00" },
        ],
        rodape: "Sem erro de troco no meio da fila.",
      },
      {
        kicker: "Fechamento por forma",
        titulo: "Fecha e bate. Sem discussão",
        texto: "Dinheiro, Pix e cartão separados: você sabe quanto tem na gaveta e quanto caiu fora dela.",
        visualTitulo: "Fechamento do caixa — demonstração",
        visualNota: "fim do almoço",
        linhas: [
          { rotulo: "Dinheiro", detalhe: "esperado na gaveta", valor: "R$ 386,00" },
          { rotulo: "Pix", detalhe: "direto na sua conta", valor: "R$ 512,00" },
          { rotulo: "Cartão", detalhe: "na sua maquininha", valor: "R$ 274,00" },
        ],
        rodape: "Diferença apontada em vez de escondida.",
      },
    ],
    demoTitulo: "Caixa — marmitaria",
    demoProdutos: [
      { nome: "Marmita M — frango", preco: 22 },
      { nome: "Marmita G — carne", preco: 28 },
      { nome: "Suco natural 500 ml", preco: 8 },
      { nome: "Refrigerante lata", preco: 6 },
      { nome: "Sobremesa — pudim", preco: 9 },
      { nome: "Marmita P — vegetariana", preco: 18 },
    ],
    demoSequencia: [0, 2],
    demoPagamento: "Dinheiro",
    demoRecebido: 50,
    demoRodape: "Dinheiro, Pix e cartão separados pro fechamento.",
    demoAlt:
      "Demonstração animada da frente de caixa de uma marmitaria: marmita e suco entram na venda, o total fecha em trinta reais e o troco é calculado a partir de cinquenta reais recebidos.",
    incluido: [
      "Frente de caixa no navegador",
      "Venda rápida com troco automático",
      "Dinheiro, Pix e cartão separados no fechamento",
      "Cadastro de marmitas, pratos e bebidas",
      "Operadores com PIN e permissões",
      "Abertura e fechamento de caixa com diferença",
      "Suporte em português, direto com quem desenvolve",
    ],
    naoFaz: [
      "É para operação de balcão e encomenda. Não é comanda de mesa nem sistema de garçom.",
      "Delivery e cardápio digital não fazem parte desta oferta. Quem entrega é a sua operação, do seu jeito.",
      "Não emite nota fiscal nem NFC-e nesta fase. O cupom é não fiscal; se a sua loja precisa emitir nota, isso continua por fora do ItaSuper.",
      "Pix e cartão são registrados de forma manual: o cliente paga no seu Pix ou na sua maquininha e o PDV registra a venda, sem conciliação automática.",
    ],
    faqs: [
      {
        pergunta: "Precisa instalar algum programa?",
        resposta:
          "Não. Abre no navegador do celular, tablet ou computador do balcão. Nada para instalar antes do almoço começar.",
      },
      {
        pergunta: "Serve para encomenda também?",
        resposta:
          "Serve para vender e registrar encomenda no balcão, com a forma de pagamento separada. O que ele não faz é comanda de mesa nem entrega por delivery.",
      },
      {
        pergunta: "O Pix cai automático no sistema?",
        resposta:
          "Não. O cliente paga no seu Pix, você confere o recebimento e registra a venda como Pix. O fechamento separa esse valor do dinheiro da gaveta.",
      },
      {
        pergunta: "Emite nota fiscal?",
        resposta:
          "Não nesta fase. O cupom é não fiscal. Se a sua marmitaria precisa emitir NFC-e, confirme a exigência com o seu contador antes de assinar.",
      },
      {
        pergunta: "Tem fidelidade?",
        resposta:
          "Não. São R$ 120/mês fixos, sem taxa por venda e sem multa para cancelar. Você testa 7 dias grátis, sem cartão, antes de decidir.",
      },
      {
        pergunta: "Como começo e quem dá suporte?",
        resposta:
          "Você cria a conta, cadastra as marmitas e já vende no teste grátis. O suporte é em português, direto com quem desenvolve o sistema.",
      },
    ],
    ogImage: "/seo/pdv-marmitaria.png",
    whatsappTexto:
      "Olá! Tenho uma marmitaria e quero uma demonstração do ItaSuper PDV.",
  },
  {
    slug: "sistema-pdv-para-varejo",
    path: "/sistema-pdv-para-varejo",
    nome: "Varejo e loja pequena",
    title: "Sistema PDV para loja pequena | ItaSuper",
    description:
      "PDV para varejo no navegador: venda, estoque e fechamento de caixa num lugar só, sem instalar programa. R$ 120/mês, sem taxa por venda.",
    badge: "PDV pra varejo e loja pequena",
    h1: "Sistema PDV para loja pequena: sair do caderno de vez",
    h1Destaque: "loja pequena",
    heroSub:
      "Vender no caderno, controlar estoque na cabeça e fechar somando papel funciona — até não bater. Aqui venda, estoque e caixa moram num lugar só, direto no navegador.",
    selos: SELOS_CONFIANCA,
    passosTitulo: "Do produto cadastrado ao dia fechado",
    passos: [
      {
        titulo: "Cadastre os produtos",
        texto: "Nome, preço, código e quantidade. Por unidade ou por peso, do jeito que você vende.",
      },
      {
        titulo: "Venda buscando ou tocando",
        texto: "Busque pelo nome ou código, confira o total e finalize com o troco calculado.",
      },
      {
        titulo: "Estoque baixa sozinho",
        texto: "Cada venda desconta na hora. O que acabou aparece como acabou.",
      },
      {
        titulo: "Feche o dia com número",
        texto: "Dinheiro, Pix e cartão separados, gaveta conferida e diferença apontada.",
      },
    ],
    blocos: [
      {
        kicker: "Sair do caderno",
        titulo: "Venda, estoque e caixa juntos",
        texto: "Sem planilha separada e sem somar papel à noite: o que vendeu já baixou do estoque.",
        visualTitulo: "Caixa da loja — demonstração",
        visualNota: "venda registrada",
        linhas: [
          { rotulo: "Caderno pautado 96 folhas", detalhe: "buscado pelo código", valor: "R$ 18,90" },
          { rotulo: "Caneta azul (unidade)", detalhe: "2 unidades", valor: "R$ 7,00" },
          { rotulo: "Total da venda", detalhe: "troco calculado", valor: "R$ 25,90" },
        ],
        rodape: "Venda registrada e estoque baixado no mesmo gesto.",
      },
      {
        kicker: "Estoque que bate",
        titulo: "Vendeu, baixou",
        texto: "Baixa automática a cada venda e ajuste só com PIN do gerente, registrado pra conferir depois.",
        visualTitulo: "Estoque agora — demonstração",
        visualNota: "a cada venda",
        linhas: [
          { rotulo: "Caderno pautado 96 folhas", detalhe: "41 unidades", valor: "41", barra: 82 },
          { rotulo: "Caneta azul (unidade)", detalhe: "128 unidades", valor: "128", barra: 90 },
          { rotulo: "Café torrado 500 g", detalhe: "6 unidades — hora de pedir", valor: "6", barra: 16 },
        ],
        rodape: "Produto que acabou não é vendido de novo por engano.",
      },
      {
        kicker: "Fechamento",
        titulo: "Fecha e bate. Sem discussão",
        texto: "Abertura, sangria, suprimento e fechamento no mesmo lugar, com a diferença do dia apontada.",
        visualTitulo: "Fechamento do caixa — demonstração",
        visualNota: "hoje · fim do dia",
        linhas: [
          { rotulo: "Dinheiro", detalhe: "troco calculado", valor: "R$ 298,40" },
          { rotulo: "Pix", detalhe: "direto na sua conta", valor: "R$ 441,90" },
          { rotulo: "Cartão", detalhe: "na sua maquininha", valor: "R$ 356,20" },
        ],
        rodape: "Esperado na gaveta conferido com o contado.",
      },
    ],
    demoTitulo: "Caixa — varejo",
    demoProdutos: [
      { nome: "Caderno pautado 96 folhas", preco: 18.9 },
      { nome: "Caneta azul (unidade)", preco: 3.5 },
      { nome: "Ração premium 1 kg", preco: 32.9 },
      { nome: "Shampoo 300 ml", preco: 16.9 },
      { nome: "Pilha AA (4 unidades)", preco: 14.9 },
      { nome: "Café torrado 500 g", preco: 18.9 },
    ],
    demoSequencia: [0, 1, 1],
    demoPagamento: "Pix",
    demoRodape: "Estoque baixado no mesmo gesto da venda.",
    demoAlt:
      "Demonstração animada da frente de caixa de uma loja de varejo: caderno e canetas entram na venda, o total fecha e o estoque baixa sozinho.",
    incluido: [
      "Frente de caixa no navegador",
      "Estoque com baixa automática na venda",
      "Busca por nome, código interno e código de barras",
      "Troco automático e formas de pagamento separadas",
      "Operadores com PIN e permissões",
      "Abertura e fechamento de caixa com diferença",
      "Suporte em português, direto com quem desenvolve",
    ],
    naoFaz: [
      "Não emite nota fiscal nem NFC-e nesta fase. O cupom é não fiscal; se a sua loja precisa emitir nota, isso continua por fora do ItaSuper.",
      "Delivery e cardápio digital não fazem parte desta oferta. Esta página é do PDV da loja física.",
      "Pix e cartão são registrados de forma manual: o cliente paga no seu Pix ou na sua maquininha e o PDV registra a venda, sem conciliação automática.",
      "Hoje é um turno de caixa por vez. Várias pessoas podem se revezar nele, cada uma com seu PIN.",
    ],
    faqs: [
      {
        pergunta: "Precisa instalar algum programa?",
        resposta:
          "Não. O ItaSuper abre no navegador do celular, tablet ou computador da loja. Sem instalar, sem servidor na loja e sem atualização manual.",
      },
      {
        pergunta: "Funciona no celular da loja?",
        resposta:
          "Funciona. A frente de caixa foi feita para tela pequena e também abre no computador, com a mesma conta e os mesmos dados.",
      },
      {
        pergunta: "E o estoque que eu já tenho no caderno?",
        resposta:
          "Você cadastra os produtos com a quantidade atual e, daí em diante, cada venda baixa sozinha. Ajuste de estoque pede PIN do gerente e fica registrado.",
      },
      {
        pergunta: "Emite nota fiscal?",
        resposta:
          "Não nesta fase. O cupom é não fiscal. Se a sua loja precisa de NFC-e, confirme a exigência com o seu contador antes de assinar.",
      },
      {
        pergunta: "Tem fidelidade?",
        resposta:
          "Não. São R$ 120/mês fixos, sem taxa por venda e sem multa para cancelar. Você testa 7 dias grátis, sem cartão, antes de decidir.",
      },
      {
        pergunta: "Como começo e quem dá suporte?",
        resposta:
          "Você cria a conta, cadastra os produtos e começa a vender no teste grátis. O suporte é em português, direto com quem desenvolve o sistema.",
      },
    ],
    ogImage: "/seo/pdv-varejo.png",
    whatsappTexto:
      "Olá! Tenho uma loja de varejo e quero uma demonstração do ItaSuper PDV.",
  },
];

export function segmentoPorSlug(slug: string): SegmentoSeo {
  const segmento = SEGMENTOS_SEO.find((s) => s.slug === slug);
  if (!segmento) throw new Error(`Segmento SEO desconhecido: ${slug}`);
  return segmento;
}
