// Detecção de "RPC ainda não existe no banco" (migration não
// aplicada). Usado pelos cards de Configurações que ganharam RPC
// própria (limite de desconto, teto de gaveta — migration
// 20261219190000): enquanto ela não é aplicada, o front salva pelo
// caminho direto antigo e AVISA que foi assim, em vez de quebrar ou
// fingir que a trava do servidor já vale. Qualquer outro erro (PIN
// recusado, sem permissão, rede) NÃO cai no fallback.

const RPC_MISSING =
  /could not find the function|function .* does not exist|PGRST202|schema cache/i;

export function isMissingRpcError(error: unknown): boolean {
  if (!error) return false;
  const e = error as { code?: string; message?: string };
  if (e.code === "PGRST202") return true;
  return RPC_MISSING.test(String(e.message ?? error));
}
