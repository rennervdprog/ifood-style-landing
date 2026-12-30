import { useEffect, useState } from "react";
import { ArrowLeft, BarChart3, ChevronRight, CreditCard, Loader2, LogOut, Pencil, Settings, Shield, Unlock, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { formatBRLDisplay, parseBRL, parseBRLCentsInput } from "@/hooks/useBRLInput";
import { formatBRL } from "@/lib/utils";
import {
  DEFAULT_OPENING_AMOUNT_LIMIT,
  MAX_OPENING_AMOUNT,
  openingAmountInvalidWarning,
  openingGuard,
  openingGuardWarning,
} from "@/pages/pdv/state/pdvOpeningGuard";
import { usePdvOperator } from "@/hooks/usePdvOperator";
import { PdvOperatorLoginDialog } from "@/components/pdv/PdvOperatorLoginDialog";
import SignOutConfirm from "@/components/SignOutConfirm";
import { supabase } from "@/integrations/supabase/client";
import { pdvErrorMessage } from "@/lib/pdvError";
import { useManagerSession } from "@/pages/pdv/managerSession";
import {
  closingPendencyCents,
  isOpenClosingPendency,
  isValidManagerPin,
} from "@/pages/pdv/fechamentoCego";
import {
  operatorAdminErrorMessage,
  saveOperatorWithManagerPin,
  type OperatorAuthorizer,
} from "@/pages/pdv/operatorAdmin";

interface PdvOperatorListItem {
  id: string;
  name: string;
  active: boolean;
  role?: string;
}

interface Props {
  storeName?: string;
  storeId?: string;
  openingAmount: string;
  setOpeningAmount: (v: string) => void;
  /**
   * Abre o caixa. Com troco muito alto / muito acima do último
   * fechamento, chega a autorização do gerente (PIN digitado no
   * diálogo, reapresentado ao servidor; nunca guardado).
   */
  onOpen: (auth?: {
    managerPin: string;
    manager: { id: string; name: string };
  }) => void;
  /** Limite configurável de troco inicial (settings da loja). */
  openingLimit?: number;
  /** Valor contado no último fechamento (null = sem fechamento). */
  lastClosingAmount?: number | null;
  /** Interruptor "fechar com diferença": resolver pendência usa o mesmo. */
  managerPinForDifference?: boolean;
  loading: boolean;
  /** Se fornecido, exibe botão secundário "Ver relatórios" abaixo do card. */
  onViewReports?: () => void;
  /** Se fornecido, exibe botão "Meu Plano" (usado por lojas PDV Only). */
  onViewPlan?: () => void;
  /** Caixa fechado: Produtos, Estoque e Financeiro sem abrir o caixa. */
  onViewProducts?: () => void;
  onViewStock?: () => void;
  onViewFinance?: () => void;
  /** Caixa fechado: Configurações (segmento da loja troca aqui). */
  onViewSettings?: () => void;
  /** Se true, exibe botão "Sair da conta" no fim da tela (lojas PDV Only). */
  showSignOut?: boolean;
  /** Se true (lojas PDV Only), esconde o botão "voltar" — o painel /admin
   *  (delivery) não é acessível para essas lojas, o botão não leva a nada. */
  isPdvOnly?: boolean;
}

const CHANGE_CHIPS = [
  { label: "R$ 50", value: 50 },
  { label: "R$ 100", value: 100 },
  { label: "R$ 200", value: 200 },
];

export const PdvAberturaScreen = ({ storeName, storeId, openingAmount, setOpeningAmount, onOpen, loading, onViewReports, onViewPlan, onViewProducts, onViewStock, onViewFinance, onViewSettings, showSignOut, isPdvOnly, openingLimit, lastClosingAmount, managerPinForDifference = false }: Props) => {
  const navigate = useNavigate();
  const { operator, setOperator } = usePdvOperator(storeId);
  const [pinOpen, setPinOpen] = useState(false);
  const [operators, setOperators] = useState<PdvOperatorListItem[]>([]);
  const [loadingOperators, setLoadingOperators] = useState(false);
  // Gap 3 (Fase 3): falha de rede ao listar operadores deixava a lista
  // vazia sem mensagem — agora mostra o erro + retry, sem abrir o
  // tutorial (fail-closed: hasManager segue true em caso de erro).
  const [loadError, setLoadError] = useState(false);
  // Tutorial de primeiro acesso só aparece enquanto não existir gerente cadastrado.
  const [hasManager, setHasManager] = useState<boolean | null>(null);
  useEffect(() => {
    if (!storeId) return;
    let cancelled = false;
    setLoadingOperators(true);
    setLoadError(false);
    (async () => {
      const { data, error } = await supabase.rpc("pdv_list_operators" as any, { _store_id: storeId } as any);
      if (cancelled) return;
      if (error) { setHasManager(true); setLoadError(true); setLoadingOperators(false); return; } // fail-closed: não mostra tutorial em caso de erro
      const list = ((((data as any[]) || []).filter((o: any) => o.active)) as PdvOperatorListItem[]);
      setOperators(list);
      setLoadError(false);
      setHasManager(list.some((o) => o.active && o.role === "gerente"));
      setLoadingOperators(false);
    })();
    return () => { cancelled = true; };
  }, [storeId, pinOpen]);

  // Edição rápida de nome/cargo direto na lista inicial (mesma RPC da aba Operadores).
  // Padrão seguro: abertura NÃO repete o troco do turno passado (o
  // valor ficava no estado do pai) e só abre com o valor contado
  // confirmado explicitamente nesta tela.
  const [countedConfirmed, setCountedConfirmed] = useState(false);
  useEffect(() => {
    setOpeningAmount("");
    // Só na montagem da tela de abertura: cada turno conta do zero.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    setCountedConfirmed(false);
  }, [openingAmount]);

  // Item 3 (reteste 22h): troco muito alto ou muito acima do último
  // fechamento pede confirmação extra (contar de novo) + PIN do
  // gerente. Abertura normal segue rápida: um checkbox e abrir.
  const [extraConfirmed, setExtraConfirmed] = useState(false);
  const [openingGateOpen, setOpeningGateOpen] = useState(false);
  useEffect(() => {
    setExtraConfirmed(false);
  }, [openingAmount]);
  const openingValue = parseBRL(openingAmount);
  const guard = openingGuard({
    openingAmount: openingValue,
    limit: openingLimit ?? DEFAULT_OPENING_AMOUNT_LIMIT,
    lastClosingAmount: lastClosingAmount ?? null,
  });
  // Bootstrap sem nenhum gerente: não há PIN para pedir — vale a
  // confirmação extra e a Auditoria registra sem autorizador.
  const needsManagerForOpening = guard.needsManagerPin && hasManager !== false;
  // Item 2 (resíduos 23h): acima do teto duro o troco é inválido —
  // alerta inline e botão desabilitado ANTES de qualquer PIN (o
  // limite configurável é só o limiar que pede gerente; acima do
  // máximo não abre). A frase completa mora no pdvOpeningGuard.
  const openingLimitValue = openingLimit ?? DEFAULT_OPENING_AMOUNT_LIMIT;

  const [editingOp, setEditingOp] = useState<PdvOperatorListItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editRole, setEditRole] = useState<"gerente" | "operador">("operador");
  const [savingEdit, setSavingEdit] = useState(false);
  // Item 2 (19/12/2026): o lápis NÃO abre a edição sem PIN de gerente
  // (antes abria direto e só a promoção pedia PIN ao salvar — dava
  // para renomear qualquer um e rebaixar gerente sem PIN, sem
  // auditoria). Abrir exige gerente autenticado, sessão de gerente
  // viva (item 6) ou PIN na hora; SALVAR sempre pede PIN fresco,
  // qualquer mudança (nome, função — subir ou descer — ou PIN).
  // Exceção de bootstrap: loja sem nenhum gerente ativo não tem PIN
  // de gerente para pedir; a edição segue livre para recuperar o
  // cadastro (o cadastro do primeiro gerente já é livre nesse estado).
  const [pendingEditOp, setPendingEditOp] = useState<PdvOperatorListItem | null>(null);
  const [saveGateOpen, setSaveGateOpen] = useState(false);
  const { valid: managerSessionValid, start: startManagerSession } =
    useManagerSession(storeId ?? "", operator?.id ?? null);
  const canOpenEditWithoutPin =
    operator?.role === "gerente" || managerSessionValid || hasManager === false;

  const reloadOperators = async () => {
    if (!storeId) return;
    const { data, error } = await supabase.rpc("pdv_list_operators" as any, { _store_id: storeId } as any);
    if (error) { setHasManager(true); setLoadError(true); return; }
    const list = ((((data as any[]) || []).filter((o: any) => o.active)) as PdvOperatorListItem[]);
    setOperators(list);
    setLoadError(false);
    setHasManager(list.some((o) => o.active && o.role === "gerente"));
  };

  // Gap 3: retry do carregamento de operadores — refaz o fetch de verdade.
  const retryLoadOperators = async () => {
    setLoadingOperators(true);
    await reloadOperators();
    setLoadingOperators(false);
  };

  const openEdit = (op: PdvOperatorListItem) => {
    setEditingOp(op);
    setEditName(op.name);
    setEditRole(op.role === "gerente" ? "gerente" : "operador");
  };

  // Lápis: sem gerente autenticado/sessão viva, o PIN vem ANTES de
  // abrir o formulário — a edição nem aparece.
  const requestEdit = (op: PdvOperatorListItem) => {
    if (canOpenEditWithoutPin) {
      openEdit(op);
      return;
    }
    setPendingEditOp(op);
  };

  const doSaveEdit = async (
    authorizedBy: OperatorAuthorizer | null,
    managerPin: string | null,
  ) => {
    if (!editingOp || !storeId) return;
    if (editName.trim().length < 2) { toast.error("Nome muito curto"); return; }
    setSavingEdit(true);
    try {
      const roleDetail =
        (editingOp.role === "gerente" ? "gerente" : "operador") !== editRole
          ? ` · função ${editingOp.role === "gerente" ? "gerente" : "operador"} → ${editRole}`
          : ` (${editRole})`;
      const result = await saveOperatorWithManagerPin({
        storeId,
        id: editingOp.id,
        name: editName.trim(),
        pin: null,
        role: editRole,
        currentRole: editingOp.role ?? "operador",
        operator: operator ? { id: operator.id, name: operator.name } : null,
        authorizedBy,
        managerPin,
        detail: `${editName.trim()}${roleDetail}`,
      });
      if (!result.ok) {
        toast.error(operatorAdminErrorMessage(result, "Erro ao salvar"));
        return;
      }
      toast.success("Operador atualizado");
      // Nome E função do operador ativo acompanham a edição: rebaixar
      // o gerente logado não pode deixar a sessão dele como gerente.
      if (operator?.id === editingOp.id) {
        setOperator({ ...operator, name: editName.trim(), role: editRole });
      }
      setEditingOp(null);
      await reloadOperators();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao salvar"));
    } finally { setSavingEdit(false); }
  };

  // Salvar sempre pede PIN fresco de gerente (item 2), mesmo com a
  // sessão viva ou gerente autenticado — a sessão cobre abrir, não
  // escrever. Só o bootstrap sem gerente salva sem PIN.
  const saveEdit = () => {
    if (!editingOp || !storeId) return;
    if (editName.trim().length < 2) { toast.error("Nome muito curto"); return; }
    if (hasManager === false) {
      void doSaveEdit(null, null);
      return;
    }
    setSaveGateOpen(true);
  };

  // PR 3 do P0: pendências de fechamento do turno anterior, nomeadas
  // ao lado da conta. Nunca somam/subtraem do troco inicial nem do
  // esperado do turno novo; resolver é ato com motivo (e PIN conforme
  // o mesmo interruptor de fechar com diferença) ou adiar explícito.
  const [closingPendencies, setClosingPendencies] = useState<any[]>([]);
  const [deferredPendencies, setDeferredPendencies] = useState<string[]>([]);
  const [pendencyForms, setPendencyForms] = useState<
    Record<string, { reason: string; pin: string; busy: boolean; error?: string; pinRequired?: boolean }>
  >({});
  useEffect(() => {
    if (!storeId || typeof (supabase as any).from !== "function") return;
    let cancelled = false;
    (async () => {
      try {
        const { data, error } = await (supabase.from("pdv_sessions" as any) as any)
          .select("*")
          .eq("store_id", storeId)
          .eq("status", "closed")
          .order("closed_at", { ascending: false })
          .limit(50);
        if (cancelled || error || !Array.isArray(data)) return;
        setClosingPendencies(
          data.filter(isOpenClosingPendency).reverse(),
        );
      } catch {
        // Sem pendência legível, a abertura segue normal.
      }
    })();
    return () => { cancelled = true; };
  }, [storeId]);

  const pendencyForm = (id: string) =>
    pendencyForms[id] || { reason: "", pin: "", busy: false };
  const setPendencyForm = (
    id: string,
    patch: Partial<{ reason: string; pin: string; busy: boolean; error?: string; pinRequired?: boolean }>,
  ) =>
    setPendencyForms((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || { reason: "", pin: "", busy: false }), ...patch },
    }));

  const resolvePendency = async (pendency: any) => {
    if (!storeId) return;
    const form = pendencyForm(pendency.id);
    if (form.reason.trim().length < 3) {
      toast.error("Escreva o motivo da resolução da pendência.");
      return;
    }
    if ((managerPinForDifference || form.pinRequired) && !isValidManagerPin(form.pin)) {
      toast.error("Digite o PIN do gerente para resolver a pendência.");
      return;
    }
    setPendencyForm(pendency.id, { busy: true, error: undefined });
    try {
      const { data, error } = await supabase.rpc(
        "pdv_resolve_closing_pendency" as any,
        {
          _session_id: pendency.id,
          _store_id: storeId,
          _pin: managerPinForDifference || form.pinRequired ? form.pin.trim() : null,
          _reason: form.reason.trim(),
          _operator_id: operator?.id ?? null,
          _operator_name: operator?.name ?? "Dono da loja",
          _current_session_id: null,
        } as any,
      );
      if (error) throw error;
      const r = data as any;
      if (!r?.ok) {
        if (r?.error === "pendency_already_resolved") {
          setClosingPendencies((prev) =>
            prev.filter((item) => item.id !== pendency.id),
          );
          toast.error("Esta pendência já foi resolvida.");
          return;
        }
        const message =
          r?.error === "pin_locked"
            ? "PIN bloqueado por tentativas erradas. Tente novamente depois."
            : r?.error === "pin_required"
              ? "A configuração da loja pede PIN do gerente para resolver a pendência. Digite o PIN para continuar."
              : r?.error === "pin_mismatch" || r?.error === "not_manager"
                ? "PIN de gerente incorreto. A pendência continua aberta."
                : r?.error === "reason_required"
                  ? "Escreva o motivo da resolução da pendência."
                  : r?.error === "operator_required"
                    ? "Operador do terminal inválido para resolver a pendência."
                    : "Não foi possível resolver a pendência agora.";
        setPendencyForm(pendency.id, {
          error: message,
          pinRequired: form.pinRequired || r?.error === "pin_required",
        });
        toast.error(message);
        return;
      }
      setClosingPendencies((prev) =>
        prev.filter((item) => item.id !== pendency.id),
      );
      toast.success("Pendência de fechamento resolvida e registrada.");
    } catch (e: any) {
      const message = pdvErrorMessage(e, "Não foi possível resolver a pendência agora.");
      setPendencyForm(pendency.id, { error: message });
      toast.error(message);
    } finally {
      setPendencyForm(pendency.id, { busy: false });
    }
  };

  const storeLabel = storeName || "";

  return (
    <div className="pdv-shell min-h-dvh bg-background flex flex-col">
      <header className="h-14 border-b border-border flex items-center px-4 gap-2 bg-card shrink-0">
        {!isPdvOnly && (
          <button
            onClick={() => navigate("/admin")}
            aria-label="Voltar"
            className="p-2 -ml-2 rounded-xl hover:bg-muted transition-colors min-h-11 min-w-11 flex items-center justify-center"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
        )}
        <p className="text-base font-bold text-foreground flex-1 truncate">{storeLabel || "Abrir o caixa"}</p>
        <span className="text-xs font-bold text-muted-foreground">passo 1 de 2</span>
      </header>

      <div className="flex-1 overflow-y-auto">
        <form
          className="w-full max-w-md mx-auto px-4 pt-6 pb-8 space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (!operator) { setPinOpen(true); return; }
            if (guard.invalid) {
              toast.error(
                openingAmountInvalidWarning({
                  formattedAmount: formatBRL(openingValue),
                  formattedLimit: formatBRL(openingLimitValue),
                  formattedMax: formatBRL(MAX_OPENING_AMOUNT),
                }),
              );
              return;
            }
            if (!countedConfirmed) {
              toast.error("Conte o troco da gaveta e confirme o valor para abrir o caixa.");
              return;
            }
            if (guard.needsManagerPin && !extraConfirmed) {
              toast.error("Confira o troco de novo e confirme o valor alto para abrir o caixa.");
              return;
            }
            if (loading) return;
            if (needsManagerForOpening) {
              setOpeningGateOpen(true);
              return;
            }
            onOpen();
          }}
        >
          <div>
            <h1 className="text-lg font-extrabold text-foreground">Quem está no caixa?</h1>
            <p className="text-sm text-muted-foreground mt-1">Toque no seu nome e digite seu PIN.</p>
          </div>

          {storeId && (
            <div className="space-y-2">
              {loadingOperators && operators.length === 0
                ? [0, 1].map((i) => (
                    <div
                      key={i}
                      className="w-full min-h-16 rounded-2xl border border-border bg-card p-3 flex items-center gap-3 animate-pulse"
                    >
                      <div className="w-11 h-11 rounded-full bg-muted shrink-0" />
                      <div className="flex-1 space-y-2">
                        <div className="h-4 rounded bg-muted w-2/3" />
                        <div className="h-3 rounded bg-muted w-1/3" />
                      </div>
                    </div>
                  ))
                : operators.map((op) => {
                    const selected = operator?.id === op.id;
                    return (
                      <div
                        key={op.id}
                        className={`w-full min-h-16 rounded-2xl flex items-stretch transition-all ${
                          selected
                            ? "border-2 border-primary bg-card"
                            : "border-2 border-border bg-card hover:bg-muted/40"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setPinOpen(true)}
                          className="flex-1 min-w-0 p-3 flex items-center gap-3 text-left active:scale-[0.99] transition-all"
                        >
                          <div
                            className="w-11 h-11 rounded-full bg-primary flex items-center justify-center shrink-0"
                          >
                            <span className="text-white text-lg font-extrabold">
                              {op.name.trim().charAt(0).toUpperCase()}
                            </span>
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-base font-bold text-foreground truncate">{op.name}</p>
                            <p className="text-xs text-muted-foreground">{op.role === "gerente" ? "gerente" : "operador"}</p>
                          </div>
                          <ChevronRight className="h-5 w-5 text-muted-foreground shrink-0" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Editar nome de ${op.name}`}
                          title="Editar operador (pede PIN do gerente)"
                          onClick={() => requestEdit(op)}
                          className="px-3 flex items-center justify-center text-muted-foreground hover:text-primary transition-colors"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  })}
            </div>
          )}

          {storeId && loadError && !loadingOperators && (
            <div
              role="alert"
              className="w-full rounded-2xl border border-border bg-card p-4 space-y-2"
            >
              <p className="text-sm font-bold text-foreground">Não foi possível carregar os operadores</p>
              <p className="text-xs text-muted-foreground">
                Verifique sua conexão e tente novamente. Sem a lista de operadores não dá para abrir o caixa.
              </p>
              <button
                type="button"
                onClick={retryLoadOperators}
                className="h-10 px-4 rounded-xl bg-primary text-primary-foreground text-sm font-black active:scale-[0.98] transition-all"
              >
                Tentar novamente
              </button>
            </div>
          )}

          {storeId && !operator && hasManager === false && (
            <button
              type="button"
              onClick={() => setPinOpen(true)}
              className="w-full min-h-12 text-left rounded-2xl border border-primary/30 bg-card p-4 flex items-start gap-3 hover:bg-muted/40 transition-colors"
            >
              <div className="w-9 h-9 rounded-xl bg-muted flex items-center justify-center shrink-0">
                <Shield className="h-4 w-4 text-primary" />
              </div>
              <div className="flex-1 min-w-0 space-y-1">
                <p className="text-xs font-black uppercase tracking-wider text-primary">Primeiro acesso? Comece aqui</p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Cadastre um <b>gerente</b> antes de tudo. Ele autoriza sangrias e libera o cadastro dos operadores do caixa.
                  Depois, em Configurações, vocês escolhem o <b>teto de gaveta</b> (sugestão: R$ 300) — ele nasce desligado e a gente não liga por vocês.
                </p>
              </div>
            </button>
          )}

          {closingPendencies.length > 0 && (
            <section
              aria-label="Pendências de fechamento"
              className="w-full rounded-2xl border border-border border-l-4 border-l-primary bg-card p-4 space-y-3"
            >
              <div>
                <p className="text-sm font-extrabold text-foreground">
                  Pendência do fechamento anterior
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  Fica ao lado da conta, nomeada: não entra no troco inicial
                  nem no esperado deste turno. Resolva com motivo ou deixe
                  para depois, de forma explícita.
                </p>
              </div>
              {closingPendencies.map((pendency) => {
                const cents = closingPendencyCents(pendency);
                const deferred = deferredPendencies.includes(pendency.id);
                const form = pendencyForm(pendency.id);
                const closedLabel = pendency.closed_at
                  ? new Date(pendency.closed_at).toLocaleString("pt-BR", {
                      day: "2-digit", month: "2-digit", year: "numeric",
                      hour: "2-digit", minute: "2-digit",
                    })
                  : null;
                return (
                  <div
                    key={pendency.id}
                    className="rounded-xl border border-border bg-background p-3 space-y-2"
                  >
                    <p className="text-sm font-extrabold text-foreground">
                      {cents < 0 ? "Falta" : "Sobra"} de{" "}
                      {formatBRL(Math.abs(cents) / 100)}
                      {closedLabel ? ` · turno fechado em ${closedLabel}` : ""}
                    </p>
                    {pendency.closing_justification && (
                      <p className="text-xs text-muted-foreground">
                        Justificativa: {pendency.closing_justification}
                      </p>
                    )}
                    {pendency.closed_by_name && (
                      <p className="text-xs text-muted-foreground">
                        Fechado por {pendency.closed_by_name}
                      </p>
                    )}
                    {Number(pendency.closing_adjustment_cents) !== 0 && (
                      <p className="text-xs text-muted-foreground">
                        Inclui ajuste pós-fechamento de{" "}
                        {formatBRL(Math.abs(Number(pendency.closing_adjustment_cents)) / 100)}.
                      </p>
                    )}
                    {deferred ? (
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-bold text-muted-foreground">
                          Deixada para depois — continua pendente.
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            setDeferredPendencies((prev) =>
                              prev.filter((id) => id !== pendency.id),
                            )
                          }
                          className="text-xs font-extrabold text-primary underline underline-offset-2"
                        >
                          Resolver agora
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <input
                          type="text"
                          aria-label="Motivo da resolução da pendência"
                          placeholder="Motivo da resolução *"
                          value={form.reason}
                          onChange={(e) =>
                            setPendencyForm(pendency.id, { reason: e.target.value })
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.preventDefault();
                          }}
                          className="w-full bg-card border-2 border-border rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-primary"
                        />
                        {(managerPinForDifference || form.pinRequired) && (
                          <input
                            type="password"
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={8}
                            aria-label="PIN do gerente para resolver a pendência"
                            placeholder="PIN do gerente *"
                            value={form.pin}
                            onChange={(e) =>
                              setPendencyForm(pendency.id, {
                                pin: e.target.value.replace(/\D/g, ""),
                              })
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter") e.preventDefault();
                            }}
                            className="w-full bg-card border-2 border-border rounded-xl px-3 py-2.5 text-center text-lg font-extrabold tracking-[0.4em] focus:outline-none focus:border-primary"
                          />
                        )}
                        {form.error && (
                          <p role="alert" className="text-sm font-bold text-destructive">
                            {form.error}
                          </p>
                        )}
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={form.busy}
                            onClick={() => resolvePendency(pendency)}
                            className="flex-1 h-11 rounded-xl bg-primary text-primary-foreground text-sm font-extrabold disabled:opacity-50"
                          >
                            {form.busy ? "Resolvendo…" : "Resolver pendência"}
                          </button>
                          <button
                            type="button"
                            disabled={form.busy}
                            onClick={() =>
                              setDeferredPendencies((prev) => [...prev, pendency.id])
                            }
                            className="h-11 px-4 rounded-xl border-2 border-border text-sm font-bold disabled:opacity-50"
                          >
                            Deixar para depois
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          )}

          <div className="bg-card rounded-2xl border border-border p-5 space-y-4">
            <div className="space-y-3">
              <label className="text-sm font-bold text-foreground">
                Troco inicial
              </label>
              <div className="relative">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-base font-bold text-muted-foreground">R$</span>
                <input
                  type="text" inputMode="decimal"
                  value={openingAmount}
                  onChange={e => {
                    const n = parseBRLCentsInput(e.target.value);
                    setOpeningAmount(n > 0 ? formatBRLDisplay(n) : "");
                  }}
                  placeholder="0,00"
                  aria-label="Troco inicial"
                  className="w-full pl-10 pr-4 py-4 bg-muted/40 rounded-xl text-2xl font-extrabold text-center text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
              <div className="flex gap-2 justify-center">
                {CHANGE_CHIPS.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => setOpeningAmount(formatBRLDisplay(chip.value))}
                    className="h-12 px-5 rounded-full border border-border bg-muted/40 text-sm font-bold text-foreground hover:border-primary/50 active:scale-95 transition-all"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground text-center">
                Digite o valor que você contou agora — a gente não repete o
                troco do turno passado. Deixe 0,00 se não tiver troco inicial.
              </p>
              <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 text-left">
                <input
                  type="checkbox"
                  checked={countedConfirmed}
                  onChange={(e) => setCountedConfirmed(e.target.checked)}
                  className="h-5 w-5 shrink-0 accent-primary"
                />
                <span className="text-sm font-bold leading-snug text-foreground">
                  {/* Item 3: formatBRL sempre traz o valor — zero é
                      "são R$ 0,00 de troco", nunca "são R$ de troco"
                      (formatBRLDisplay(0) é "" de propósito, p/ input). */}
                  Contei o dinheiro da gaveta agora: são {formatBRL(openingValue)} de troco
                </span>
              </label>
              {guard.invalid && (
                <div
                  role="alert"
                  className="rounded-xl border border-border border-l-4 border-l-primary bg-card px-3 py-3"
                >
                  <p className="text-sm font-bold leading-snug text-foreground">
                    {openingAmountInvalidWarning({
                      formattedAmount: formatBRL(openingValue),
                      formattedLimit: formatBRL(openingLimitValue),
                      formattedMax: formatBRL(MAX_OPENING_AMOUNT),
                    })}
                  </p>
                </div>
              )}
              {guard.needsManagerPin && (
                <div
                  role="alert"
                  className="space-y-3 rounded-xl border border-border border-l-4 border-l-primary bg-card px-3 py-3"
                >
                  <p className="text-sm font-bold leading-snug text-foreground">
                    {openingGuardWarning(
                      guard.reasons,
                      formatBRL(openingValue),
                      formatBRL(openingLimitValue),
                    )}
                  </p>
                  <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 text-left">
                    <input
                      type="checkbox"
                      checked={extraConfirmed}
                      onChange={(e) => setExtraConfirmed(e.target.checked)}
                      className="h-5 w-5 shrink-0 accent-primary"
                    />
                    <span className="text-sm font-bold leading-snug text-foreground">
                      Contei de novo e confirmo: são {formatBRL(openingValue)} de troco
                    </span>
                  </label>
                </div>
              )}
            </div>
          </div>

          <button
            type={operator ? "submit" : "button"}
            disabled={
              loading ||
              guard.invalid ||
              (!!operator && !countedConfirmed) ||
              (!!operator && guard.needsManagerPin && !extraConfirmed)
            }
            onClick={operator ? undefined : (e) => { e.preventDefault(); setPinOpen(true); }}
            className="w-full h-14 bg-primary text-primary-foreground font-extrabold text-base rounded-2xl flex items-center justify-center gap-3 active:scale-[0.98] transition-all shadow-lg shadow-primary/30 disabled:opacity-60"
          >
            {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Unlock className="h-5 w-5" />}
            {operator ? "Abrir caixa" : "Selecione o operador"}
          </button>
          <p className="text-xs text-center text-muted-foreground -mt-2">
            {guard.invalid
              ? `Troco acima do máximo de ${formatBRL(MAX_OPENING_AMOUNT)}: corrija o valor para abrir o caixa.`
              : operator && !countedConfirmed
              ? "Confirme o troco contado acima para liberar a abertura."
              : operator && guard.needsManagerPin && !extraConfirmed
                ? "Confirme o valor alto acima para liberar a abertura."
                : needsManagerForOpening
                  ? "Valor alto: abrir pede o PIN de um gerente."
                  : "Abra o caixa para começar a vender."}
          </p>

          {onViewReports && (
            <>
              <div className="flex items-center gap-3">
                <div className="flex-1 h-px bg-border" />
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">ou</span>
                <div className="flex-1 h-px bg-border" />
              </div>
              <button
                type="button"
                onClick={onViewReports}
                className="w-full h-14 bg-card border border-border hover:border-primary/40 hover:bg-muted/40 text-foreground font-black text-sm rounded-2xl flex items-center justify-center gap-3 active:scale-[0.98] transition-all"
              >
                <BarChart3 className="h-5 w-5 text-primary" />
                Ver relatórios
              </button>
              <p className="text-xs text-center text-muted-foreground -mt-2">
                Consultar vendas anteriores sem abrir o caixa
              </p>
            </>
          )}

          {(onViewProducts || onViewStock || onViewFinance) && (
            <div className="grid grid-cols-3 gap-2">
              {onViewProducts && (
                <button type="button" onClick={onViewProducts} className="h-12 bg-card border border-border hover:border-primary/40 text-foreground font-black text-xs rounded-2xl active:scale-[0.98] transition-all">
                  Produtos
                </button>
              )}
              {onViewStock && (
                <button type="button" onClick={onViewStock} className="h-12 bg-card border border-border hover:border-primary/40 text-foreground font-black text-xs rounded-2xl active:scale-[0.98] transition-all">
                  Estoque
                </button>
              )}
              {onViewFinance && (
                <button type="button" onClick={onViewFinance} className="h-12 bg-card border border-border hover:border-primary/40 text-foreground font-black text-xs rounded-2xl active:scale-[0.98] transition-all">
                  Financeiro
                </button>
              )}
            </div>
          )}

          {onViewSettings && (
            <button
              type="button"
              onClick={onViewSettings}
              className="w-full h-12 bg-card border border-border hover:border-primary/40 hover:bg-muted/40 text-foreground font-black text-xs rounded-2xl flex items-center justify-center gap-2 active:scale-[0.98] transition-all"
            >
              <Settings className="h-4 w-4 text-primary" />
              Configurações da loja
            </button>
          )}

          {onViewPlan && (
            <button
              type="button"
              onClick={onViewPlan}
              className="w-full h-14 bg-card border border-border hover:border-primary/40 hover:bg-muted/40 text-foreground font-black text-sm rounded-2xl flex items-center justify-center gap-3 active:scale-[0.98] transition-all"
            >
              <CreditCard className="h-5 w-5 text-primary" />
              Meu Plano & Mensalidades
            </button>
          )}

          {showSignOut && (
            <SignOutConfirm redirectTo="/portal-parceiro">
              <button
                type="button"
                className="w-full h-14 bg-card border border-border hover:border-destructive/40 hover:bg-destructive/5 text-foreground font-black text-sm rounded-2xl flex items-center justify-center gap-3 active:scale-[0.98] transition-all"
              >
                <LogOut className="h-5 w-5 text-destructive" />
                Sair da conta
              </button>
            </SignOutConfirm>
          )}
        </form>
      </div>

      {editingOp && (
        <div className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-card rounded-3xl border border-border shadow-2xl overflow-hidden">
            <div className="h-12 border-b border-border flex items-center justify-between px-4">
              <p className="text-sm font-black">Editar operador</p>
              <button onClick={() => setEditingOp(null)} className="p-1 rounded hover:bg-muted" aria-label="Fechar">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="space-y-2">
                <label className="text-xs font-bold uppercase text-muted-foreground">Nome</label>
                <input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="Ex: Maria"
                  className="w-full px-3 py-3 bg-muted/40 rounded-xl text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
              <div className="space-y-2">
                <label className="text-xs font-bold uppercase text-muted-foreground">Cargo</label>
                <div className="grid grid-cols-2 gap-2">
                  {([["operador", "Operador"], ["gerente", "Gerente"]] as const).map(([r, label]) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setEditRole(r)}
                      className={`h-11 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 border transition-colors ${
                        editRole === r
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-muted/40 text-muted-foreground border-border hover:bg-muted"
                      }`}
                    >
                      {r === "gerente" && <Shield className="h-3.5 w-3.5" />}
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  O PIN não muda aqui — para trocar o PIN, use a aba Operadores.
                  Salvar pede o PIN de um gerente e fica registrado na Auditoria.
                </p>
              </div>
              <button
                onClick={saveEdit}
                disabled={savingEdit}
                className="w-full h-12 bg-primary text-primary-foreground rounded-xl font-black flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {savingEdit ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                Salvar
              </button>
            </div>
          </div>
        </div>
      )}

      {storeId && (
        <PdvOperatorLoginDialog
          open={pinOpen}
          storeId={storeId}
          onClose={() => setPinOpen(false)}
          onLogin={(op) => { setOperator(op); setPinOpen(false); }}
        />
      )}

      {/* Item 2: PIN de gerente ANTES de abrir a edição pelo lápis.
          O PIN abre também a sessão curta de gerente (item 6). */}
      {storeId && pendingEditOp && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          onClose={() => setPendingEditOp(null)}
          onLogin={(mgr) => {
            startManagerSession({ id: mgr.id, name: mgr.name });
            const op = pendingEditOp;
            setPendingEditOp(null);
            openEdit(op);
          }}
          requiredRole="gerente"
          title="Autorização do gerente"
        />
      )}

      {/* Item 2: PIN fresco de gerente AO SALVAR, com auditoria. */}
      {storeId && saveGateOpen && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          onClose={() => setSaveGateOpen(false)}
          onLogin={(mgr, pin) => {
            setSaveGateOpen(false);
            if (!pin) return;
            startManagerSession({ id: mgr.id, name: mgr.name });
            void doSaveEdit({ id: mgr.id, name: mgr.name }, pin);
          }}
          requiredRole="gerente"
          title="Gerente: confirmar e salvar"
        />
      )}

      {/* Item 3: PIN do gerente para abrir com troco muito alto /
          muito acima do último fechamento. O PIN vai ao servidor
          (pdv_open_session reverifica) e o autorizador entra na
          Auditoria da abertura. */}
      {storeId && openingGateOpen && (
        <PdvOperatorLoginDialog
          open
          storeId={storeId}
          onClose={() => setOpeningGateOpen(false)}
          onLogin={(mgr, pin) => {
            setOpeningGateOpen(false);
            if (!pin) return;
            onOpen({ managerPin: pin, manager: { id: mgr.id, name: mgr.name } });
          }}
          requiredRole="gerente"
          title="Gerente: autorizar abertura"
        />
      )}
    </div>
  );
};
