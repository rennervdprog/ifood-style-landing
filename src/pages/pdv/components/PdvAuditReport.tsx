import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import {
  FileText, ShieldCheck, XCircle, ArrowUpFromLine, ArrowDownToLine,
  Loader2, Inbox, Percent, Package, UserPlus, Lock, LockOpen, Tag,
  Barcode, KeyRound, Trash2, Eraser, Gauge, Wallet, ShoppingBag, Shirt,
  type LucideIcon,
} from "lucide-react";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import { pdvErrorMessage } from "@/lib/pdvError";
import {
  AUDIT_AUTHORIZER_KINDS,
  auditEventLabel,
  formatAuditAmount,
  humanizeAuditDetail,
  logPdvAuditEvent,
  mergeAuditItems,
  translateAuditCode,
  type AuditAmountUnit,
  type AuditItem,
} from "@/pages/pdv/auditLog";
import {
  classifyClosingDiff,
  closingDispositionLabel,
  closingPendencyCents,
  isOpenClosingPendency,
} from "@/pages/pdv/fechamentoCego";
import {
  formatDiscountLimitPct,
  parseDiscountLimitPct,
} from "@/pages/pdv/state/pdvDiscountLimit";
import { useManagerSession } from "@/pages/pdv/managerSession";
import { formatStockDelta } from "@/pages/pdv/state/stockSegment";
import { PdvManagerSessionBanner } from "@/pages/pdv/components/PdvManagerSessionBanner";

interface Props {
  storeId: string;
  /** Operador ativo no terminal — autoria do evento de liberação (item 5). */
  operator?: { id: string; name: string; role?: string } | null;
}

type AuditFilter = "todos" | "caixa" | "venda" | "cadastro" | "pin";

const FILTER_KINDS: Record<Exclude<AuditFilter, "todos">, string[]> = {
  caixa: ["sangria", "suprimento", "abrir_caixa", "fechar_caixa",
    "pendencia_caixa_resolvida", "ajuste_fechamento", "recontagem_caixa",
    "gaveta_alerta_teto", "gaveta_bloqueio_dinheiro", "gaveta_liberacao_gerente",
    "teto_gaveta_alterado"],
  venda: ["desconto_venda", "desconto_acima_limite", "limite_desconto_alterado", "remover_item", "limpar_venda", "cancelar_venda",
    "troca_boutique", "devolucao_boutique", "vale_credito_gerado",
    "vale_credito_resgatado", "vale_credito_estornado",
    "vale_credito_cancelado", "vale_credito_expirado",
    "reembolso_boutique", "reembolso_itens", "reembolso_cancelado",
    "desconto_comanda", "pagamento_parcial_comanda", "estorno_pagamento_parcial",
    "item_comanda_cancelado", "item_comanda_remocao_recusada",
    "taxa_servico_alterada", "venda_comanda_fechada"],
  cadastro: [
    "alterar_preco", "ajustar_estoque", "produto_criado", "produto_editado",
    "produto_excluido", "operador_criado", "operador_editado", "barcode_link", "barcode_change",
    "operador_desativado", "operador_ativado", "backoffice_liberado", "segmento_alterado",
    "gerente_pin_config_alterada", "onboarding_concluido",
  ],
  pin: ["pin_recusado"],
};

/** Limite de linhas por seção do relatório de auditoria — Fase 4 item 4.8. */
const AUDIT_LIMIT = 100;

const brl = (v: number) =>
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const fmtDate = (iso: string) => {
  try {
    return new Date(iso).toLocaleString("pt-BR", {
      day: "2-digit", month: "2-digit", year: "2-digit",
      hour: "2-digit", minute: "2-digit",
    });
  } catch { return iso; }
};

