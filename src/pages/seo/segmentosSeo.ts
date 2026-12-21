/**
 * Páginas públicas de segmento (SEO) — 21/12/2026.
 *
 * Fonte única do conteúdo das 3 páginas. Preço: R$ 120/mês fixos,
 * sem taxa por venda e sem fidelidade.
 * Nada aqui promete nota fiscal, delivery, comanda de mesa,
 * meio a meio ou ficha técnica — limites ditos na própria página.
 */
export interface SegmentoSeoFaq {
  pergunta: string;
  resposta: string;
}

export interface SegmentoSeo {
  slug: string;
  path: string;
  /** Nome curto para links internos. */
  nome: string;
  title: string;
  description: string;
  h1: string;
  abertura: string[];
  selos: string[];
  passosTitulo: string;
  passos: { titulo: string; texto: string }[];
  recursosTitulo: string;
  recursos: { titulo: string; texto: string }[];
  /** Linhas da tela de demonstração (dados fictícios identificados). */
  demoTitulo: string;
  demoLinhas: { rotulo: string; valor: string }[];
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

export const SEGMENTOS_SEO: SegmentoSeo[] = [
  {
    slug: "sistema-pdv-para-loja-de-roupa",
    path: "/sistema-pdv-para-loja-de-roupa",
    nome: "Loja de roupa e boutique",
    title: "Sistema PDV para loja de roupa | ItaSuper",
    description:
      "PDV para boutique no navegador: grade tamanho e cor, etiqueta, troca, vale-crédito e fechamento de caixa. R$ 120/mês, sem taxa por venda.",
    h1: "Sistema PDV para loja de roupa, direto no navegador",
    abertura: [
      "Quem vende roupa sabe o problema: a peça acabou no tamanho M, mas o caderno continua dizendo que tem. Aí a cliente escolhe, prova, decide — e a venda morre na hora de entregar.",
      "No ItaSuper, cada tamanho e cor tem o seu estoque. Vendeu, baixou na variante certa. Troca e vale-crédito ficam registrados, e o fechamento do caixa mostra o dia sem você conferir venda por venda na mão.",
    ],
    selos: ["Grade tamanho × cor", "Etiqueta com código", "Troca e vale-crédito"],
    passosTitulo: "Como funciona no seu dia a dia",
    passos: [
      {
        titulo: "Cadastre o modelo uma vez",
        texto:
          "Você monta a grade com tamanhos e cores e informa quantas peças tem de cada combinação. O preço e o código de cada variante ficam guardados.",
      },
      {
        titulo: "Imprima a etiqueta da peça",
        texto:
          "A etiqueta sai com os dados da variante para a cliente e para o caixa lerem rápido, sem depender de etiqueta escrita à mão.",
      },
      {
        titulo: "Venda pelo tamanho e pela cor",
        texto:
          "Na frente de caixa, a venda baixa exatamente a variante vendida. Se o M preto acabou, ele não aparece como disponível por engano.",
      },
      {
        titulo: "Troque, gere vale e feche o dia",
        texto:
          "Devolução vira troca ou vale-crédito com saldo registrado. No fim do dia, o fechamento separa dinheiro, Pix e cartão e mostra diferença, se houver.",
      },
    ],
    recursosTitulo: "O que ajuda numa boutique de verdade",
    recursos: [
      {
        titulo: "Estoque por tamanho e cor",
        texto:
          "Controle de estoque por tamanho e cor, variante por variante — nada de somar todas as peças como se fossem iguais.",
      },
      {
        titulo: "Troca sem papelzinho perdido",
        texto:
          "A troca usa o valor pago de verdade, repõe a peça devolvida na variante certa e registra a diferença.",
      },
      {
        titulo: "Vale-crédito com saldo",
        texto:
          "Vale gerado, resgatado inteiro ou em parte, com saldo e validade registrados. Sem anotação solta na gaveta.",
      },
      {
        titulo: "Reembolso parcial por item",
        texto:
          "Devolveu uma peça de uma venda com várias? Reembolsa só ela, na forma combinada, e o estoque volta uma vez só.",
      },
      {
        titulo: "Operador com PIN",
        texto:
          "Cada pessoa vende com o seu PIN. Desconto acima do limite, ajuste de estoque e troca pedem autorização do gerente.",
      },
      {
        titulo: "Fechamento conferido",
        texto:
          "Abertura e fechamento de caixa com diferença apontada, para o dia terminar com número, não com achismo.",
      },
    ],
    demoTitulo: "Grade do modelo — demonstração",
    demoLinhas: [
      { rotulo: "Vestido Floral · M · Preto", valor: "4 peças" },
      { rotulo: "Vestido Floral · G · Preto", valor: "2 peças" },
      { rotulo: "Vestido Floral · M · Vermelho", valor: "0 peças" },
      { rotulo: "Vale-crédito em aberto", valor: "R$ 50,00" },
    ],
    demoRodape: "Vendeu 1 M preto: o estoque dessa variante baixa na hora.",
    demoAlt:
      "Tela de demonstração do ItaSuper mostrando a grade de um vestido por tamanho e cor, com a quantidade de peças de cada variante e um vale-crédito em aberto.",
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
    h1: "Sistema PDV para marmitaria, para o pico do almoço não travar",
    abertura: [
      "Marmitaria vive de pico: em duas horas sai o movimento do dia, com fila no balcão, encomenda chegando e troco para calcular de cabeça. É nessa hora que venda sem registro e dinheiro misturado viram diferença no fim do dia.",
      "O ItaSuper é um PDV para restaurante pequeno de balcão e encomenda: venda rápida tocando no item, troco calculado sozinho e fechamento separando dinheiro, Pix e cartão. Sem caderno e sem retrabalho à noite.",
    ],
    selos: ["Venda rápida no balcão", "Troco automático", "Fechamento por forma de pagamento"],
    passosTitulo: "Como funciona no seu dia a dia",
    passos: [
      {
        titulo: "Cadastre marmitas e acompanhamentos",
        texto:
          "Marmita P, M e G, bebida, sobremesa: cada item com preço próprio, pronto para tocar e vender no pico.",
      },
      {
        titulo: "Venda tocando no item",
        texto:
          "O cliente pede, você toca nos itens, escolhe dinheiro, Pix ou cartão e finaliza. O troco aparece calculado, sem conta de cabeça.",
      },
      {
        titulo: "Separe o dinheiro de cada forma",
        texto:
          "Cada venda fica registrada na forma em que foi paga. Pix e cartão entram no seu recebimento; o PDV registra e separa os valores.",
      },
      {
        titulo: "Feche o caixa sem retrabalho",
        texto:
          "No fim do almoço ou do dia, o fechamento mostra o esperado em dinheiro e aponta diferença, se houver, em vez de você somar papelzinho.",
      },
    ],
    recursosTitulo: "Pensado para balcão e encomenda",
    recursos: [
      {
        titulo: "Frente de caixa rápida",
        texto:
          "Busca e toque no item para a fila andar. No pico, cada segundo conta — e venda registrada não se perde no meio da correria.",
      },
      {
        titulo: "Troco sem erro",
        texto:
          "Informou quanto o cliente entregou, o sistema mostra o troco. Se faltar, ele avisa quanto falta antes de finalizar.",
      },
      {
        titulo: "Formas de pagamento separadas",
        texto:
          "Dinheiro, Pix e cartão separados no fechamento, para você saber quanto tem na gaveta e quanto caiu fora dela.",
      },
      {
        titulo: "Cadastro simples de pratos",
        texto:
          "Marmitas, acompanhamentos e bebidas cadastrados uma vez, com preço e estoque quando você quiser controlar quantidade.",
      },
      {
        titulo: "Operador com PIN",
        texto:
          "Quem atende vende com o próprio PIN. Desconto acima do limite e sangria pedem autorização do gerente e ficam registrados.",
      },
      {
        titulo: "Diferença apontada no fechamento",
        texto:
          "Abriu o caixa com um valor, vendeu, sangrou: o fechamento confere o esperado com o contado e mostra a diferença.",
      },
    ],
    demoTitulo: "Venda no balcão — demonstração",
    demoLinhas: [
      { rotulo: "Marmita M — frango", valor: "R$ 22,00" },
      { rotulo: "Suco natural 500 ml", valor: "R$ 8,00" },
      { rotulo: "Total", valor: "R$ 30,00" },
      { rotulo: "Recebido em dinheiro · troco", valor: "R$ 50,00 · R$ 20,00" },
    ],
    demoRodape: "Dinheiro, Pix e cartão ficam separados para o fechamento.",
    demoAlt:
      "Tela de demonstração do ItaSuper mostrando uma venda de marmitaria com marmita e suco, total de trinta reais e troco calculado a partir de cinquenta reais recebidos.",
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
    h1: "Sistema PDV para loja pequena, sem caderno e sem planilha",
    abertura: [
      "Papelaria, pet shop, variedades, cosméticos: a loja pequena costuma vender no caderno, controlar estoque na cabeça e fechar o caixa somando papel no fim do dia. Funciona — até o estoque não bater e ninguém saber onde foi o dinheiro.",
      "O ItaSuper junta venda, estoque e caixa num lugar só, direto no navegador. Vendeu, o estoque baixa. Fechou o dia, o sistema mostra o esperado e a diferença, se houver.",
    ],
    selos: ["Venda, estoque e caixa juntos", "Sem instalar programa", "Fechamento com diferença"],
    passosTitulo: "Como funciona no seu dia a dia",
    passos: [
      {
        titulo: "Cadastre os produtos",
        texto:
          "Nome, preço, código e quantidade em estoque. Produto por unidade ou por peso, do jeito que a sua loja vende.",
      },
      {
        titulo: "Venda buscando ou tocando",
        texto:
          "Busque pelo nome ou código, confira o total, escolha dinheiro, Pix ou cartão e finalize com o troco calculado.",
      },
      {
        titulo: "Estoque baixa sozinho",
        texto:
          "Cada venda desconta do estoque na hora. O que acabou aparece como acabou, em vez de ser vendido de novo por engano.",
      },
      {
        titulo: "Feche o dia com número",
        texto:
          "O fechamento separa dinheiro, Pix e cartão, confere a gaveta e aponta diferença. Sem somar caderno à noite.",
      },
    ],
    recursosTitulo: "Controle de caixa e estoque da loja",
    recursos: [
      {
        titulo: "Frente de caixa simples",
        texto:
          "Tela feita para vender rápido, sem treinamento longo. Quem atende aprende tocando nos produtos e escolhendo a forma de pagamento.",
      },
      {
        titulo: "Estoque que acompanha a venda",
        texto:
          "Baixa automática a cada venda e ajuste de estoque com autorização do gerente, registrado para conferir depois.",
      },
      {
        titulo: "Código de barras e busca",
        texto:
          "Produto encontrado pelo nome, código interno ou código de barras, para não travar a fila procurando item na prateleira do sistema.",
      },
      {
        titulo: "Troco calculado",
        texto:
          "Recebeu em dinheiro, o troco aparece pronto. Faltou valor, o sistema avisa quanto falta antes de fechar a venda.",
      },
      {
        titulo: "Operador com PIN",
        texto:
          "Cada pessoa vende com o seu PIN. Desconto acima do limite, sangria e ajuste pedem gerente e ficam registrados.",
      },
      {
        titulo: "Fechamento sem retrabalho",
        texto:
          "Abertura, sangria, suprimento e fechamento no mesmo lugar, com a diferença do dia apontada em vez de escondida.",
      },
    ],
    demoTitulo: "Caixa da loja — demonstração",
    demoLinhas: [
      { rotulo: "Caderno pautado 96 folhas", valor: "R$ 18,90" },
      { rotulo: "Caneta azul (unidade)", valor: "R$ 3,50" },
      { rotulo: "Total", valor: "R$ 22,40" },
      { rotulo: "Estoque do caderno após a venda", valor: "41 unidades" },
    ],
    demoRodape: "Venda registrada e estoque baixado no mesmo gesto.",
    demoAlt:
      "Tela de demonstração do ItaSuper mostrando uma venda de varejo com caderno e caneta, total de vinte e dois reais e quarenta centavos e o estoque atualizado após a venda.",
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
