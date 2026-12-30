import { useEffect, useState, type ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Loader2, User, KeyRound, Plus, ArrowLeft, X, Delete, Shield } from "lucide-react";
import type { PdvOperator } from "@/hooks/usePdvOperator";
import { pdvErrorMessage } from "@/lib/pdvError";
import { logPdvAuditEvent } from "@/pages/pdv/auditLog";
import {
  operatorAdminErrorMessage,
  saveOperatorWithManagerPin,
  type OperatorAuthorizer,
} from "@/pages/pdv/operatorAdmin";

interface Op { id: string; name: string; active: boolean; role?: string }

interface Props {
  open: boolean;
  storeId: string;
  onClose: () => void;
  /**
   * Chamado após o PIN ser validado no servidor. O 2º argumento é o PIN
   * digitado, entregue só nesta chamada para que o chamador o revalide
   * no servidor dentro da ação autorizada (A3: fechamento; A2: sangria
   * via `pdv_record_movement`) — nunca é guardado em estado, storage
   * ou log. Chamadores que não precisam do PIN ignoram o 2º argumento.
   */
  onLogin: (op: PdvOperator, pin?: string) => void;
  /**
   * Se definido como 'gerente', a lista só mostra operadores com role='gerente'
   * e a validação usa `pdv_verify_manager_pin` (nega qualquer operador comum).
   * Usado para autorizar as ações de gerente (ex.: sangria/suprimento
   * quando a configuração da loja exige PIN).
   */
  requiredRole?: "gerente";
  /** Título alternativo (ex: "Autorização do gerente"). */
  title?: string;
  /** Conteúdo extra abaixo do cabeçalho (ex.: motivo do desconto na
   * mesma tela do PIN, P0 PR2). */
  extraContent?: ReactNode;
  /** Segura a confirmação (ex.: motivo ainda não escolhido) sem
   * verificar PIN à toa. */
  confirmBlocked?: boolean;
}

/**
 * Dialog de login por PIN do operador do PDV.
 * - Lista operadores ativos; ao selecionar, mostra teclado numérico.
 * - Se não há operadores, permite criar o primeiro inline (dono da loja).
 * - Nunca guarda o PIN em memória além do submit: o PIN verificado é
 *   devolvido ao chamador (2º arg de onLogin) só para ser reapresentado
 *   a uma RPC no mesmo gesto — nunca persistido em state ou storage.
 */

/* ── Fase 3: bloqueio após 5 PINs errados (15 min) ── */
const MAX_PIN_FAILS = 5;
const PIN_BLOCK_MS = 15 * 60 * 1000;
const failKey = (id: string) => `pdv_pin_fail_${id}`;

interface PinFailState { fails: number; blockedUntil: number | null }

function getPinFailState(id: string): PinFailState {
  try {
    const raw = localStorage.getItem(failKey(id));
    if (!raw) return { fails: 0, blockedUntil: null };
    return JSON.parse(raw) as PinFailState;
  } catch { return { fails: 0, blockedUntil: null }; }
}

function isPinBlocked(id: string): boolean {
  const s = getPinFailState(id);
  if (s.blockedUntil && Date.now() < s.blockedUntil) return true;
  if (s.blockedUntil && Date.now() >= s.blockedUntil) {
    try { localStorage.removeItem(failKey(id)); } catch {}
  }
  return false;
}

function recordPinFail(id: string): PinFailState {
  const s = getPinFailState(id);
  s.fails += 1;
  if (s.fails >= MAX_PIN_FAILS) s.blockedUntil = Date.now() + PIN_BLOCK_MS;
  try { localStorage.setItem(failKey(id), JSON.stringify(s)); } catch {}
  return s;
}

function clearPinFails(id: string) {
  try { localStorage.removeItem(failKey(id)); } catch {}
}