// Item 4: ícone certo por tipo — sangria é dinheiro SAINDO da gaveta
// (seta para baixo), suprimento é entrando; antes tudo era a seta de
// subida, inclusive a sangria.
const AUDIT_ICONS: Record<string, LucideIcon> = {
  sangria: ArrowDownToLine,
  suprimento: ArrowUpFromLine,
  desconto_venda: Percent,
  desconto_acima_limite: Percent,
  limite_desconto_alterado: Percent,
  remover_item: Trash2,
  limpar_venda: Eraser,
  cancelar_venda: XCircle,
  cancelamento: XCircle,
  abrir_caixa: LockOpen,
  fechar_caixa: Lock,
  pendencia_caixa_resolvida: ShieldCheck,
  ajuste_fechamento: Wallet,
  recontagem_caixa: Gauge,
  alterar_preco: Tag,
  ajustar_estoque: Package,
  produto_criado: ShoppingBag,
  produto_editado: ShoppingBag,
  produto_excluido: ShoppingBag,
  operador_criado: UserPlus,
  operador_editado: UserPlus,
  operador_desativado: UserPlus,
  operador_ativado: UserPlus,
  pin_recusado: KeyRound,
  backoffice_liberado: ShieldCheck,
  barcode_link: Barcode,
  barcode_change: Barcode,
  teto_gaveta_alterado: Gauge,
  gaveta_alerta_teto: Gauge,
  gaveta_bloqueio_dinheiro: Gauge,
  gaveta_liberacao_gerente: Gauge,
  segmento_alterado: Shirt,
  troca_boutique: Shirt,
  devolucao_boutique: Shirt,
  vale_credito_gerado: Wallet,
  vale_credito_resgatado: Wallet,
  vale_credito_estornado: Wallet,
  vale_credito_cancelado: XCircle,
  vale_credito_expirado: Wallet,
  onboarding_concluido: ShoppingBag,
};

const auditIcon = (kind: string): LucideIcon =>
  AUDIT_ICONS[kind] || Wallet;

/** Referência curta e legível ("venda …a1b2c3"), nunca o UUID inteiro. */
const shortReference = (item: AuditItem): string | null => {
  if (!item.referenceId) return null;
  const clean = item.referenceId.replace(/^(open|close|drawer):/, "");
  const label = item.referenceLabel || "registro";
  return `${label} …${clean.slice(-6)}`;
};

/**
 * Auditoria do PDV (item 2, 19/12/2026).
 * Antes lia só cancelamentos e sangrias COM autorizador gravado — a
 * sangria de R$ 30, o desconto de 15% e a remoção de item não
 * apareciam ("nenhum evento sensível"). Sangria/suprimento sempre
 * pedem PIN do gerente (regra única, item 1 do reteste).
 * Agora junta todas as fontes, sem duplicar (mergeAuditItems):
 * - pdv_audit_events (nova; só após a migration unificada 20261219140000_pdv_operador_comum_itens_1_a_7) —
 *   desconto, remover/limpar, PIN recusado, backoffice, produto,
 *   estoque, operador, com operador + autorizador;
 * - pdv_movements: TODA sangria e suprimento, com ou sem autorizador;
 * - pdv_sale_cancellations: venda cancelada;
 * - pdv_sessions: abrir/fechar caixa;
 * - orders com desconto acima do limite da loja: legado, sem nome do
 *   autorizador (o limite aplicado vai no detalhe).
 * Acesso restrito a gerentes (gate de PIN na abertura).
 */
