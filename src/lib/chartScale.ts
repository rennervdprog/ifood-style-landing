/**
 * Teto do eixo Y de gráfico de barras — proporcional ao maior valor.
 *
 * Sem `domain` explícito, o eixo automático do Recharts pode cortar o
 * pico ou inflar a escala (barra de R$ 12 num eixo até R$ 100 some).
 * Aqui: 10% de folga sobre o maior dia, arredondado para cima num passo
 * legível (1/1,25/1,5/2/2,5/3/4/5/6/8/10 × potência de 10). Exemplos:
 * pico 978,98 → 1250; pico 350 → 400; pico 12 → 15; pico 5 → 6.
 * Sem venda (tudo zero), 100 — o gráfico nem renderiza sem dados, mas o
 * eixo nunca nasce com teto 0.
 */
export function computeBarChartYMax(values: number[]): number {
  const max = Math.max(0, ...values.map((v) => (Number.isFinite(v) ? v : 0)));
  if (max <= 0) return 100;
  const target = max * 1.1;
  if (target < 10) return Math.max(2, Math.ceil(target));
  const magnitude = Math.pow(10, Math.floor(Math.log10(target)));
  for (const step of [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
    const candidate = step * magnitude;
    if (candidate >= target) return candidate;
  }
  return 10 * magnitude;
}

/** Rótulo curto e legível do eixo Y: 0, 250, 500, 1k, 1,5k… */
export function formatAxisValue(v: number): string {
  if (v >= 1000) {
    const k = v / 1000;
    return `${Number.isInteger(k) ? k : k.toFixed(1).replace(".", ",")}k`;
  }
  return `${Math.round(v)}`;
}