function blockMessage(retryAfterSeconds?: number): string {
  const min = retryAfterSeconds ? Math.max(1, Math.ceil(retryAfterSeconds / 60)) : 15;
  return `PIN bloqueado por ${min} minuto(s) após tentativas erradas. Tente novamente depois.`;
}

export function PdvOperatorLoginDialog({ open, storeId, onClose, onLogin, requiredRole, title, extraContent, confirmBlocked }: Props) {
  const [ops, setOps] = useState<Op[]>([]);
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState<"pick" | "pin" | "create" | "manager_gate">("pick");
  const [selected, setSelected] = useState<Op | null>(null);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPin, setNewPin] = useState("");
  const [newRole, setNewRole] = useState<"operador" | "gerente">("operador");
  const [managerPin, setManagerPin] = useState("");
  // Item 2: se o gate de gerente está abrindo o formulário de
  // cadastro ou confirmando o salvamento (PIN fresco ao salvar; o
  // autorizador vai direto para a RPC/auditoria, sem ficar em estado).
  const [managerGatePurpose, setManagerGatePurpose] =
    useState<"open_create" | "save_create">("open_create");
  // Correção pós-teste PR 3: confirmar sem motivo avisava nada —
  // o toque em Entrar morria no confirmBlocked em silêncio.
  const [blockedWarning, setBlockedWarning] = useState(false);
  useEffect(() => {
    if (!confirmBlocked) setBlockedWarning(false);
  }, [confirmBlocked]);
  const hasManager = ops.some((o) => o.role === "gerente");

  const load = async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase.rpc("pdv_list_operators" as any, { _store_id: storeId } as any);
      if (error) throw error;
      const all = ((data as any[]) || []).filter((o: any) => o.active) as Op[];
      // Bootstrap: sem gerente na loja, o primeiro cadastro e gerente
      // (a tela explica). Com gerente existente, nasce Operador comum.
      if (!all.some((o) => o.role === "gerente")) setNewRole("gerente");
      let list = all.filter((o) => o.role !== "garcom");
      if (requiredRole) list = list.filter((o) => o.role === requiredRole);
      setOps(list);
      if (list.length === 0) setStep(requiredRole ? "pick" : "create");
      else setStep("pick");
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao carregar operadores"));
    } finally { setLoading(false); }
  };

  useEffect(() => {
    // Item 6: novo operador nasce Operador comum. Gerente pre-selecionado
    // so no bootstrap (loja sem nenhum gerente), decidido no load().
    if (open) { setPin(""); setSelected(null); setNewName(""); setNewPin(""); setNewRole("operador"); setManagerPin(""); setManagerGatePurpose("open_create"); load(); }
  }, [open, storeId]);

  if (!open) return null;

  const requestCreate = () => {
    // Se já existe pelo menos um gerente, exigir PIN de gerente para autorizar
    // o cadastro de novos operadores. Se não há gerente ainda (bootstrap),
    // permite criar o primeiro livremente.
    if (hasManager) { setManagerPin(""); setManagerGatePurpose("open_create"); setStep("manager_gate"); }
    else { setStep("create"); }
  };

  const verifyManagerAndOpenCreate = async () => {
    if (managerPin.length < 4) { toast.error("PIN de 4 a 8 dígitos"); return; }
    // Fase 3: o gate de gerente também respeita o bloqueio (chave por loja).
    const mgrFailId = `manager_${storeId}`;
    if (isPinBlocked(mgrFailId)) { toast.error(blockMessage()); return; }
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc("pdv_verify_manager_pin" as any, { _store_id: storeId, _pin: managerPin } as any);
      if (error) throw error;
      const r = data as any;
      if (!r?.ok) {
        // Item 2: tentativa de PIN recusada entra na auditoria.
        void logPdvAuditEvent({
          storeId, eventType: "pin_recusado",
          detail: `PIN de gerente recusado (${title || "cadastro de operador"})`,
          reason: r?.error || "pin_mismatch",
        });
        // F7: trava no servidor — nao conta de novo no localStorage.
        if (r?.error === "pin_locked") { toast.error(blockMessage(r?.retry_after_seconds)); setManagerPin(""); return; }
        const st = recordPinFail(mgrFailId);
        if (st.blockedUntil && Date.now() < st.blockedUntil) {
          toast.error(blockMessage());
        } else {
          toast.error(r?.error === "not_manager" ? "PIN não pertence a um gerente" : "PIN incorreto");
        }
        setManagerPin(""); return;
      }
      clearPinFails(mgrFailId);
      const authorizer = {
        id: r.operator_id as string,
        name: (r.operator_name as string) || "Gerente",
      };
      const pinDigitado = managerPin;
      setManagerPin("");
      if (managerGatePurpose === "save_create") {
        // Item 2: PIN fresco ao salvar — cria agora, com esse PIN
        // reverificado no servidor e auditoria com o autorizador.
        await createOp(authorizer, pinDigitado);
      } else {
        setStep("create");
      }
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao validar PIN"));
    } finally { setBusy(false); }
  };

  const tryLogin = async () => {
    if (confirmBlocked) {
      setBlockedWarning(true);
      toast.error("Selecione o motivo para continuar");
      return;
    }
    if (!selected) return;
    if (pin.length < 4) { toast.error("PIN de 4 a 8 dígitos"); return; }
    // Fase 3: bloqueia após 5 PINs errados (15 min).
    if (isPinBlocked(selected.id)) { toast.error(blockMessage()); return; }
    setBusy(true);
    try {
      const rpc = requiredRole === "gerente" ? "pdv_verify_manager_pin" : "pdv_verify_operator_pin";
      // Operador escolhido antes do PIN: o servidor confere o PIN
      // só dele, então PIN repetido entre operadores não confunde.
      const args = requiredRole === "gerente"
        ? { _store_id: storeId, _pin: pin }
        : { _store_id: storeId, _pin: pin, _operator_id: selected.id };
      const { data, error } = await supabase.rpc(rpc as any, args as any);
      if (error) throw error;
      const r = data as any;
      if (!r?.ok) {
        // Item 2: tentativa de PIN recusada entra na auditoria.
        void logPdvAuditEvent({
          storeId, eventType: "pin_recusado",
          operatorId: selected.id, operatorName: selected.name,
          detail: `PIN recusado (${title || (requiredRole === "gerente" ? "autorização de gerente" : "login de operador")})`,
          reason: r?.error || "pin_mismatch",
        });
        // F7: trava no servidor — nao conta de novo no localStorage.
        if (r?.error === "pin_locked") { toast.error(blockMessage(r?.retry_after_seconds)); setPin(""); return; }
        // Fase 3: conta a tentativa errada; a partir da 5ª, bloqueia 15 min.
        const st = recordPinFail(selected.id);
        if (st.blockedUntil && Date.now() < st.blockedUntil) {
          toast.error(blockMessage());
        } else {
          const restantes = MAX_PIN_FAILS - st.fails;
          const msg = r?.error === "pin_mismatch" ? `PIN incorreto (${restantes} tentativa(s) restante(s))`
            : r?.error === "waiter_role" ? "PIN de garçom só entra pelo link do modo garçom"
            : r?.error === "not_manager" ? "PIN não pertence a um gerente"
            : "Falha no login";
          toast.error(msg);
        }
        setPin(""); return;
      }
      clearPinFails(selected.id);
      onLogin({
        id: r.operator_id,
        name: r.operator_name,
        loggedAt: Date.now(),
        // Item 1: o perfil vem do servidor; gate de gerente só aceita
        // gerente, então o fallback é seguro nos dois caminhos.
        role: r.role === "gerente" || requiredRole === "gerente" ? "gerente" : "operador",
      }, pin);
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao validar PIN"));
    } finally { setBusy(false); }
  };

  // Item 2: cadastrar operador pede PIN de gerente antes de abrir o
  // formulário (manager_gate) e de novo ao salvar. O botão Cadastrar
  // só valida e volta ao gate; quem cria é createOp, chamado de lá
  // com o PIN fresco. Bootstrap sem gerente cria direto (não há PIN
  // de gerente para pedir) e a auditoria registra sem autorizador.
  const requestSaveCreate = () => {
    if (newName.trim().length < 2) { toast.error("Nome muito curto"); return; }
    if (!/^[0-9]{4,8}$/.test(newPin)) { toast.error("PIN deve ter 4 a 8 dígitos"); return; }
    if (!hasManager && newRole !== "gerente") {
      toast.error("Cadastre primeiro um gerente antes de criar operadores.");
      setNewRole("gerente");
      return;
    }
    if (hasManager) {
      setManagerPin("");
      setManagerGatePurpose("save_create");
      setStep("manager_gate");
      return;
    }
    void createOp(null, null);
  };

  const createOp = async (
    authorizedBy: OperatorAuthorizer | null,
    managerPinDigitado: string | null,
  ) => {
    if (newName.trim().length < 2) { toast.error("Nome muito curto"); return; }
    if (!/^[0-9]{4,8}$/.test(newPin)) { toast.error("PIN deve ter 4 a 8 dígitos"); return; }
    // Regra: se ainda não existe nenhum gerente, o primeiro operador cadastrado
    // OBRIGATORIAMENTE precisa ser gerente. Isso garante que sempre haja alguém
    // com alçada para autorizar as ações protegidas e cadastrar operadores.
    if (!hasManager && newRole !== "gerente") {
      toast.error("Cadastre primeiro um gerente antes de criar operadores.");
      setNewRole("gerente");
      return;
    }
    setBusy(true);
    try {
      const result = await saveOperatorWithManagerPin({
        storeId,
        id: null,
        name: newName.trim(),
        pin: newPin,
        role: newRole,
        currentRole: null,
        operator: null,
        authorizedBy,
        managerPin: managerPinDigitado,
        detail: `${newName.trim()} (${newRole})`,
      });
      if (!result.ok) {
        toast.error(operatorAdminErrorMessage(result, "Erro ao cadastrar"));
        setStep("create");
        return;
      }
      toast.success("Operador cadastrado");
      setNewName(""); setNewPin(""); setNewRole("operador");
      await load();
    } catch (e: any) {
      toast.error(pdvErrorMessage(e, "Erro ao cadastrar"));
      setStep("create");
    } finally { setBusy(false); }
  };

  const pushDigit = (d: string) => setPin(p => (p.length >= 8 ? p : p + d));
  const popDigit = () => setPin(p => p.slice(0, -1));

  return (
    <div className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-card rounded-3xl border border-border shadow-2xl overflow-hidden">
        <div className="h-12 border-b border-border flex items-center justify-between px-4">
          <div className="flex items-center gap-2">
            {step === "pin" && (
              <button onClick={() => { setStep("pick"); setPin(""); }} className="p-1 rounded hover:bg-muted">
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <p className="text-sm font-black">
              {step === "create" ? "Cadastrar operador"
                : step === "pin" ? selected?.name
                : (title || (requiredRole === "gerente" ? "Autorização do gerente" : "Selecionar operador"))}
            </p>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-muted"><X className="h-4 w-4" /></button>
        </div>
        {extraContent && step !== "create" && (
          <div className="border-b border-border px-4 py-3">{extraContent}</div>
        )}
        {blockedWarning && confirmBlocked && (
          <p role="alert" className="border-b border-border px-4 py-2 text-sm font-bold text-destructive">
            Selecione o motivo para continuar
          </p>
        )}

        {loading ? (
          <div className="p-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
        ) : step === "create" ? (
          <div className="p-5 space-y-4">
            {!hasManager && (
              <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4 space-y-2">
                <div className="flex items-center gap-2">
                  <Shield className="h-4 w-4 text-primary" />
                  <p className="text-xs font-black uppercase text-primary">Passo 1 · Cadastre o gerente</p>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Antes de qualquer operador, é preciso ter <b>ao menos um gerente</b>.
                  O gerente autoriza as ações protegidas da loja (como a sangria, conforme a configuração de PIN) e libera o cadastro de novos operadores.
                  Depois de criado, você poderá adicionar operadores comuns normalmente.
                </p>
              </div>
            )}
            <div className="space-y-2">
              <label className="text-xs font-bold uppercase text-muted-foreground">Nome</label>
              <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Ex: Silvia"
                className="w-full px-3 py-3 bg-muted/40 rounded-xl text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary/40" />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-bold uppercase text-muted-foreground">PIN (4-8 dígitos)</label>
              <input value={newPin} onChange={e => setNewPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                type="password" inputMode="numeric" placeholder="••••"
                className="w-full px-3 py-3 bg-muted/40 rounded-xl text-center tracking-[0.5em] text-lg font-black focus:outline-none focus:ring-2 focus:ring-primary/40" />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-bold uppercase text-muted-foreground">Perfil</label>
              <div className="grid grid-cols-2 gap-2">
                {(["operador","gerente"] as const).map((r) => (
                  <button key={r} type="button"
                    onClick={() => { if (!hasManager && r === "operador") return; setNewRole(r); }}
                    disabled={!hasManager && r === "operador"}
                    className={`h-11 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                      newRole === r ? "bg-primary text-primary-foreground border-primary"
                                    : "bg-muted/40 text-muted-foreground border-border hover:bg-muted"
                    }`}>
                    {r === "gerente" && <Shield className="h-3.5 w-3.5" />}
                    {r === "operador" ? "Operador" : "Gerente"}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {hasManager
                  ? "Gerente autoriza as ações protegidas da loja, conforme a configuração de PIN."
                  : "O primeiro cadastro precisa ser um gerente. Você poderá criar operadores em seguida."}
              </p>
            </div>
            <button onClick={requestSaveCreate} disabled={busy}
              className="w-full h-12 bg-primary text-primary-foreground rounded-xl font-black flex items-center justify-center gap-2 disabled:opacity-60">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Cadastrar
            </button>
            {ops.length > 0 && (
              <button onClick={() => setStep("pick")} className="w-full text-xs text-muted-foreground hover:text-foreground">
                ← Voltar para lista
              </button>
            )}
          </div>
        ) : step === "pick" ? (
          <div className="p-4 space-y-2 max-h-[60vh] overflow-y-auto">
            {ops.length === 0 && requiredRole === "gerente" && (
              <div className="py-6 space-y-3">
                <p className="text-xs text-center text-muted-foreground">
                  Nenhum gerente cadastrado nesta loja. Cadastre o gerente agora para continuar.
                </p>
                <button
                  onClick={() => { setNewRole("gerente"); setStep("create"); }}
                  className="w-full h-11 bg-primary text-primary-foreground rounded-xl text-sm font-black flex items-center justify-center gap-2"
                >
                  <Shield className="h-4 w-4" /> Cadastrar gerente agora
                </button>
              </div>
            )}
            {ops.length === 0 && requiredRole !== "gerente" && (
              <p className="text-xs text-center text-muted-foreground py-6">
                Nenhum operador ativo.
              </p>
            )}
            {ops.map(o => (
              <button key={o.id} onClick={() => {
                if (isPinBlocked(o.id)) { toast.error(blockMessage()); return; }
                setSelected(o); setStep("pin"); setPin("");
              }}
                className="w-full flex items-center gap-3 p-3 rounded-xl bg-muted/30 hover:bg-muted/60 transition-colors text-left">
                <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                  {o.role === "gerente" ? <Shield className="h-4 w-4 text-primary" /> : <User className="h-4 w-4 text-primary" />}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-sm truncate">{o.name}</p>
                  {o.role === "gerente" && <p className="text-xs text-primary font-bold uppercase">Gerente</p>}
                </div>
                <KeyRound className="h-4 w-4 text-muted-foreground" />
              </button>
            ))}
            {!requiredRole && (
              <button onClick={requestCreate}
                className="w-full flex items-center justify-center gap-2 p-3 rounded-xl border border-dashed border-border/60 text-xs font-bold text-muted-foreground hover:text-foreground hover:border-primary/40">
                <Plus className="h-3.5 w-3.5" /> Adicionar operador
                {hasManager && <Shield className="h-3 w-3 ml-1 opacity-60" />}
              </button>
            )}
          </div>
        ) : step === "manager_gate" ? (
          <div className="p-5 space-y-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Shield className="h-4 w-4 text-primary" />
              {managerGatePurpose === "save_create"
                ? "PIN do gerente para confirmar o cadastro."
                : "Autorização do gerente para cadastrar novo operador."}
            </div>
            <input
              autoFocus
              type="password"
              value={managerPin}
              onChange={(e) => setManagerPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
              onKeyDown={(e) => { if (e.key === "Enter") verifyManagerAndOpenCreate(); }}
              inputMode="numeric" placeholder="PIN do gerente"
              className="w-full px-3 py-3 bg-muted/40 rounded-xl text-center tracking-[0.5em] text-lg font-black focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            <button onClick={verifyManagerAndOpenCreate} disabled={busy || managerPin.length < 4}
              className="w-full h-12 bg-primary text-primary-foreground rounded-xl font-black flex items-center justify-center gap-2 disabled:opacity-60">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} Autorizar
            </button>
            <button onClick={() => setStep(managerGatePurpose === "save_create" ? "create" : "pick")} className="w-full text-xs text-muted-foreground hover:text-foreground">
              ← Cancelar
            </button>
          </div>
        ) : (
          <div className="p-5 space-y-4">
            {/* Item 6: só os dígitos já digitados viram pontinho —
                nada de 8 espaços prometendo um PIN de 8 (o PIN tem
                de 4 a 8 dígitos; quem tem 6 via 2 pontinhos vazios
                como se faltasse digitar). */}
            <div className="h-16 flex items-center justify-center gap-2" aria-label={`${pin.length} dígito(s) digitado(s)`}>
              {pin.length === 0 ? (
                <p className="text-sm font-semibold text-muted-foreground">
                  Digite seu PIN (4 a 8 dígitos)
                </p>
              ) : (
                Array.from({ length: pin.length }).map((_, i) => (
                  <div key={i} data-testid="pin-dot" className="w-3 h-3 rounded-full bg-primary" />
                ))
              )}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {["1","2","3","4","5","6","7","8","9"].map(d => (
                <button key={d} onClick={() => pushDigit(d)}
                  className="h-14 rounded-xl bg-muted/40 hover:bg-muted text-xl font-black active:scale-95 transition-transform">
                  {d}
                </button>
              ))}
              <button onClick={() => setPin("")}
                className="h-14 rounded-xl bg-muted/20 text-xs font-bold text-muted-foreground">LIMPAR</button>
              <button onClick={() => pushDigit("0")}
                className="h-14 rounded-xl bg-muted/40 hover:bg-muted text-xl font-black active:scale-95">0</button>
              <button onClick={popDigit}
                className="h-14 rounded-xl bg-muted/40 hover:bg-muted flex items-center justify-center">
                <Delete className="h-4 w-4" />
              </button>
            </div>
            <button onClick={tryLogin} disabled={busy || pin.length < 4}
              className="w-full h-12 bg-primary text-primary-foreground rounded-xl font-black flex items-center justify-center gap-2 disabled:opacity-60">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} Entrar
            </button>
          </div>
        )}
      </div>
    </div>
  );
}