export function PdvAuditReport({ storeId, operator }: Props) {
  // Item 6: mesma sessão curta de gerente do resto do backoffice —
  // autorizar em outra área e vir para a Auditoria dentro da janela
  // não pede PIN de novo. Gerente autenticado passa direto.
  const isManagerOperator = operator?.role === "gerente";
  const {
    session: managerSession,
    valid: sessionValid,
    start: startManagerSession,
    lock: lockManagerSession,
    setTtlMinutes,
  } = useManagerSession(storeId, operator?.id ?? null);
  const authorized = isManagerOperator || sessionValid;
  const [showGate, setShowGate] = useState(true);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<AuditItem[]>([]);
  const [filter, setFilter] = useState<AuditFilter>("todos");

  const load = async () => {
    setLoading(true);
    try {
      // Nomes dos operadores (id -> nome) para exibir quem fez/autorizou.
      const { data: ops } = await supabase.rpc("pdv_list_operators" as any, {
        _store_id: storeId,
      } as any);
      const nameById = new Map<string, string>();
      ((ops as any[]) || []).forEach((o: any) => {
        if (o?.id) nameById.set(o.id, o.name || "—");
      });
      const nameOf = (id: any, fallback?: string | null) =>
        (id && nameById.get(id)) || fallback || "—";

      // Limite de desconto vigente da loja (fonte única, item 2): o
      // legado de pedidos usa o mesmo número das outras telas.
      const { data: storeRow } = await supabase
        .from("stores")
        .select("settings")
        .eq("id", storeId)
        .maybeSingle();
      const discountLimitPct = parseDiscountLimitPct(
        (storeRow as any)?.settings ?? null,
      );

      // Fontes tolerantes: tabela nova ainda não aplicada (ou fonte
      // legada indisponível) não derruba a tela inteira.
      const safe = async (q: PromiseLike<{ data: any; error: any }>) => {
        try {
          const { data, error } = await q;
          return error ? [] : ((data as any[]) || []);
        } catch {
          return [];
        }
      };

      const [events, canc, movs, sessions, discounted, drawerEvents] = await Promise.all([
        safe(
          supabase
            .from("pdv_audit_events" as any)
            .select("id, event_type, operator_id, operator_name, authorized_by_operator_id, authorized_by_name, amount, reason, detail, reference_id, session_id, metadata, created_at")
            .eq("store_id", storeId)
            .order("created_at", { ascending: false })
            .limit(AUDIT_LIMIT),
        ),
        safe(
          supabase
            .from("pdv_sale_cancellations" as any)
            .select("id, order_id, operator_id, operator_name, reason, amount, canceled_at")
            .eq("store_id", storeId)
            .order("canceled_at", { ascending: false })
            .limit(AUDIT_LIMIT),
        ),
        // TODA sangria/suprimento — sem filtro de autorizador.
        safe(
          supabase
            .from("pdv_movements" as any)
            .select("id, type, amount, description, reason_category, created_at, operator_id, authorized_by_operator_id, session_id")
            .eq("store_id", storeId)
            .in("type", ["sangria", "suprimento"])
            .order("created_at", { ascending: false })
            .limit(AUDIT_LIMIT),
        ),
        safe(
          supabase
            .from("pdv_sessions" as any)
            .select("*")
            .eq("store_id", storeId)
            .order("opened_at", { ascending: false })
            .limit(AUDIT_LIMIT),
        ),
        // Legado: desconto acima do limite já gravado no pedido. O
        // autorizador só passa a ser nomeado nos eventos novos.
        safe(
          supabase
            .from("orders" as any)
            .select("id, subtotal, pdv_discount, total_price, created_at, pdv_session_id, pdv_tab_id, metadata")
            .eq("store_id", storeId)
            .gt("pdv_discount", 0)
            .order("created_at", { ascending: false })
            .limit(AUDIT_LIMIT),
        ),
        // Item 7: alertas/bloqueios/liberações do teto de gaveta
        // (tolerante: sem a migration unificada a tabela não existe).
        safe(
          supabase
            .from("pdv_drawer_events" as any)
            // "*" de propósito: `reason` (motivo da liberação) só
            // existe depois da migration 20261219235000 — pedir a
            // coluna antes derrubaria a fonte inteira da Auditoria.
            .select("*")
            .eq("store_id", storeId)
            .order("created_at", { ascending: false })
            .limit(AUDIT_LIMIT),
        ),
      ]);

      const fromEvents: AuditItem[] = events.map((e: any) => {
        const unit = (e.metadata?.unit as AuditAmountUnit) || null;
        const reason = e.reason ? translateAuditCode(e.reason) : null;
        const detail = humanizeAuditDetail(
          e.event_type,
          [e.detail, reason].filter(Boolean).join(" · "),
          unit,
        );
        return {
          id: String(e.id),
          kind: e.event_type,
          at: e.created_at,
          operatorName: nameOf(e.operator_id, e.operator_name),
          authorizedByName:
            nameOf(e.authorized_by_operator_id, e.authorized_by_name) === "—"
              ? undefined
              : nameOf(e.authorized_by_operator_id, e.authorized_by_name),
          waiterName:
            e.metadata?.waiter_operator_name
            || (e.metadata?.waiter_operator_id
              ? nameOf(e.metadata.waiter_operator_id)
              : undefined)
            || undefined,
          detail:
            e.event_type === "ajustar_estoque" &&
            e.metadata?.delta != null &&
            e.metadata?.before_qty != null &&
            e.metadata?.after_qty != null
              ? `${detail} · ${formatStockDelta(Number(e.metadata.delta))} (${e.metadata.before_qty} → ${e.metadata.after_qty})`
              : detail,
          amount: e.amount == null ? null : Number(e.amount),
          delta:
            e.metadata?.delta == null ? null : Number(e.metadata.delta),
          beforeQty:
            e.metadata?.before_qty == null ? null : Number(e.metadata.before_qty),
          afterQty:
            e.metadata?.after_qty == null ? null : Number(e.metadata.after_qty),
          // Variante é sempre unidade: sem unit declarado, o delta
          // assinado já formata como un (formatAuditAmount).
          unit: unit || (e.metadata?.variant_id ? "un" : null),
          referenceId: e.reference_id ? String(e.reference_id) : null,
          referenceLabel:
            e.event_type === "desconto_venda" ||
            e.event_type === "desconto_acima_limite" ||
            e.event_type === "cancelar_venda" ||
            e.event_type === "troca_boutique" ||
            e.event_type === "devolucao_boutique" ||
            e.event_type === "vale_credito_gerado" ||
            e.event_type === "vale_credito_resgatado" ||
            e.event_type === "vale_credito_estornado"
              ? "venda"
              : e.event_type === "vale_credito_cancelado" ||
                  e.event_type === "vale_credito_expirado"
                ? "vale"
                : e.event_type.startsWith("operador_")
                ? "operador"
                : e.event_type === "ajustar_estoque" ||
                    e.event_type.startsWith("produto_") ||
                    e.event_type === "alterar_preco" ||
                    e.event_type.startsWith("barcode_")
                  ? "produto"
                  : e.event_type === "abrir_caixa" ||
                      e.event_type === "fechar_caixa" ||
                      e.event_type === "pendencia_caixa_resolvida" ||
                      e.event_type === "ajuste_fechamento" ||
                      e.event_type === "recontagem_caixa"
                    ? "caixa"
                    : "movimento",
          sessionId: e.session_id ? String(e.session_id) : null,
        };
      });

      // Item 4: estoque ajustado mostra a unidade do produto (kg/un),
      // nunca R$. Linhas antigas do trigger não guardam a unidade —
      // busca no cadastro pelo produto referenciado.
      const stockProductIds = [
        ...new Set(
          fromEvents
            .filter((i) => i.kind === "ajustar_estoque" && i.referenceId && !i.unit)
            .map((i) => i.referenceId as string),
        ),
      ];
      if (stockProductIds.length > 0) {
        const [stockRows, productRows] = await Promise.all([
          safe(
            supabase
              .from("product_stock" as any)
              .select("product_id, unit")
              .in("product_id", stockProductIds),
          ),
          safe(
            supabase
              .from("products" as any)
              .select("id, sold_by_weight, metadata")
              .in("id", stockProductIds),
          ),
        ]);
        const unitByProduct = new Map<string, AuditAmountUnit>();
        productRows.forEach((pr: any) => {
          if (pr.sold_by_weight || pr.metadata?.sold_by_weight) {
            unitByProduct.set(String(pr.id), "kg");
          }
        });
        stockRows.forEach((sr: any) => {
          if (sr.unit === "kg" || sr.unit === "g") {
            unitByProduct.set(String(sr.product_id), "kg");
          } else if (sr.unit) {
            unitByProduct.set(String(sr.product_id), "un");
          }
        });
        fromEvents.forEach((item) => {
          if (item.kind !== "ajustar_estoque" || item.unit || !item.referenceId) return;
          const unit = unitByProduct.get(item.referenceId);
          if (!unit) return;
          item.unit = unit;
          item.detail = humanizeAuditDetail(item.kind, item.detail, unit);
        });
      }

      const fromCanc: AuditItem[] = canc.map((c: any) => ({
        id: String(c.id),
        kind: "cancelar_venda",
        at: c.canceled_at,
        operatorName: nameOf(c.operator_id, c.operator_name),
        detail: c.reason || "Sem motivo informado",
        amount: Number(c.amount) || 0,
        referenceId: c.order_id ? String(c.order_id) : null,
        referenceLabel: "venda",
      }));

      const fromMovs: AuditItem[] = movs.map((m: any) => ({
        id: String(m.id),
        kind: m.type,
        at: m.created_at,
        operatorName: nameOf(m.operator_id),
        authorizedByName:
          m.authorized_by_operator_id &&
          nameOf(m.authorized_by_operator_id) !== "—"
            ? nameOf(m.authorized_by_operator_id)
            : undefined,
        detail: humanizeAuditDetail(
          m.type,
          [
            m.description ||
              (m.type === "sangria" ? "Sangria de caixa" : "Suprimento de caixa"),
            m.reason_category ? translateAuditCode(m.reason_category) : null,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
        amount: Number(m.amount) || 0,
        referenceId: String(m.id),
        referenceLabel: "movimento",
        sessionId: m.session_id ? String(m.session_id) : null,
      }));

      const fromSessions: AuditItem[] = sessions.flatMap((ss: any) => {
        const out: AuditItem[] = [];
        if (ss.opened_at) {
          out.push({
            id: `open-${ss.id}`,
            kind: "abrir_caixa",
            at: ss.opened_at,
            operatorName: nameOf(ss.opened_by_operator_id),
            detail: "Abertura de caixa",
            amount: Number(ss.opening_amount) || 0,
            referenceId: String(ss.id),
            referenceLabel: "caixa",
            sessionId: String(ss.id),
          });
        }
        if (ss.closed_at) {
          out.push({
            id: `close-${ss.id}`,
            kind: "fechar_caixa",
            at: ss.closed_at,
            // PR 3 do P0: quem executou é closed_by_name (ou o
            // operador gravado); autorizador legado não se inventa —
            // ele vive no evento fechar_caixa quando existe.
            operatorName: nameOf(ss.closed_by_operator_id, ss.closed_by_name),
            detail: (() => {
              const closing = classifyClosingDiff(
                Number(ss.closing_difference) || 0,
              );
              if (closing.isOk) {
                const adjustment = Number(ss.closing_adjustment_cents) || 0;
                return adjustment !== 0
                  ? `Fechamento de caixa conferido · diferença ${brl(0)} · ajuste pós-fechamento de ${brl(Math.abs(adjustment) / 100)}${isOpenClosingPendency(ss) ? ` · pendência aberta de ${brl(Math.abs(closingPendencyCents(ss)) / 100)}` : ""}`
                  : `Fechamento de caixa conferido · diferença ${brl(0)}`;
              }
              const disposition = closingDispositionLabel(ss.closing_disposition);
              const parts = [
                `Fechamento de caixa com divergência — ${closing.status} de ${brl(Math.abs(closing.diffAmount))}`,
                disposition ? `destino: ${disposition.toLowerCase()}` : null,
                ss.closing_justification
                  ? `justificativa: ${ss.closing_justification}`
                  : null,
                ss.closing_disposition_resolved_at
                  ? `pendência resolvida por ${ss.closing_disposition_resolved_by_name || "—"}: ${ss.closing_disposition_resolution_reason || ""}`.trim()
                  : isOpenClosingPendency(ss)
                    ? `pendência aberta de ${brl(Math.abs(closingPendencyCents(ss)) / 100)}`
                    : null,
              ].filter(Boolean);
              return parts.join(" · ");
            })(),
            amount: ss.closing_amount == null ? null : Number(ss.closing_amount),
            referenceId: String(ss.id),
            referenceLabel: "caixa",
            sessionId: String(ss.id),
          });
        }
        return out;
      });

      // Desconto de comanda já auditado na autorização
      // (desconto_comanda): o legado do pedido não duplica.
      const tabDiscountTabs = new Set(
        events
          .filter((e: any) => e.event_type === "desconto_comanda")
          .map((e: any) => String(e.reference_id || e.metadata?.tab_id || "")),
      );
      const fromDiscounts: AuditItem[] = discounted
        .filter((o: any) => {
          const sub = Number(o.subtotal) || 0;
          const disc = Number(o.pdv_discount) || 0;
          if (o.pdv_tab_id && tabDiscountTabs.has(String(o.pdv_tab_id))) return false;
          if (o.metadata?.tab_id && tabDiscountTabs.has(String(o.metadata.tab_id))) return false;
          return sub > 0 && disc > (sub * discountLimitPct) / 100 + 0.005;
        })
        .map((o: any) => ({
          id: `disc-${o.id}`,
          kind: "desconto_acima_limite",
          at: o.created_at,
          operatorName:
            o.metadata?.cashier_operator_name
            || nameOf(o.metadata?.cashier_operator_id)
            || "Não informado",
          authorizedByName:
            o.metadata?.authorized_by_name
            || o.metadata?.discount_authorized_by_name
            || undefined,
          waiterName:
            o.metadata?.waiter_operator_name
            || o.metadata?.opened_by_operator_name
            || undefined,
          detail: `Desconto de ${brl(Number(o.pdv_discount) || 0)} em venda de ${brl(Number(o.subtotal) || 0)} (limite sem PIN: ${formatDiscountLimitPct(discountLimitPct)})`,
          amount: Number(o.pdv_discount) || 0,
          referenceId: String(o.id),
          referenceLabel: "venda",
          sessionId: o.pdv_session_id ? String(o.pdv_session_id) : null,
        }));


      const drawerKindLabel: Record<string, string> = {
        alerta_teto: "Gaveta acima do limite (alerta de sangria)",
        bloqueio_dinheiro: "Venda em dinheiro bloqueada (gaveta acima do dobro do teto)",
        liberacao_gerente: "Gerente liberou venda em dinheiro acima do teto",
      };
      const fromDrawer: AuditItem[] = drawerEvents.map((d: any) => ({
        id: String(d.id),
        kind: `gaveta_${d.kind}`,
        at: d.created_at,
        operatorName: nameOf(d.operator_id),
        authorizedByName: d.authorized_by_operator_id
          ? nameOf(d.authorized_by_operator_id)
          : undefined,
        detail: `${drawerKindLabel[d.kind] || "Registro da gaveta"} · gaveta ${brl(Number(d.drawer_balance) || 0)} · teto ${brl(Number(d.drawer_limit) || 0)}${d.reason ? ` · motivo: ${d.reason}` : ""}`,
        amount: Number(d.drawer_balance) || 0,
        referenceId: String(d.id),
        referenceLabel: "gaveta",
      }));

      setItems(
        mergeAuditItems([fromEvents, fromCanc, fromMovs, fromSessions, fromDiscounts, fromDrawer]),
      );
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao carregar auditoria"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (authorized) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authorized]);

  if (!authorized) {
    return (
      <>
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="text-center space-y-3 max-w-xs">
            <div className="w-14 h-14 rounded-2xl bg-primary/10 flex items-center justify-center mx-auto">
              <ShieldCheck className="h-7 w-7 text-primary" />
            </div>
            <p className="text-sm font-black">Relatório de auditoria</p>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Sangrias, suprimentos, descontos, remoções, cancelamentos,
              abertura/fechamento e demais ações sensíveis.
              Exige PIN de gerente para visualizar.
            </p>
            <button
              onClick={() => setShowGate(true)}
              className="h-11 px-6 bg-primary text-primary-foreground rounded-xl text-sm font-black"
            >
              Autorizar com PIN
            </button>
          </div>
        </div>
        <PdvOperatorLoginDialog
          open={showGate}
          storeId={storeId}
          requiredRole="gerente"
          title="Gerente: ver auditoria"
          onClose={() => setShowGate(false)}
          onLogin={async (mgr) => {
            // Item 5 (reteste): abrir a própria Auditoria com PIN
            // também registra — e aguarda gravar antes de liberar,
            // senão o evento não aparece na abertura que o gerou.
            await logPdvAuditEvent({
              storeId,
              eventType: "backoffice_liberado",
              operatorId: operator?.id ?? null,
              operatorName: operator?.name ?? null,
              authorizedById: mgr.id,
              authorizedByName: mgr.name,
              detail: "Área liberada: Auditoria",
            });
            startManagerSession({ id: mgr.id, name: mgr.name });
            setShowGate(false);
          }}
        />
      </>
    );
  }

  const visible =
    filter === "todos"
      ? items
      : items.filter((i) => FILTER_KINDS[filter].includes(i.kind));
  const countOf = (f: Exclude<AuditFilter, "todos">) =>
    items.filter((i) => FILTER_KINDS[f].includes(i.kind)).length;

  return (
    <div className="p-4 space-y-4 max-w-2xl mx-auto">
      {managerSession && !isManagerOperator && (
        <PdvManagerSessionBanner
          session={managerSession}
          onLock={lockManagerSession}
          onTtlChange={setTtlMinutes}
        />
      )}
      <div className="flex items-center gap-2">
        <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center">
          <FileText className="h-4 w-4 text-primary" />
        </div>
        <div>
          <h2 className="text-base font-black leading-tight">Auditoria</h2>
          <p className="text-xs text-muted-foreground">
            Ações sensíveis do caixa
          </p>
        </div>
      </div>

      <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
        {(
          [
            { id: "todos", label: "Todos", count: items.length },
            { id: "caixa", label: "Caixa", count: countOf("caixa") },
            { id: "venda", label: "Venda", count: countOf("venda") },
            { id: "cadastro", label: "Cadastro", count: countOf("cadastro") },
            { id: "pin", label: "PIN recusado", count: countOf("pin") },
          ] as const
        ).map((f) => (
          <button
            key={f.id}
            onClick={() => setFilter(f.id)}
            className={`h-11 rounded-xl text-xs font-black border transition-colors ${
              filter === f.id
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-card text-muted-foreground border-border"
            }`}
          >
            {f.label} ({loading && items.length === 0 ? "…" : f.count})
          </button>
        ))}
      </div>

      {loading ? (
        <div className="py-12 flex justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : visible.length === 0 ? (
        <div className="py-12 text-center space-y-2">
          <Inbox className="h-8 w-8 mx-auto text-muted-foreground/50" />
          <p className="text-sm font-bold text-muted-foreground">
            Nenhum registro encontrado
          </p>
          <p className="text-xs text-muted-foreground">
            Sangrias, descontos autorizados, remoções e demais ações
            sensíveis aparecem aqui.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {visible.map((it) => {
            const Icon = auditIcon(it.kind);
            const amountLabel = formatAuditAmount(it);
            const reference = shortReference(it);
            const authorizer =
              it.authorizedByName && it.authorizedByName !== "—"
                ? it.authorizedByName
                : null;
            return (
            <div
              key={`${it.kind}-${it.id}`}
              className="rounded-2xl border border-border bg-card p-3 flex gap-3"
            >
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                it.kind === "cancelar_venda" || it.kind === "pin_recusado" ? "bg-destructive/10" : "bg-muted/50"
              }`}>
                <Icon className={`h-5 w-5 ${
                  it.kind === "cancelar_venda" || it.kind === "pin_recusado"
                    ? "text-destructive"
                    : "text-primary"
                }`} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs font-black">
                    {auditEventLabel(it.kind)}
                  </p>
                  {amountLabel && (
                    <p className="text-xs font-black text-foreground shrink-0 tabular-nums">
                      {amountLabel}
                    </p>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mt-0.5 break-words whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {humanizeAuditDetail(it.kind, it.detail, it.unit)}
                </p>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1.5">
                  <span className="text-xs font-bold text-foreground">
                    {it.operatorName && it.operatorName !== "—"
                      ? it.operatorName
                      : "Operador não informado"}
                  </span>
                  {it.waiterName && it.waiterName !== "—" && (
                    <span className="text-xs text-muted-foreground">
                      · garçom <b className="text-foreground">{it.waiterName}</b>
                    </span>
                  )}
                  {authorizer ? (
                    <span className="text-xs text-muted-foreground">
                      · autorizado por <b className="text-foreground">{authorizer}</b>
                    </span>
                  ) : AUDIT_AUTHORIZER_KINDS.has(it.kind) ? (
                    <span className="text-xs text-muted-foreground">
                      · autorizador não registrado
                    </span>
                  ) : null}
                  <span className="text-xs text-muted-foreground">
                    · {fmtDate(it.at)}
                  </span>
                  {reference && (
                    <span className="text-xs text-muted-foreground">
                      · {reference}
                    </span>
                  )}
                </div>
              </div>
            </div>
            );
          })}
        </div>
      )}

      <p className="text-xs text-muted-foreground text-center leading-relaxed">
        Mostrando até 100 registros mais recentes de cada fonte.
      </p>
    </div>
  );
}
