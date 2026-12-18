/**
 * Mensagem de erro segura para a falha do `register_as_lojista` no cadastro.
 *
 * F1 do E2E (18/12/2026): o 2º cadastro com o mesmo CPF/CNPJ batia no
 * índice único parcial `stores_cnpj_cpf_unique_idx` (stores.cnpj_cpf) e o
 * erro cru do Postgres (23505, "duplicate key value violates unique
 * constraint ...") chegava à tela — no PartnerOnboarding via
 * `toast.error(err.message)` e no CadastroLojista após 3 retries inúteis
 * com uma mensagem genérica de plano.
 *
 * A correção principal é no servidor (migration
 * 20261218131000_cadastro_documento_ja_cadastrado.sql): a RPC recusa o
 * documento que já tem loja em outra conta com a mensagem clara abaixo
 * (P0001), sem nome de índice/constraint e sem dado da outra conta.
 * Este mapeamento é a segunda camada, no mesmo padrão do
 * matrizSignupError: só passam as mensagens em português simples já
 * escritas pela RPC (verbatim da definição viva) e o 23505 legado do
 * índice do documento (front no ar antes da migration, ou corrida
 * entre a pré-checagem e a escrita) vira a mesma mensagem clara.
 * Todo o resto cai na mensagem genérica/de fallback: nada de detalhe
 * interno do banco nem erro de transporte em inglês na tela.
 */

// Mensagem final exibida ao lojista. Idêntica à levantada pela RPC na
// migration 20261218131000 — o teste trava essa paridade.
export const DOCUMENTO_JA_CADASTRADO_MESSAGE =
  "Este CPF/CNPJ já está cadastrado em outra conta. Entre com a conta que já usa esse documento ou cadastre a loja com outro CPF/CNPJ.";

export const LOJISTA_SIGNUP_GENERIC_ERROR =
  "Não foi possível concluir o cadastro. Tente novamente em alguns instantes.";

// Índice único parcial de stores.cnpj_cpf: a causa exata do F1. Só o
// 23505 DESTE índice vira a mensagem de documento; outro 23505 (ex.:
// slug) não é documento duplicado e cai na genérica.
const DOCUMENTO_UNIQUE_INDEX = "stores_cnpj_cpf_unique_idx";

// Mensagens úteis da RPC, verbatim da definição viva (18/12/2026).
// 'Sessao nao encontrada.' também existe na RPC, mas é curta/sem acento
// e não orienta o lojista — cai na genérica.
const KNOWN_LOJISTA_ERRORS = new Set([
  DOCUMENTO_JA_CADASTRADO_MESSAGE,
  "Plano indisponível para novos cadastros. Escolha Essencial ou Somente PDV.",
  "Muitas tentativas deste IP nas últimas 24h.",
  "Muitas tentativas deste dispositivo nas últimas 24h.",
  "WhatsApp não verificado. Confirme o código enviado antes de continuar.",
]);

type ErrorLike = { code?: unknown; message?: unknown } | null | undefined;

function errorMessage(error: unknown): string {
  const message = (error as ErrorLike)?.message;
  return typeof message === "string" ? message.trim() : "";
}

/**
 * true quando o erro é "documento já cadastrado": a mensagem clara da
 * RPC nova ou o 23505 legado do índice único do documento. É erro
 * definitivo — repetir a RPC não muda o resultado (sem retry).
 */
export function isDocumentoJaCadastradoError(error: unknown): boolean {
  const message = errorMessage(error);
  if (message === DOCUMENTO_JA_CADASTRADO_MESSAGE) return true;
  const code = (error as ErrorLike)?.code;
  return code === "23505" && message.includes(DOCUMENTO_UNIQUE_INDEX);
}

export function lojistaSignupErrorMessage(
  error: unknown,
  fallback: string = LOJISTA_SIGNUP_GENERIC_ERROR,
): string {
  if (isDocumentoJaCadastradoError(error)) return DOCUMENTO_JA_CADASTRADO_MESSAGE;
  const message = errorMessage(error);
  if (KNOWN_LOJISTA_ERRORS.has(message)) return message;
  return fallback;
}
