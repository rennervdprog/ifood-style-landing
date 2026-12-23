/**
 * Detecta novo build publicado comparando o BUILD_ID embutido no bundle
 * com o /version.json servido no domínio.
 *
 * O aviso "Nova versão disponível" SÓ aparece quando a versão nova já
 * foi baixada e instalada pelo Service Worker (estado "waiting") —
 * assim, tocar em "Atualizar" troca na hora e recarrega já na versão
 * nova. Enquanto a versão nova ainda está baixando (o precache tem
 * ~6 MB), o watcher espera em segundo plano, sem mostrar nada.
 *
 * Histórico do porquê (2026-11-07): o aviso aparecia segundos após o
 * deploy, com a versão nova ainda baixando; o clique esperava a
 * instalação por até 20 s e, ao estourar o prazo, a página recarregava
 * MESMO ASSIM — de volta na versão velha, com o aviso reaparecendo:
 * loop do "Atualizando…". Nunca recarregar sem o SW novo ter assumido.
 *
 * O aviso é persistente (não some sozinho) em todo o site. Em rotas
 * críticas (checkout, carrinho, PDV público, motoboy em rota) ele fica
 * guardado e só aparece ao sair da rota, para não atrapalhar
 * venda/atendimento. No PDV de balcão (/admin/pdv) a regra é por estado,
 * não por rota (19/12/2026): só guarda com venda em andamento — caixa
 * aberto e carrinho com itens. Caixa fechado ou carrinho vazio, aparece
 * na hora (ver pdvUpdateGate).
 *
 * Não roda em: dev, preview Lovable, iframe.
 */
import { BUILD_ID } from "@/lib/buildInfo";
import {
  applyServiceWorkerUpdate,
  ensureUpdateReady,
} from "@/lib/registerPWA";
import { Capacitor } from "@capacitor/core";
import { toast } from "sonner";
import {
  PDV_SALE_STATE_EVENT,
  isServiceWorkerUpdateApplied,
  shouldHoldUpdateToast,
  shouldRetryServiceWorkerUpdate,
  updateClickDecision,
} from "@/lib/pdvUpdateGate";

// Item 6 (23/12/2026): ciclo de 30s — o reteste aguardou 45s em
// tela não operacional e nenhum aviso apareceu (ciclo era 60s).
const POLL_MS = 30_000;

function isBlockedContext(): boolean {
  if (!import.meta.env.PROD) return true;
  if (typeof window === "undefined") return true;
  try {
    if (window.self !== window.top) return true;
  } catch {
    return true;
  }
  const host = window.location.hostname;
  if (host.startsWith("id-preview--") || host.startsWith("preview--")) return true;
  if (host.endsWith(".lovableproject.com")) return true;
  if (host.endsWith(".lovableproject-dev.com")) return true;
  return false;
}

// Guardado = não mostrar agora. Nas rotas críticas, até sair da rota;
// no PDV, só enquanto houver venda em andamento (pdvUpdateGate).
function shouldHoldToast(): boolean {
  return shouldHoldUpdateToast(window.location.pathname);
}

let started = false;
let pendingBuildId: string | null = null;

