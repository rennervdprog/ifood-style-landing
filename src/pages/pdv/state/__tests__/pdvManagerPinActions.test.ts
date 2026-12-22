import { describe, expect, it } from "vitest";
import {
  managerPinProfileOf,
  managerPinRequired,
  parseManagerPinConfig,
  RECOMMENDED_MANAGER_PIN,
} from "@/pages/pdv/state/pdvManagerPinActions";

describe("aba do gerente — configuração de PIN", () => {
  it("loja nova (sem settings) nasce no Recomendado", () => {
    const config = parseManagerPinConfig(null);
    expect(config).toEqual(RECOMMENDED_MANAGER_PIN);
    expect(config.sangria).toBe(true);
    expect(config.desconto_acima_limite).toBe(true);
    expect(config.cancelar_venda).toBe(true);
    expect(config.reembolso).toBe(true);
    expect(config.criar_editar_produto).toBe(true);
    expect(config.ajustar_estoque).toBe(true);
    expect(config.suprimento).toBe(false);
    expect(config.fechar_com_diferenca).toBe(false);
    expect(config.recebido_alto).toBe(false);
    expect(config.vale_acima_limite).toBe(false);
    expect(config.trocar_segmento).toBe(false);
  });

  it("respeita o que a loja salvou e ignora lixo", () => {
    const settings = {
      pdv_manager_pin_actions: { sangria: false, suprimento: true, fechar_com_diferenca: "sim", desconhecida: true },
    };
    expect(managerPinRequired(settings, "sangria")).toBe(false);
    expect(managerPinRequired(settings, "suprimento")).toBe(true);
    // valor não-booleano volta ao Recomendado, nunca desliga no escuro
    expect(managerPinRequired(settings, "fechar_com_diferenca")).toBe(false);
    expect(managerPinRequired(settings, "cancelar_venda")).toBe(true);
  });

  it("reconhece os perfis prontos", () => {
    expect(managerPinProfileOf(parseManagerPinConfig(null))).toBe("recomendado");
    const all = Object.fromEntries(
      Object.keys(RECOMMENDED_MANAGER_PIN).map((k) => [k, true]),
    );
    expect(managerPinProfileOf(parseManagerPinConfig({ pdv_manager_pin_actions: all }))).toBe("funcionario");
  });
});
