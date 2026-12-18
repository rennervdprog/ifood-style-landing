/**
 * Pluralização pt-BR para contagens exibidas ("1 pedido", "2 pedidos").
 *
 * Uso: plural(count, "pedido") → "1 pedido" / "0 pedidos" / "2 pedidos".
 * Para frases com adjetivo, passe as duas formas inteiras:
 * plural(count, "pedido válido", "pedidos válidos").
 */
export function plural(count: number, singular: string, pluralForm?: string): string {
  const word = count === 1 ? singular : (pluralForm ?? `${singular}s`);
  return `${count} ${word}`;
}

/** Só a palavra (sem o número), para frases como "falta 1 dia" / "faltam 2 dias". */
export function pluralWord(count: number, singular: string, pluralForm?: string): string {
  return count === 1 ? singular : (pluralForm ?? `${singular}s`);
}
