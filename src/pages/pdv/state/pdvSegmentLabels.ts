// Dicionário de linguagem por segmento (20/12/2026).
//
// A boutique herdava textos de alimentação das Configurações, do
// menu e da impressão (placeholder "Nata Lanches", categorias de
// comida, "Cozinha + cliente", ícone de talheres). Este mapa é a
// fonte única dos rótulos que mudam por segmento: tela nova lê daqui
// em vez de escrever o termo de comida direto no JSX.
//
// Regra: termo de alimentação só aparece nos segmentos de
// alimentação. Na boutique, peça/modelo/referência/tamanho/cor/
// grade/troca/vale-crédito/etiqueta — e nada de combos, cozinha,
// delivery, entregadores ou balcão de atendimento de comida.
// Histórico de produto guardado (nome antigo da loja) não é texto
// da interface e fica como está.

import type { PdvSegment } from "./pdvSegment";

export interface PdvSegmentLabels {
  /** Exemplo no campo nome da loja. */
  storeNamePlaceholder: string;
  /** Rótulo da página de produtos/modelos no menu do PDV. */
  productsLabel: string;
  /** Descrição do endereço nas Configurações. */
  addressHint: string;
  /** Texto do link de avaliação (pedido × venda). */
  reviewHint: string;
  /** Descrição da seção de impressão térmica. */
  printHint: string;
  /** Segunda via do cupom. */
  secondCopyLabel: string;
  /** Texto da impressão automática do PDV. */
  autoPrintHint: string;
  /** Categorias oferecidas nas Configurações, na ordem da tela. */
  categoryValues: string[];
  /** Nota abaixo das categorias (null = sem nota). */
  categoriesNote: string | null;
}

const FOOD_CATEGORIES = [
  "lanches",
  "pizzas",
  "pasteis",
  "adegas",
  "japonesa",
  "saudavel",
  "sobremesas",
  "cafeteria",
  "churrasco",
  "farmacias",
  "docerias",
  "restaurante",
  "esfihas",
  "roupas",
];

const FOOD_LABELS: PdvSegmentLabels = {
  storeNamePlaceholder: "Ex: Nata Lanches",
  productsLabel: "Produtos",
  addressHint:
    "Endereço físico para entregadores navegarem até sua loja. O CEP é usado para calcular a taxa de entrega.",
  reviewHint:
    'Opcional. Com o link preenchido, ao concluir o pedido o cliente recebe no WhatsApp o convite para avaliar sua loja no Google, e o botão "Avaliar no Google" aparece no app após a avaliação. Pegue o link no Perfil da Empresa no Google, em "Solicitar avaliações".',
  printHint:
    "Defina quantas vias do cupom serão impressas a cada pedido (delivery e PDV).",
  secondCopyLabel: "Cozinha + cliente",
  autoPrintHint:
    "O cupom sai automaticamente assim que você fecha a venda no balcão.",
  categoryValues: FOOD_CATEGORIES,
  categoriesNote: null,
};

const BOUTIQUE_LABELS: PdvSegmentLabels = {
  storeNamePlaceholder: "Ex: Boutique da Ana",
  productsLabel: "Modelos",
  addressHint:
    "Endereço físico da loja, para a cliente encontrar você.",
  reviewHint:
    'Opcional. Com o link preenchido, ao concluir a venda a cliente recebe no WhatsApp o convite para avaliar sua loja no Google, e o botão "Avaliar no Google" aparece no app após a avaliação. Pegue o link no Perfil da Empresa no Google, em "Solicitar avaliações".',
  printHint:
    "Defina quantas vias do cupom da venda serão impressas: 1 via para a cliente, ou 2 vias com a etiqueta de troca.",
  secondCopyLabel: "Cliente + etiqueta de troca",
  autoPrintHint:
    "O cupom sai automaticamente assim que você fecha a venda no caixa.",
  // Só moda: categoria de alimentação não é oferecida na boutique.
  // As que a loja já tinha ficam guardadas fora da venda (a troca de
  // segmento já as remove das secundárias) e os produtos guardados
  // não são apagados.
  categoryValues: ["roupas"],
  categoriesNote:
    "Categoria principal Boutique/Roupas. Categorias e produtos de outros segmentos ficam guardados, fora da venda, sem apagar nada.",
};

const VAREJO_LABELS: PdvSegmentLabels = {
  ...FOOD_LABELS,
  // Ajuste 21/12: varejo não herda as categorias de comida
  // (lanches/pizzas/pastéis/restaurante/roupas). Só valores que já
  // existem no enum da vitrine e fazem sentido no varejo; a
  // principal do formulário do PDV é 'mercado' (pdvSegmentForm),
  // que não é valor do enum e não reescreve a vitrine.
  categoryValues: ["farmacias", "adegas", "cafeteria", "docerias", "sobremesas", "saudavel"],
  categoriesNote:
    "No formulário de produtos do PDV, o varejo nasce em Mercado. A categoria principal da vitrine continua a atual — trocar de segmento não reescreve a vitrine.", 
  storeNamePlaceholder: "Ex: Mercado Central",
  addressHint: "Endereço físico da loja, para o cliente encontrar você.",
  reviewHint: BOUTIQUE_LABELS.reviewHint.split("a cliente").join("o cliente"),
  printHint: "Defina quantas vias do cupom serão impressas a cada venda.",
  secondCopyLabel: "Loja + cliente",
  autoPrintHint:
    "O cupom sai automaticamente assim que você fecha a venda no caixa.",
};

export const PDV_SEGMENT_LABELS: Record<PdvSegment, PdvSegmentLabels> = {
  boutique: BOUTIQUE_LABELS,
  lanches: FOOD_LABELS,
  restaurante: FOOD_LABELS,
  pizzaria: FOOD_LABELS,
  pastelaria: FOOD_LABELS,
  varejo: VAREJO_LABELS,
};

export const pdvSegmentLabels = (
  segment: PdvSegment | null | undefined,
): PdvSegmentLabels =>
  (segment && PDV_SEGMENT_LABELS[segment]) || FOOD_LABELS;

/**
 * Termos de alimentação proibidos na interface da boutique.
 * A busca do aceite roda sobre os textos que o dicionário entrega
 * para a boutique e sobre as telas adaptadas — zero ocorrências,
 * exceto nome histórico de produto guardado (dado da loja).
 */
export const BOUTIQUE_FORBIDDEN_TERMS = [
  "combos",
  "monte pizza",
  "monte a pizza",
  "pastel",
  "cozinha",
  "cupom delivery",
  "delivery",
  "entregadores",
  "talheres",
  "nata lanches",
  "balcão",
  "cardápio",
] as const;

export function findForbiddenBoutiqueTerms(text: string): string[] {
  const haystack = text.toLowerCase();
  return BOUTIQUE_FORBIDDEN_TERMS.filter((term) => haystack.includes(term));
}
