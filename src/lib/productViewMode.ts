import { useCallback, useEffect, useState } from "react";

/** Seletor Lista | Cards (19/12/2026): padrão Lista nas duas telas,
 *  escolha lembrada por loja e por tela (Produtos ≠ venda). */
export type ProductViewMode = "lista" | "cards";
export type ProductViewScreen = "produtos" | "venda";

export function productViewStorageKey(screen: ProductViewScreen, storeId?: string | null): string {
  return `itasuper:product-view:${screen}:${storeId || "sem-loja"}`;
}

export function readProductViewMode(screen: ProductViewScreen, storeId?: string | null): ProductViewMode {
  try {
    const v = localStorage.getItem(productViewStorageKey(screen, storeId));
    return v === "cards" ? "cards" : "lista";
  } catch {
    return "lista";
  }
}

export function useProductViewMode(screen: ProductViewScreen, storeId?: string | null) {
  const [mode, setModeState] = useState<ProductViewMode>(() => readProductViewMode(screen, storeId));
  useEffect(() => {
    setModeState(readProductViewMode(screen, storeId));
  }, [screen, storeId]);
  const setMode = useCallback(
    (next: ProductViewMode) => {
      setModeState(next);
      try {
        localStorage.setItem(productViewStorageKey(screen, storeId), next);
      } catch {}
    },
    [screen, storeId],
  );
  return [mode, setMode] as const;
}