async function fetchRemoteBuildId(): Promise<string | null> {
  try {
    const url = `/version.json?t=${Date.now()}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.buildId === "string" ? data.buildId : null;
  } catch {
    return null;
  }
}

// Item 4 (resíduos 23h): a falha ao aplicar NÃO suprime mais o
// aviso pela sessão inteira (era o "tiro único": uma falha prendia
// o aparelho na versão antiga até fechar o app). Agora o clique
// tenta 1 retry e, persistindo, oferece "Recarregar agora"; o
// promptedForBuild só evita toast duplicado nesta página — depois
// de recarregar, se ainda estiver na versão antiga, avisa de novo.

// Ids estáveis: reapresentar o aviso substitui o anterior em vez de
// empilhar toasts iguais.
const UPDATE_TOAST_ID = "version-update-available";
const UPDATE_PROGRESS_TOAST_ID = "version-update-progress";
const UPDATE_FAILED_TOAST_ID = "version-update-failed";

let promptedForBuild: string | null = null;
let preparingBuild: string | null = null;

/**
 * Espera a versão nova ficar pronta (SW em "waiting") e SÓ ENTÃO
 * mostra o aviso. Se o download não completar (rede fora do ar etc.),
 * não mostra nada — o próximo ciclo tenta de novo.
 */
async function prepareAndPrompt(remoteId: string) {
  if (promptedForBuild === remoteId || preparingBuild === remoteId) return;
  preparingBuild = remoteId;
  let ready = false;
  try {
    ready = await ensureUpdateReady();
  } catch {
    ready = false;
  } finally {
    if (preparingBuild === remoteId) preparingBuild = null;
  }
  if (!ready) {
    console.info(
      `[VersionWatcher] Nova versão ${remoteId} detectada, mas o download não completou — novo ciclo tenta de novo.`,
    );
    return;
  }
  if (promptedForBuild === remoteId) return;
  promptedForBuild = remoteId;

  console.info(`[VersionWatcher] Versão pronta para instalar: ${BUILD_ID} → ${remoteId}`);
  // Reapresentação depois de falha/guardada substitui o aviso anterior.
  try {
    toast.dismiss(UPDATE_FAILED_TOAST_ID);
  } catch {}

  toast("Nova versão disponível", {
    id: UPDATE_TOAST_ID,
    description: "Toque em Atualizar para recarregar na versão nova.",
    duration: Infinity,
    action: {
      label: "Atualizar",
      onClick: async () => {
        // Item 4: re-checa o gate NO CLIQUE. Se uma venda começou
        // depois que o aviso apareceu, não recarrega no meio dela:
        // guarda o update e reapresenta quando a venda liberar
        // (flushPending ouve PDV_SALE_STATE_EVENT/popstate).
        if (updateClickDecision(window.location.pathname) === "hold") {
          pendingBuildId = remoteId;
          promptedForBuild = null;
          try {
            toast.dismiss(UPDATE_TOAST_ID);
          } catch {}
          toast("Atualização guardada", {
            id: UPDATE_FAILED_TOAST_ID,
            description:
              "Há uma venda em andamento. O aviso volta quando ela terminar.",
            duration: 6000,
          });
          return;
        }
        // A versão já está baixada e em espera: a troca é rápida.
        // O aviso de progresso é só o feedback do toque.
        toast("Atualizando para a nova versão…", {
          id: UPDATE_PROGRESS_TOAST_ID,
          description: "Pode levar alguns segundos. Não feche o app.",
          duration: Infinity,
        });
        let result = await applyServiceWorkerUpdate().catch(
          () => "no-registration" as const,
        );
        // Retry de 1 ciclo antes de desistir: espera a versão nova
        // ficar pronta de novo e tenta aplicar outra vez.
        if (shouldRetryServiceWorkerUpdate(result, 0)) {
          await ensureUpdateReady(15_000).catch(() => false);
          result = await applyServiceWorkerUpdate().catch(
            () => "no-registration" as const,
          );
        }
        if (isServiceWorkerUpdateApplied(result)) {
          try {
            window.location.reload();
          } catch {}
          return;
        }
        // Sem reload às cegas automático: recarregar sem o SW novo
        // ter assumido devolve a página na versão velha — o loop de
        // 2026-11-07. Mas a falha não suprime mais a sessão: o
        // lojista pode recarregar agora por escolha dele (o SW em
        // espera assume no reload) ou fechar e abrir o app.
        try {
          toast.dismiss(UPDATE_PROGRESS_TOAST_ID);
        } catch {}
        promptedForBuild = null;
        toast("A atualização não completou", {
          id: UPDATE_FAILED_TOAST_ID,
          description:
            "Toque em Recarregar agora para entrar na versão nova, ou feche o app por completo e abra de novo.",
          duration: Infinity,
          action: {
            label: "Recarregar agora",
            onClick: () => {
              try {
                window.location.reload();
              } catch {}
            },
          },
        });
      },
    },
  });
}

async function tick() {
  if (document.hidden) return;
  const remote = await fetchRemoteBuildId();
  if (!remote || remote === BUILD_ID) return;

  // Rota crítica ou venda em andamento no PDV: guarda pra avisar depois.
  if (shouldHoldToast()) {
    pendingBuildId = remote;
    return;
  }
  void prepareAndPrompt(remote);
}

export function initVersionWatcher() {
  if (started) return;
  if (isBlockedContext()) return;
  // Em Capacitor nativo (APK empacotado sem hot-reload) também roda,
  // pois o webview carrega o mesmo domínio de produção.
  if (Capacitor.isNativePlatform() && !navigator.onLine) return;
  started = true;

  // Primeiro tick após 3s (deixa a UI hidratar)
  setTimeout(tick, 3_000);
  setInterval(tick, POLL_MS);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) tick();
  });
  window.addEventListener("online", tick);

  // Se saiu de rota crítica (ou a venda do PDV terminou: carrinho
  // esvaziou/caixa fechou) e há update pendente, prepara e avisa.
  const flushPending = () => {
    if (pendingBuildId && !shouldHoldToast()) {
      const id = pendingBuildId;
      pendingBuildId = null;
      void prepareAndPrompt(id);
    }
  };
  window.addEventListener("popstate", flushPending);
  window.addEventListener(PDV_SALE_STATE_EVENT, flushPending);

  console.info(`[VersionWatcher] ✅ Started (buildId=${BUILD_ID})`);
}
