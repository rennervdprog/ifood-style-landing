/**
 * F1 do E2E (18/12/2026): mesmo CPF/CNPJ no 2º cadastro de lojista
 * mostrava erro cru de banco. Causa: índice único parcial
 * stores_cnpj_cpf_unique_idx em stores.cnpj_cpf (23505). A correção é
 * servidor (migration 20261218131000: pré-checagem + handler que só
 * traduz esse índice, mensagem clara P0001) + front (este mapeamento,
 * que também traduz o 23505 legado se o front subir antes da migration).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isDocumentoJaCadastradoError,
  lojistaSignupErrorMessage,
  DOCUMENTO_JA_CADASTRADO_MESSAGE,
  LOJISTA_SIGNUP_GENERIC_ERROR,
} from "../lojistaSignupError";

const RAW_23505 = {
  code: "23505",
  message:
    'duplicate key value violates unique constraint "stores_cnpj_cpf_unique_idx"',
  details: "Key (cnpj_cpf)=(12345678000199) already exists.",
};

describe("lojistaSignupErrorMessage — F1 documento já cadastrado", () => {
  it("mensagem clara da RPC nova passa verbatim", () => {
    expect(
      lojistaSignupErrorMessage({ code: "P0001", message: DOCUMENTO_JA_CADASTRADO_MESSAGE }),
    ).toBe(DOCUMENTO_JA_CADASTRADO_MESSAGE);
    expect(isDocumentoJaCadastradoError({ message: DOCUMENTO_JA_CADASTRADO_MESSAGE })).toBe(true);
  });

  it("23505 legado do índice do documento vira a mensagem clara, sem vazar o cru", () => {
    const shown = lojistaSignupErrorMessage(RAW_23505);
    expect(shown).toBe(DOCUMENTO_JA_CADASTRADO_MESSAGE);
    expect(shown).not.toContain("stores_cnpj_cpf_unique_idx");
    expect(shown).not.toContain("duplicate key");
    expect(shown).not.toContain("12345678000199");
    expect(isDocumentoJaCadastradoError(RAW_23505)).toBe(true);
  });

  it("23505 de outro índice NÃO é documento duplicado", () => {
    const slug = {
      code: "23505",
      message: 'duplicate key value violates unique constraint "stores_slug_key"',
    };
    expect(isDocumentoJaCadastradoError(slug)).toBe(false);
    expect(lojistaSignupErrorMessage(slug)).toBe(LOJISTA_SIGNUP_GENERIC_ERROR);
  });

  it("mensagem do índice sem code 23505 não dispara o mapeamento", () => {
    expect(
      isDocumentoJaCadastradoError({ message: RAW_23505.message }),
    ).toBe(false);
  });

  it("deixa passar as demais recusas claras da RPC, verbatim", () => {
    for (const message of [
      "Plano indisponível para novos cadastros. Escolha Essencial ou Somente PDV.",
      "Muitas tentativas deste IP nas últimas 24h.",
      "Muitas tentativas deste dispositivo nas últimas 24h.",
      "WhatsApp não verificado. Confirme o código enviado antes de continuar.",
    ]) {
      expect(lojistaSignupErrorMessage({ code: "P0001", message })).toBe(message);
    }
  });

  it("não vaza detalhe interno nem erro de transporte em inglês", () => {
    expect(
      lojistaSignupErrorMessage({
        code: "23502",
        message: 'null value in column "name" of relation "stores" violates not-null constraint',
      }),
    ).toBe(LOJISTA_SIGNUP_GENERIC_ERROR);
    expect(lojistaSignupErrorMessage({ message: "Failed to fetch" })).toBe(
      LOJISTA_SIGNUP_GENERIC_ERROR,
    );
    expect(lojistaSignupErrorMessage({ message: "Sessao nao encontrada." })).toBe(
      LOJISTA_SIGNUP_GENERIC_ERROR,
    );
  });

  it("fallback da tela é respeitado para erro desconhecido", () => {
    expect(lojistaSignupErrorMessage({ message: "boom" }, "Erro ao cadastrar.")).toBe(
      "Erro ao cadastrar.",
    );
    expect(lojistaSignupErrorMessage(RAW_23505, "Erro ao cadastrar.")).toBe(
      DOCUMENTO_JA_CADASTRADO_MESSAGE,
    );
  });

  it("erro sem mensagem, vazio ou nulo cai na genérica", () => {
    expect(lojistaSignupErrorMessage({})).toBe(LOJISTA_SIGNUP_GENERIC_ERROR);
    expect(lojistaSignupErrorMessage({ message: "" })).toBe(LOJISTA_SIGNUP_GENERIC_ERROR);
    expect(lojistaSignupErrorMessage(null)).toBe(LOJISTA_SIGNUP_GENERIC_ERROR);
    expect(lojistaSignupErrorMessage(undefined)).toBe(LOJISTA_SIGNUP_GENERIC_ERROR);
    expect(isDocumentoJaCadastradoError(null)).toBe(false);
  });
});

describe("migration 20261218131000 — servidor recusa com mensagem clara", () => {
  const sql = readFileSync(
    join(process.cwd(), "supabase", "migrations", "20261218131000_cadastro_documento_ja_cadastrado.sql"),
    "utf8",
  );
  const sqlCode = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

  it("redefine register_as_lojista com a MESMA assinatura", () => {
    expect(sqlCode).toContain("CREATE OR REPLACE FUNCTION public.register_as_lojista(");
    expect(sqlCode).toContain("_selected_plan text DEFAULT NULL::text");
    expect(sqlCode).toContain("_skip_otp_check boolean DEFAULT false");
  });

  it("a mensagem do servidor é idêntica à do front (paridade)", () => {
    const occurrences = sqlCode.split(DOCUMENTO_JA_CADASTRADO_MESSAGE).length - 1;
    // pré-checagem + handler de corrida
    expect(occurrences).toBe(2);
  });

  it("pré-checagem compara só dígitos e exclui a loja do próprio usuário", () => {
    expect(sqlCode).toContain("s.owner_id IS DISTINCT FROM _user_id");
    expect(sqlCode).toContain(
      "regexp_replace(coalesce(s.cnpj_cpf, ''), '\\D', '', 'g') = _document_digits",
    );
    // pré-checagem antes de escrever o profile
    expect(sqlCode.indexOf("IS DISTINCT FROM _user_id")).toBeLessThan(
      sqlCode.indexOf("INSERT INTO public.profiles"),
    );
  });

  it("handler de corrida traduz SÓ o índice do documento e relança o resto", () => {
    expect(sqlCode).toContain("WHEN unique_violation THEN");
    expect(sqlCode).toContain("GET STACKED DIAGNOSTICS _constraint_name = CONSTRAINT_NAME;");
    expect(sqlCode).toContain("IF _constraint_name = 'stores_cnpj_cpf_unique_idx' THEN");
    expect(sqlCode).toContain("    RAISE;\nEND;");
  });

  it("anti-abuso do trial e plano continuam na função (sem regressão)", () => {
    expect(sqlCode).toContain("_document_used_trial_before");
    expect(sqlCode).toContain("WHEN _document_used_trial_before THEN NULL");
    expect(sqlCode).toContain("INSERT INTO public.store_plans (");
    expect(sqlCode).toContain("_monthly_fee := 120.00");
  });

  it("permissões F8: PUBLIC revogado, anon do cadastro mantido", () => {
    expect(sqlCode).toContain("FROM PUBLIC;");
    expect(sqlCode).toContain("TO anon, authenticated, service_role;");
  });
});

describe("telas de cadastro — erro cru não vai para o toast", () => {
  const cadastro = readFileSync(
    join(process.cwd(), "src", "pages", "CadastroLojista.tsx"),
    "utf8",
  );
  const onboarding = readFileSync(
    join(process.cwd(), "src", "pages", "PartnerOnboarding.tsx"),
    "utf8",
  );

  it("CadastroLojista importa o mapeamento e não repete RPC em documento duplicado", () => {
    expect(cadastro).toContain(
      'import { isDocumentoJaCadastradoError, lojistaSignupErrorMessage } from "@/lib/lojistaSignupError";',
    );
    expect(cadastro).toContain("if (isDocumentoJaCadastradoError(rpcErr)) break;");
    expect(cadastro).toContain("lojistaSignupErrorMessage(");
    expect(cadastro).not.toContain('toast.error(err.message || "Erro ao cadastrar.")');
  });

  it("PartnerOnboarding importa o mapeamento e não mostra err.message cru", () => {
    expect(onboarding).toContain(
      'import { lojistaSignupErrorMessage } from "@/lib/lojistaSignupError";',
    );
    expect(onboarding).toContain(
      'toast.error(lojistaSignupErrorMessage(err, "Erro ao cadastrar."));',
    );
    expect(onboarding).not.toContain('toast.error(err.message || "Erro ao cadastrar.")');
  });
});
