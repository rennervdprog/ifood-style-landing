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
  /** Guia de conteúdo da página (SEO): seções próprias do segmento/dor. */
  guiaTitulo: string;
  guia: { titulo: string; texto: string }[];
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
      "PDV para boutique no navegador: grade tamanho e cor, etiqueta, troca, vale-crédito e fechamento de caixa. R$ 120/mês, sem taxa por venda, 7 dias grátis.",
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
    guiaTitulo: "Grade, troca e estoque no dia a dia da boutique",
    guia: [
      {
        titulo: "Por que estoque somado engana na loja de roupa",
        texto: "Quem controla a peça só pelo modelo descobre o problema na hora errada: o sistema diz que tem cinco vestidos, a cliente pede o M preto e ele acabou faz dias. Na grade do ItaSuper, cada combinação de tamanho e cor é um estoque próprio, com preço e código próprios. A venda baixa só a variante vendida, a variante zerada não aparece como disponível e a reposição enxerga exatamente o que gira: se o M preto sai toda semana e o G vermelho fica parado, é isso que a grade mostra, sem você precisar contar arara por arara para decidir o próximo pedido ao fornecedor.",
      },
      {
        titulo: "Troca e vale-crédito com o rastro completo",
        texto: "Troca em boutique costuma virar papelzinho na gaveta: ninguém sabe quanto a cliente pagou, qual peça voltou nem quanto sobrou de saldo. Aqui a devolução repõe a peça na variante certa, a peça nova entra pelo preço dela e a diferença é calculada na hora, para cobrar ou gerar vale. O vale-crédito guarda saldo e validade, pode ser resgatado inteiro ou em parte numa compra futura e o resgate acima do limite configurado pede PIN do gerente. Reembolso parcial por item também fica registrado, com a forma em que o dinheiro saiu, para o fechamento do dia continuar batendo.",
      },
      {
        titulo: "Etiqueta e conferência sem retrabalho",
        texto: "A etiqueta sai com os dados da variante, então quem está no caixa não precisa adivinhar tamanho, cor ou preço olhando a peça. Na conferência de estoque, o ajuste de quantidade pede PIN do gerente e fica registrado: se uma peça sumiu, foi avariada ou entrou a mais na entrega do fornecedor, a correção tem autor e motivo, em vez de virar um número mexido sem explicação. Somado ao fechamento de caixa com diferença apontada, isso fecha o ciclo da boutique: a grade diz o que tem, a venda baixa o que saiu e o caixa mostra o que entrou em dinheiro, Pix e cartão.",
      },
      {
        titulo: "Conferência semanal da grade em minutos",
        texto: "Uma vez por semana, vale conferir a grade contra a arara nos modelos que mais giram: o sistema mostra quantas peças de cada variante deveriam existir e a contagem física confirma. Divergência pequena e frequente costuma ser troca lançada errada ou peça no provador esquecida; divergência grande pede investigação antes de virar prejuízo. Como ajuste de estoque pede PIN do gerente e fica registrado, a conferência não vira bagunça de números mexidos por qualquer pessoa. Em poucos minutos, a boutique sabe se a grade está confiável para vender e para comprar a próxima coleção sem chute.",
      },
    ],
    faqs: [
      {
        pergunta: "Posso ler código de barras com a câmera do celular?",
        resposta: "Pode, e também com leitor USB ou Bluetooth. A busca aceita ainda nome e código interno, para o produto que não tem código de barras não travar a venda.",
      },
      {
        pergunta: "E se o código de barras ainda não estiver cadastrado?",
        resposta: "O código desconhecido pode ser vinculado a um produto existente na hora. O mesmo código não fica em dois produtos da mesma loja, para a baixa não cair no item errado.",
      },
      {
        pergunta: "Como funciona a venda por peso?",
        resposta: "O produto guarda o preço por quilo e a venda calcula o valor pela quantidade informada, baixando o estoque de forma coerente. Vale para item fracionado, frios, ração a granel e afins.",
      },
      {
        pergunta: "Tenho o estoque no caderno. Preciso começar do zero?",
        resposta: "Você cadastra os produtos com a quantidade atual e, daí em diante, cada venda baixa sozinha. Ajuste posterior de estoque pede PIN do gerente e fica registrado.",
      },
      {
        pergunta: "Quem pode dar desconto ou tirar dinheiro da gaveta?",
        resposta: "Desconto acima do limite configurado, sangria e suprimento pedem PIN do gerente e ficam registrados com quem autorizou. A venda comum anda sem senha.",
      },
      {
        pergunta: "Funciona no celular da loja ou precisa de computador?",
        resposta: "Funciona no navegador do celular, tablet ou computador, com a mesma conta e os mesmos dados. Nada para instalar e nenhum servidor dentro da loja.",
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
      "PDV para marmitaria e restaurante de balcão: venda rápida, troco automático e fechamento por forma de pagamento. R$ 120/mês fixos, 7 dias grátis sem cartão.",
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
    guiaTitulo: "Pico do almoço, encomenda e fechamento sem retrabalho",
    guia: [
      {
        titulo: "Adicional e combo sem travar a fila",
        texto: "No balcão da marmitaria, o pedido raramente é só a marmita: vai um ovo a mais, uma porção extra, o suco no lugar do refrigerante. Quando o item tem adicional cadastrado ou faz parte de um combo de preço fechado, a escolha entra na própria venda e o total já sai certo, sem soma de cabeça e sem anotação solta que some no meio do pico. O cliente ouve o valor final uma vez, paga uma vez e a venda fica registrada com tudo o que foi vendido, o que também ajuda a enxergar depois quais acompanhamentos realmente giram no almoço.",
      },
      {
        titulo: "Balcão e encomenda no mesmo caixa",
        texto: "Marmitaria vive de dois ritmos: a fila presencial das onze às duas e a encomenda que chega antes, para retirar depois. Registrar as duas no mesmo caixa evita o caderno paralelo que ninguém confere no fim do dia. Cada venda entra com a forma de pagamento em que foi paga, o troco em dinheiro é calculado na tela e, se o valor recebido for menor que o total, o sistema avisa quanto falta antes de finalizar. Quem atende não precisa ser bom de conta sob pressão: precisa tocar nos itens certos e conferir o recebimento no Pix ou na maquininha da loja.",
      },
      {
        titulo: "Fechar por forma de pagamento, não no chute",
        texto: "O erro clássico do fim do almoço é somar tudo como se fosse dinheiro: aí a gaveta nunca bate, porque metade caiu no Pix e no cartão. No fechamento do ItaSuper, dinheiro, Pix e cartão aparecem separados, o esperado em espécie é conferido com o que foi contado e a diferença, se existir, é apontada em vez de escondida. Abertura do caixa, sangria e suprimento também ficam registrados com operador e PIN, então dá para saber quem abriu, quem retirou dinheiro para pagar o fornecedor e quanto deveria ter na gaveta em cada momento do dia.",
      },
      {
        titulo: "Prato do dia e cardápio que gira sem recadastro",
        texto: "Marmitaria muda o cardápio todo dia: hoje é frango com quiabo, amanhã feijoada, sexta peixe. Recadastrar item a cada troca de prato atrasa a abertura e gera preço errado no pico. Com os itens do dia organizados no caixa, quem atende toca no prato certo, com o preço certo, e a venda sai registrada do mesmo jeito nos dias de cardápio diferente. Isso também separa o que vende em cada dia da semana: se a feijoada de quarta lota e o peixe de sexta encalha, o histórico de vendas mostra, e o cardápio seguinte pode ser montado pelo que o cliente realmente compra.",
      },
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
      "PDV para varejo no navegador: venda, estoque e fechamento de caixa num lugar só, sem instalar programa. R$ 120/mês, sem taxa por venda, 7 dias grátis.",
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
    guiaTitulo: "Código de barras, peso e operador: a rotina da loja pequena",
    guia: [
      {
        titulo: "Código de barras e código interno na mesma busca",
        texto: "Loja pequena mistura produto de prateleira com código de barras, item fracionado e mercadoria que só tem código interno. Na frente de caixa, a busca aceita nome, código interno e código de barras lido pela câmera ou por leitor USB e Bluetooth. Se um código ainda não está vinculado a nenhum produto, ele pode ser ligado a um cadastro existente na hora, em vez de travar a venda; e o mesmo código não pode ficar em dois produtos da mesma loja, para a baixa de estoque não cair no item errado. Vendeu, o estoque baixa no mesmo gesto.",
      },
      {
        titulo: "Produto por peso sem conta de cabeça",
        texto: "Quem vende por peso conhece o erro: preço por quilo de um lado, gramas na balança do outro e a multiplicação feita correndo, com cliente esperando. No cadastro por peso, o preço por quilo fica guardado e a venda calcula o valor pela quantidade informada, mantendo o estoque coerente com o que saiu. Isso vale para ração a granel, frios, hortifruti e qualquer item que a loja fraciona. O importante é o registro: cada venda por peso entra no caixa e no estoque com o mesmo número, sem depender da memória de quem atendeu.",
      },
      {
        titulo: "Operador com PIN e limite para desconto",
        texto: "Quando mais de uma pessoa mexe no caixa, o problema não é confiança, é rastro. Cada operador entra com seu PIN, desconto acima do limite configurado pede autorização do gerente e sangria, suprimento e ajuste de estoque ficam registrados com quem fez. Assim a venda do dia a dia anda rápido, sem senha para tudo, mas o que mexe em dinheiro e estoque tem autor. No fechamento, o esperado em dinheiro é conferido com o contado e a diferença aparece apontada, separada do que caiu em Pix e cartão fora da gaveta.",
      },
      {
        titulo: "Relatório simples para repor sem sobrar nem faltar",
        texto: "Loja pequena perde dos dois lados: produto que acaba e não volta para a prateleira, e produto que sobra parado ocupando capital. Com cada venda baixando o estoque e ficando registrada, dá para enxergar o que gira, o que está acabando e o que não sai há semanas, sem depender da memória de quem fica no caixa. A reposição passa a ser guiada por número: pede-se mais do que vende, menos do que encalha e nada do que já tem demais. É o mesmo registro que fecha o caixa no fim do dia, trabalhando também na compra do mês seguinte.",
      },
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


/**
 * Páginas de dor (cauda longa) — 29/12/2026. Mesmo modelo e mesmo
 * visual das páginas de segmento: dor específica, rotina real,
 * limites honestos e FAQ própria. Sem promessa fiscal, de fiado,
 * de offline total ou de delivery.
 */
export const PAGINAS_DOR_SEO: SegmentoSeo[] = [
  {
    slug: "fechamento-de-caixa-cego",
    path: "/fechamento-de-caixa-cego",
    nome: "Fechamento de caixa cego",
    title: "Fechamento de caixa cego: como funciona | ItaSuper",
    description:
      "Fechamento de caixa cego no PDV: conte a gaveta sem ver o esperado, registre a diferença e feche com PIN do gerente. R$ 120/mês, 7 dias grátis.",
    badge: "Fechamento de caixa sem discussão",
    h1: "Fechamento de caixa cego: conte sem ver o esperado",
    h1Destaque: "caixa cego",
    heroSub:
      "Quando quem fecha já sabe quanto deveria ter, a contagem vira conferência do número esperado — e a diferença some no ajuste. No fechamento cego, conta-se a gaveta primeiro; o sistema mostra o esperado depois.",
    selos: SELOS_CONFIANCA,
    passosTitulo: "Do fim do turno ao caixa fechado",
    passos: [
      {
        titulo: "Conte a gaveta sem ver o esperado",
        texto: "Quem fecha informa quanto contou em dinheiro, sem o sistema mostrar antes quanto deveria ter.",
      },
      {
        titulo: "O sistema compara com o esperado",
        texto: "Vendas em dinheiro, abertura, sangria e suprimento formam o esperado. Pix e cartão ficam fora da gaveta.",
      },
      {
        titulo: "Diferença aparece, não some",
        texto: "Faltou ou sobrou, o valor da diferença é apontado e pede justificativa registrada.",
      },
      {
        titulo: "Gerente autoriza com PIN",
        texto: "O fechamento com diferença fica autorizado e gravado: quem contou, quem autorizou e quanto divergiu.",
      },
    ],
    blocos: [
      {
        kicker: "Contagem cega",
        titulo: "Contar primeiro, comparar depois",
        texto: "Sem o esperado na tela, a contagem é do dinheiro que existe — não do número que deveria existir.",
        visualTitulo: "Fechamento cego — demonstração",
        visualNota: "fim do turno",
        linhas: [
          { rotulo: "Dinheiro contado", detalhe: "informado por quem fecha", valor: "R$ 412,00" },
          { rotulo: "Esperado em dinheiro", detalhe: "só aparece depois da contagem", valor: "R$ 412,00" },
          { rotulo: "Diferença", detalhe: "apontada, nunca escondida", valor: "R$ 0,00" },
        ],
        rodape: "Bateu, fechou. Não bateu, fica registrado.",
      },
      {
        kicker: "Formas separadas",
        titulo: "Pix e cartão não entram na gaveta",
        texto: "O esperado em espécie só soma o que foi pago em dinheiro. O resto aparece separado no fechamento.",
        visualTitulo: "Fechamento por forma — demonstração",
        visualNota: "hoje · fim do dia",
        linhas: [
          { rotulo: "Dinheiro", detalhe: "conferido com o contado", valor: "R$ 412,00" },
          { rotulo: "Pix", detalhe: "direto na conta da loja", valor: "R$ 628,70" },
          { rotulo: "Cartão", detalhe: "na maquininha da loja", valor: "R$ 389,80" },
        ],
        rodape: "Cada forma no seu lugar, sem soma misturada.",
      },
      {
        kicker: "Rastro completo",
        titulo: "Sangria e suprimento com autor",
        texto: "Retirada para pagar fornecedor e reforço de troco entram com operador, PIN e motivo.",
        visualTitulo: "Movimentos do caixa — demonstração",
        visualNota: "durante o dia",
        linhas: [
          { rotulo: "Abertura do caixa", detalhe: "fundo de troco inicial", valor: "R$ 150,00" },
          { rotulo: "Sangria autorizada", detalhe: "PIN do gerente registrado", valor: "R$ 300,00" },
          { rotulo: "Suprimento", detalhe: "reforço de troco", valor: "R$ 50,00" },
        ],
        rodape: "O esperado já nasce considerando cada movimento.",
      },
    ],
    demoTitulo: "Caixa — fechamento",
    demoProdutos: [
      { nome: "Produto balcão A", preco: 24.9 },
      { nome: "Produto balcão B", preco: 12.5 },
      { nome: "Produto balcão C", preco: 39.9 },
      { nome: "Produto balcão D", preco: 8.9 },
      { nome: "Produto balcão E", preco: 54.9 },
      { nome: "Produto balcão F", preco: 17.9 },
    ],
    demoSequencia: [0, 1],
    demoPagamento: "Dinheiro",
    demoRecebido: 50,
    demoRodape: "Venda em dinheiro entra no esperado da gaveta.",
    demoAlt:
      "Demonstração animada da frente de caixa: dois produtos entram na venda, o total fecha e o troco é calculado a partir do valor recebido em dinheiro.",
    incluido: [
      "Fechamento cego: contagem sem ver o esperado",
      "Diferença apontada com justificativa registrada",
      "Abertura, sangria e suprimento com PIN",
      "Dinheiro, Pix e cartão separados no fechamento",
      "Operadores com PIN e permissões de gerente",
      "Frente de caixa no navegador",
      "Suporte em português, direto com quem desenvolve",
    ],
    naoFaz: [
      "Não emite nota fiscal nem NFC-e nesta fase. O cupom é não fiscal; se a sua loja precisa emitir nota, isso continua por fora do ItaSuper.",
      "Delivery e cardápio digital não fazem parte desta oferta. Esta página é do PDV de balcão da loja física.",
      "Pix e cartão são registrados de forma manual: o cliente paga no seu Pix ou na sua maquininha e o PDV registra a venda, sem conciliação automática.",
      "Fiado ainda não tem na tela e a venda 100% offline ainda não existe. Hoje é um turno de caixa por vez, com revezamento por PIN.",
    ],
    guiaTitulo: "Por que o fechamento cego evita desvio e erro",
    guia: [
      {
        titulo: "O problema de fechar vendo o esperado",
        texto: "No fechamento comum, quem fecha vê quanto deveria ter na gaveta e conta até chegar perto daquele número. Se faltou dinheiro, a tentação — ou o erro honesto — é recontar, arredondar e ajustar a contagem ao esperado, e a diferença nunca aparece para ninguém investigar. O fechamento cego inverte a ordem: primeiro a pessoa conta o que existe e informa o valor, sem saber o esperado; só então o sistema compara. Assim, a contagem mede a gaveta de verdade, e qualquer divergência vira um fato registrado, não uma suspeita solta no fim do dia.",
      },
      {
        titulo: "Diferença com justificativa, não com discussão",
        texto: "Diferença de caixa nem sempre é desvio: pode ser troco errado no pico, venda registrada na forma de pagamento trocada ou sangria esquecida de lançar. O que o fechamento cego faz é separar o fato da interpretação. O sistema aponta quanto faltou ou sobrou, quem contou informa a justificativa e o gerente autoriza o fechamento com PIN. Com o tempo, o histórico mostra padrão: diferença pequena todo dia no mesmo turno é um problema; diferença rara e explicada é operação normal. Sem registro, os dois casos parecem iguais — e viram discussão.",
      },
      {
        titulo: "O que entra no esperado em dinheiro",
        texto: "O esperado não é um chute: ele nasce da abertura do caixa, soma as vendas pagas em dinheiro, subtrai sangrias e trocos e soma suprimentos. Venda em Pix e cartão não entra nessa conta, porque esse dinheiro nunca passou pela gaveta — ele aparece separado no fechamento, para conferir com a conta e a maquininha da loja. Por isso registrar a forma de pagamento certa em cada venda importa tanto quanto contar bem: se uma venda em Pix for lançada como dinheiro, o esperado infla e a gaveta parece faltar. O fechamento cego expõe esse erro no mesmo dia, quando ainda dá para lembrar o que aconteceu.",
      },
    ],
    faqs: [
      {
        pergunta: "Quem fecha consegue ver o esperado antes de contar?",
        resposta: "Não no fechamento cego: a contagem é informada primeiro e a comparação com o esperado aparece depois. É essa ordem que impede ajustar a contagem ao número esperado.",
      },
      {
        pergunta: "E se faltar ou sobrar dinheiro na gaveta?",
        resposta: "A diferença é apontada com o valor exato e pede justificativa registrada. O fechamento fica gravado com quem contou, a diferença e a autorização do gerente.",
      },
      {
        pergunta: "Pix e cartão entram na conferência da gaveta?",
        resposta: "Não. O esperado em dinheiro só considera abertura, vendas em espécie, sangria, suprimento e troco. Pix e cartão aparecem separados para conferir fora da gaveta.",
      },
      {
        pergunta: "Sangria durante o dia bagunça o fechamento?",
        resposta: "Não, se for lançada: sangria e suprimento entram no cálculo do esperado com operador, PIN do gerente e motivo. O problema é tirar dinheiro sem lançar — aí a diferença aparece.",
      },
      {
        pergunta: "Precisa de gerente presente para fechar todo dia?",
        resposta: "O fechamento com diferença pede autorização com PIN do gerente. Sem diferença, o fluxo é direto. As permissões são configuráveis pela loja conforme a rotina dela.",
      },
      {
        pergunta: "Isso substitui conferir o Pix e a maquininha?",
        resposta: "Não. Pix e cartão são manuais: o cliente paga na sua conta e na sua maquininha, e o PDV registra a forma de pagamento. A conferência desses recebimentos continua sendo sua, com os valores separados no fechamento.",
      },
    ],
    ogImage: "/seo/pdv-varejo.png",
    whatsappTexto:
      "Olá! Quero uma demonstração do fechamento de caixa cego do ItaSuper PDV.",
  },
  {
    slug: "controle-de-grade-tamanho-cor",
    path: "/controle-de-grade-tamanho-cor",
    nome: "Controle de grade tamanho e cor",
    title: "Controle de grade tamanho e cor | ItaSuper PDV",
    description:
      "Grade tamanho e cor com estoque por variante, etiqueta, troca e vale-crédito para boutique e loja de roupa. R$ 120/mês, 7 dias grátis sem cartão.",
    badge: "Grade pra boutique e loja de roupa",
    h1: "Controle de grade tamanho e cor sem caderno",
    h1Destaque: "grade tamanho e cor",
    heroSub:
      "Modelo não é estoque: quem vende roupa precisa saber quantos M pretos restam, não quantos vestidos existem no total. Cada variante com seu estoque, sua etiqueta e sua baixa na venda.",
    selos: SELOS_CONFIANCA,
    passosTitulo: "Do modelo cadastrado à variante vendida",
    passos: [
      {
        titulo: "Cadastre o modelo e monte a grade",
        texto: "Tamanhos e cores viram variantes, cada uma com quantidade, preço e código próprios.",
      },
      {
        titulo: "Etiquete cada variante",
        texto: "A etiqueta identifica tamanho e cor da peça, sem anotação escrita à mão.",
      },
      {
        titulo: "Venda pela variante certa",
        texto: "A baixa cai só no tamanho e na cor vendidos. Zerou, não aparece como disponível.",
      },
      {
        titulo: "Troque e gere vale com rastro",
        texto: "Devolução repõe a variante, diferença é calculada e o vale guarda o saldo.",
      },
    ],
    blocos: [
      {
        kicker: "Estoque por variante",
        titulo: "M preto é um estoque, G preto é outro",
        texto: "Nada de somar a arara inteira como se fosse uma peça só: a grade mostra o que realmente resta.",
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
        kicker: "Troca e vale",
        titulo: "Troca sem papelzinho na gaveta",
        texto: "Valor pago, peça devolvida, peça nova e saldo do vale ficam registrados na mesma operação.",
        visualTitulo: "Troca e vale — demonstração",
        visualNota: "tudo registrado",
        linhas: [
          { rotulo: "Peça devolvida", detalhe: "volta pra variante certa", valor: "R$ 89,90" },
          { rotulo: "Peça nova levada", detalhe: "diferença calculada na hora", valor: "R$ 129,90" },
          { rotulo: "Vale-crédito em aberto", detalhe: "saldo e validade guardados", valor: "R$ 50,00" },
        ],
        rodape: "Vale resgatado inteiro ou em parte, com saldo conferível.",
      },
      {
        kicker: "Reposição",
        titulo: "Comprar pelo que gira, não pelo total",
        texto: "A grade separa o tamanho que voa do que encalha, para o próximo pedido não repetir o erro.",
        visualTitulo: "Giro por variante — demonstração",
        visualNota: "últimas vendas",
        linhas: [
          { rotulo: "Camiseta Básica · M · Branca", detalhe: "repor primeiro", valor: "3 peças", barra: 25 },
          { rotulo: "Camiseta Básica · P · Branca", detalhe: "giro normal", valor: "9 peças", barra: 60 },
          { rotulo: "Camiseta Básica · GG · Branca", detalhe: "encalhada", valor: "14 peças", barra: 92 },
        ],
        rodape: "Pedido ao fornecedor guiado pela variante, não pelo modelo.",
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
      "Demonstração animada da frente de caixa de uma loja de roupa: vestido e camiseta entram na venda pelo tamanho e pela cor, e o estoque de cada variante baixa.",
    incluido: [
      "Grade tamanho e cor com estoque por variante",
      "Etiqueta com os dados da variante",
      "Troca, vale-crédito e reembolso parcial por item",
      "Ajuste de estoque com PIN do gerente",
      "Frente de caixa no navegador",
      "Fechamento de caixa com diferença apontada",
      "Suporte em português, direto com quem desenvolve",
    ],
    naoFaz: [
      "Não emite nota fiscal nem NFC-e nesta fase. O cupom é não fiscal; se a sua loja precisa emitir nota, isso continua por fora do ItaSuper.",
      "Delivery e cardápio digital não fazem parte desta oferta. Esta página é do PDV de balcão da loja física.",
      "Pix e cartão são registrados de forma manual: a cliente paga no seu Pix ou na sua maquininha e o PDV registra a venda, sem conciliação automática.",
      "Fiado ainda não tem na tela e a venda 100% offline ainda não existe. Hoje é um turno de caixa por vez, com revezamento por PIN.",
    ],
    guiaTitulo: "Grade bem feita muda a compra, a venda e a troca",
    guia: [
      {
        titulo: "O custo de controlar só pelo modelo",
        texto: "Quando o estoque é somado por modelo, a loja parece abastecida enquanto o tamanho que vende já acabou. A cliente prova, decide, pede o M preto e ouve que não tem — venda perdida com a arara cheia de tamanhos que ninguém quer. O outro custo aparece na reposição: sem saber qual variante gira, o pedido ao fornecedor repete a grade inteira e o encalhe cresce. Com estoque por variante, a conversa muda: dá para ver que o M preto sai toda semana, que o GG branco está parado há um mês e comprar só o que falta, no tamanho e na cor certos.",
      },
      {
        titulo: "Etiqueta e código por variante evitam erro de caixa",
        texto: "Peça sem identificação clara vira erro de preço: o mesmo modelo pode ter valor diferente por tamanho, cor ou coleção, e quem está no caixa não deveria adivinhar. Com a etiqueta saindo dos dados da variante, a venda identifica exatamente o que está saindo, baixa o estoque certo e registra o preço certo. Isso também protege a troca: quando a cliente volta, o sistema sabe qual variante foi vendida, por quanto e em qual venda, em vez de depender da memória de quem atendeu ou de um papelzinho grampeado na sacola.",
      },
      {
        titulo: "Troca, vale e ajuste com autorização registrada",
        texto: "Boutique troca muito, e troca mal registrada corrói estoque e caixa ao mesmo tempo: a peça devolvida volta para a arara sem voltar para o sistema, o vale vira anotação e o saldo some. Aqui a devolução repõe a variante, a peça nova baixa a dela, a diferença é calculada e o vale guarda saldo e validade para resgate total ou parcial. Ajuste manual de estoque e resgate de vale acima do limite pedem PIN do gerente e ficam registrados. A venda comum segue rápida, sem senha; o que mexe em estoque e dinheiro tem autor e pode ser conferido depois.",
      },
    ],
    faqs: [
      {
        pergunta: "A grade funciona para calçado, lingerie e uniforme?",
        resposta: "Funciona para qualquer combinação que a loja usa: numeração e cor, tamanho e cor, ou a grade do seu segmento. Cada combinação vira variante com estoque, preço e código próprios.",
      },
      {
        pergunta: "Posso ter preço diferente por tamanho ou cor?",
        resposta: "Pode. Como cada variante é um cadastro próprio dentro da grade, preço e código podem variar entre tamanhos e cores do mesmo modelo.",
      },
      {
        pergunta: "Se uma variante acabar, ela some da venda?",
        resposta: "A variante zerada não aparece como disponível, então o caixa não vende por engano o que não tem. As outras variantes do modelo continuam vendendo normalmente.",
      },
      {
        pergunta: "Como a troca sabe quanto a cliente pagou?",
        resposta: "A troca parte da venda registrada: valor pago, variante vendida e forma de pagamento. A diferença para a peça nova é calculada na hora, sem depender de papel ou memória.",
      },
      {
        pergunta: "O vale-crédito tem saldo e validade controlados?",
        resposta: "Tem. O vale guarda saldo e validade, pode ser resgatado em parte e o restante continua valendo. Resgate acima do limite configurado pede PIN do gerente.",
      },
      {
        pergunta: "Quem pode corrigir estoque quando a contagem não bate?",
        resposta: "O ajuste de estoque pede PIN do gerente e fica registrado com autor. Assim a correção existe, mas não vira número mexido sem explicação.",
      },
    ],
    ogImage: "/seo/pdv-loja-de-roupa.png",
    whatsappTexto:
      "Olá! Quero uma demonstração do controle de grade tamanho e cor do ItaSuper PDV.",
  },
  {
    slug: "pdv-sem-nota-fiscal",
    path: "/pdv-sem-nota-fiscal",
    nome: "PDV sem nota fiscal",
    title: "PDV sem nota fiscal: cupom não fiscal | ItaSuper",
    description:
      "PDV com cupom não fiscal para quem não emite NFC-e: entenda o limite, confirme com seu contador e teste 7 dias grátis. R$ 120/mês fixos, sem taxa por venda.",
    badge: "Cupom não fiscal, dito na frente",
    h1: "PDV sem nota fiscal: cupom não fiscal, sem promessa falsa",
    h1Destaque: "sem nota fiscal",
    heroSub:
      "O ItaSuper não emite nota fiscal nem NFC-e. Ele registra a venda, baixa o estoque, fecha o caixa e emite cupom não fiscal. Se a sua loja pode operar assim, é o seu contador quem confirma — antes de assinar.",
    selos: SELOS_CONFIANCA,
    passosTitulo: "Entenda o limite antes de testar",
    passos: [
      {
        titulo: "Confirme com seu contador",
        texto: "MEI, regime e estado mudam a obrigação. Quem diz se a sua loja precisa de NFC-e é o seu contador.",
      },
      {
        titulo: "Venda e registre no caixa",
        texto: "Frente de caixa no navegador, estoque baixando e forma de pagamento registrada em cada venda.",
      },
      {
        titulo: "Entregue o cupom não fiscal",
        texto: "O comprovante da venda sai como cupom não fiscal, sem fingir ser documento fiscal.",
      },
      {
        titulo: "Feche o dia com número",
        texto: "Dinheiro, Pix e cartão separados e diferença do caixa apontada no fechamento.",
      },
    ],
    blocos: [
      {
        kicker: "O que o cupom é",
        titulo: "Comprovante da venda, não documento fiscal",
        texto: "O cupom mostra o que foi vendido e quanto foi pago. Ele não substitui nota fiscal nem NFC-e.",
        visualTitulo: "Cupom não fiscal — demonstração",
        visualNota: "comprovante da venda",
        linhas: [
          { rotulo: "Itens da venda", detalhe: "produto, quantidade e preço", valor: "2 itens" },
          { rotulo: "Total pago", detalhe: "forma de pagamento registrada", valor: "R$ 37,40" },
          { rotulo: "Documento", detalhe: "cupom não fiscal", valor: "não fiscal" },
        ],
        rodape: "Sem letra miúda: o limite é dito antes da assinatura.",
      },
      {
        kicker: "Para quem serve",
        titulo: "Loja que não é obrigada a emitir NFC-e",
        texto: "Parte das lojas, como MEI em venda para pessoa física, pode não ter essa obrigação. Confirme o seu caso.",
        visualTitulo: "Antes de assinar — demonstração",
        visualNota: "confira o seu caso",
        linhas: [
          { rotulo: "Regime da loja", detalhe: "MEI ou outro enquadramento", valor: "confirmar" },
          { rotulo: "Regra do estado", detalhe: "exigência de NFC-e no varejo", valor: "confirmar" },
          { rotulo: "Quem confirma", detalhe: "seu contador, não o sistema", valor: "contador" },
        ],
        rodape: "Se a sua loja precisa emitir, esta oferta não resolve isso.",
      },
      {
        kicker: "O resto do caixa",
        titulo: "Sem nota, mas com controle",
        texto: "Estoque, operador com PIN, sangria e fechamento funcionam igual: o limite é fiscal, não de gestão.",
        visualTitulo: "Fechamento do caixa — demonstração",
        visualNota: "hoje · fim do dia",
        linhas: [
          { rotulo: "Dinheiro", detalhe: "troco calculado", valor: "R$ 298,40" },
          { rotulo: "Pix", detalhe: "direto na sua conta", valor: "R$ 441,90" },
          { rotulo: "Cartão", detalhe: "na sua maquininha", valor: "R$ 356,20" },
        ],
        rodape: "Venda registrada e caixa conferido, com ou sem nota.",
      },
    ],
    demoTitulo: "Caixa — loja",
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
      "Demonstração animada da frente de caixa de uma loja: caderno e canetas entram na venda, o total fecha e o estoque baixa sozinho.",
    incluido: [
      "Frente de caixa no navegador com cupom não fiscal",
      "Estoque com baixa automática na venda",
      "Operadores com PIN e permissões de gerente",
      "Abertura, sangria, suprimento e fechamento de caixa",
      "Dinheiro, Pix e cartão separados no fechamento",
      "Relatórios de venda por forma de pagamento",
      "Suporte em português, direto com quem desenvolve",
    ],
    naoFaz: [
      "Não emite nota fiscal nem NFC-e nesta fase. O cupom é não fiscal e não substitui documento fiscal.",
      "Delivery e cardápio digital não fazem parte desta oferta. Esta página é do PDV de balcão da loja física.",
      "Pix e cartão são registrados de forma manual: o cliente paga no seu Pix ou na sua maquininha e o PDV registra a venda, sem conciliação automática.",
      "Fiado ainda não tem na tela e a venda 100% offline ainda não existe. Hoje é um turno de caixa por vez, com revezamento por PIN.",
    ],
    guiaTitulo: "Cupom não fiscal: para quem é e quando não serve",
    guia: [
      {
        titulo: "Para quem um PDV sem nota fiscal faz sentido",
        texto: "Nem toda loja é obrigada a emitir NFC-e em toda venda. O caso mais comum é o MEI vendendo para pessoa física, que em regra é dispensado de emitir nota nessa situação, mas regime, estado, tipo de cliente e atividade mudam a resposta. Por isso esta página não promete conformidade fiscal para ninguém: ela diz o limite do sistema e manda a decisão para quem conhece a sua loja, o seu contador. Se ele confirmar que a sua operação pode trabalhar com cupom não fiscal, o ItaSuper entrega caixa, estoque e fechamento sem você pagar por um módulo fiscal que não usa.",
      },
      {
        titulo: "O que o cupom não fiscal registra — e o que ele não é",
        texto: "O cupom não fiscal é o comprovante da venda para o cliente e para a loja: itens, quantidades, preços, total e forma de pagamento. Ele ajuda na troca, na conferência e no fechamento do dia, mas não é documento fiscal, não gera crédito de imposto para o comprador e não cumpre obrigação de emissão quando ela existe. Vender sem nota quando a lei exige é problema da loja, não do sistema, e nenhum PDV honesto deveria incentivar isso. Aqui a regra é simples: se a sua loja precisa emitir NFC-e, você precisa de outra ferramenta para essa parte, e é melhor saber disso antes de assinar.",
      },
      {
        titulo: "Controle de caixa não depende da nota",
        texto: "Muita loja pequena adia sair do caderno porque acha que sistema de caixa é sinônimo de nota fiscal. Não é: registrar venda, baixar estoque, controlar operador com PIN, fazer sangria com autorização e fechar o dia separando dinheiro, Pix e cartão são controles de gestão, e funcionam com cupom não fiscal. É esse registro que mostra quanto vendeu, o que acabou no estoque e se a gaveta bateu. Se um dia a loja crescer e passar a precisar de emissão fiscal, o histórico de vendas e estoque já estará organizado, em vez de espalhado em caderno e planilha.",
      },
    ],
    faqs: [
      {
        pergunta: "O ItaSuper emite NFC-e ou nota fiscal?",
        resposta: "Não nesta fase. O ItaSuper emite cupom não fiscal, que é comprovante da venda e não substitui documento fiscal. Esse limite é dito antes da assinatura, sem letra miúda.",
      },
      {
        pergunta: "Sou MEI. Posso usar só o cupom não fiscal?",
        resposta: "Em regra, MEI vendendo para pessoa física é dispensado de emitir nota nessa situação, mas estado, atividade e tipo de cliente podem mudar a obrigação. Confirme com seu contador antes de assinar.",
      },
      {
        pergunta: "E se a minha loja for obrigada a emitir NFC-e?",
        resposta: "Então esta oferta não resolve a sua emissão. Você precisaria de uma ferramenta fiscal para essa parte, e o ItaSuper não promete conformidade fiscal para nenhum regime.",
      },
      {
        pergunta: "O cupom serve para troca do cliente?",
        resposta: "Serve como comprovante da venda: itens, valores e forma de pagamento ficam registrados, e a troca parte desse registro, com diferença calculada e vale-crédito quando for o caso.",
      },
      {
        pergunta: "Sem nota, o fechamento de caixa continua confiável?",
        resposta: "Continua. Cada venda registra a forma de pagamento, o estoque baixa na hora e o fechamento separa dinheiro, Pix e cartão, apontando diferença na gaveta. O limite é fiscal, não de controle.",
      },
      {
        pergunta: "Posso testar antes de decidir?",
        resposta: "Pode: são 7 dias grátis, sem cartão, e depois R$ 120/mês fixos, sem taxa por venda e sem fidelidade. Use o teste para conferir caixa e estoque na sua rotina real.",
      },
    ],
    ogImage: "/seo/pdv-varejo.png",
    whatsappTexto:
      "Olá! Quero entender o PDV com cupom não fiscal do ItaSuper para a minha loja.",
  },
];

export function segmentoPorSlug(slug: string): SegmentoSeo {
  const segmento = [...SEGMENTOS_SEO, ...PAGINAS_DOR_SEO].find((s) => s.slug === slug);
  if (!segmento) throw new Error(`Segmento SEO desconhecido: ${slug}`);
  return segmento;
}
