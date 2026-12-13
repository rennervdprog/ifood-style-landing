# Operadores — quem trata dados pessoais pelo ItaSuper (item 20)

**Data de criação:** 23/11/2026 (auditoria de 40 itens, item 20)
**Última atualização:** 13/12/2026
**Status geral: 🟡 DOCUMENTOS PÚBLICOS BAIXADOS E GUARDADOS — faltam aceites e condições de plano (ver pendências).**

> **LEIA PRIMEIRO:** em 13/12/2026 foram coletados os documentos
> públicos de tratamento de dados dos 12 operadores abaixo (somente
> documentos públicos; nenhum login foi feito e nenhum contrato foi
> aceito). As cópias coletadas, com URL oficial, data de coleta e
> versão, estão arquivadas fora do repositório, na pasta de trabalho
> do agente (`~/workspace/dpas/`, índice `INDICE.md`). Esta tabela
> registra o documento de cada operador, o link oficial e o status.
> O que continua pendente não é mais "baixar": são os **aceites dentro
> dos painéis** e as **condições de plano** listados na seção
> "Pendências de clique/decisão do Renner". Enquanto essas pendências
> existirem, os itens B4/C13 de `docs/conformidade-lgpd.md` seguem
> parciais — a declaração de SCCs da política agora tem os documentos
> guardados, mas nem todo operador está coberto no plano atual.

## Tabela de operadores

| Operador | O que trata | DPA / termos | Link | Data | Status |
|---|---|---|---|---|---|
| Supabase (hospedagem, banco de dados, autenticação, arquivos, edge functions) | Dados de contas, lojas, pedidos, endereços, mensagens e arquivos; autenticação (GoTrue) | Data Processing Addendum (página oficial, sem versão/data exibida) | https://supabase.com/legal/customer-resources/data-processing-addendum | Coletado 13/12/2026 | ✅ baixado |
| Vercel (hospedagem do site/painel) | Dados de navegação e logs de acesso ao site e ao painel | Data Processing Addendum (atualizado 17/03/2026; vigência 31/03/2026) | https://vercel.com/legal/dpa | Coletado 13/12/2026 | 🟡 baixado — DPA só cobre planos Enterprise e Pro; conta Hobby não é coberta |
| Asaas (pagamentos) | Dados de cobrança, subcontas, transações, repasses e estornos | Anexo I – Acordo de Processamento de Dados Pessoais (artigo criado 12/01/2026, atualizado 11/12/2026) | https://central.ajuda.asaas.com/hc/pt-br/articles/45368580595739-Anexo-I-Acordo-de-Processamento-de-Dados-Pessoais | Coletado 13/12/2026 | ✅ baixado (DPA público) |
| Woovi (pagamentos — Pix) | Dados de cobrança Pix, transações e conciliação | Sem DPA separado localizado; Termos de Uso + Política de Privacidade (privacidade atualizada 14/04/2025) | https://woovi.com/en/terms/ · https://woovi.com/politicas/privacidade/ | Coletado 13/12/2026 | 🟡 termos+privacidade guardados; DPA formal só via solicitação ao suporte/comercial |
| Mercado Pago (pagamentos, conforme o fluxo habilitado) | Dados de cobrança e transação quando o fluxo estiver habilitado | Sem DPA separado localizado; Declaração de Privacidade (24/07/2026) + Termos e Condições | https://www.mercadopago.com.br/privacidade/declaracao-privacidade · https://www.mercadopago.com.br/ajuda/termos-e-condicoes_299 | Coletado 13/12/2026 | 🟡 privacidade guardada; texto dos Termos não extraível na coleta (página via JavaScript) — arquivar abrindo a URL num navegador; DPA formal só via solicitação |
| AbacatePay (pagamentos, conforme o fluxo habilitado) | Dados de cobrança e transação quando o fluxo estiver habilitado | Sem DPA separado localizado; Termos + Privacidade em documento único (atualizado 29/10/2026) | https://www.abacatepay.com/termos | Coletado 13/12/2026 | 🟡 termos+privacidade guardados; DPA formal só via solicitação ao suporte/comercial |
| Firebase / Google (notificações, analytics, mapas) | Tokens de push, eventos de uso do aplicativo (só com consentimento de analytics), dados de mapas | Firebase Data Processing Terms (21/08/2024) + Cloud Data Processing Addendum (11/12/2026) | https://firebase.google.com/terms/data-processing-terms · https://cloud.google.com/terms/data-processing-terms | Coletado 13/12/2026 | ✅ baixado — aceite click-through só se o acordo Google Cloud não incorporar o Cloud DPA por referência (ver pendências) |
| OneSignal (notificações) | Tokens e identificadores para envio de push, quando habilitado | Data Processing Addendum (atualizado 09/12/2026) | https://onesignal.com/dpa | Coletado 13/12/2026 | ✅ baixado — aplica-se por incorporação nos termos, sem assinatura separada |
| Sentry (diagnóstico de erros) | Relatos de erro do aplicativo e do site, com redação de dados sensíveis a implementar (item 32) | Data Processing Addendum v5.1.0 (29/05/2024) | https://sentry.io/legal/dpa/ | Coletado 13/12/2026 | 🟡 baixado + exige aceite formal no painel (ver pendências) |
| OpenStreetMap / Nominatim (geocodificação e mapas) | Endereços enviados para conversão em coordenadas e cálculo de cobertura | Política de uso do servidor público Nominatim (sem versão/data; máx. 1 req/s, User-Agent identificado, atribuição, cache, sem enviar dados pessoais) | https://operations.osmfoundation.org/policies/nominatim/ | Coletado 13/12/2026 | ✅ baixado — sem DPA separado; é política de uso de serviço público |
| WhatsApp / Evolution API (mensageria) | Mensagens transacionais e de suporte, quando a funcionalidade estiver habilitada (instância própria) | — | — | Verificado 13/12/2026 | ✅ instância própria: Evolution API é open source auto-hospedada, sem DPA de fornecedor; valem os termos do WhatsApp/Meta para o número conectado |
| Lovable / Google Gemini (Sales Coach — IA) | Conteúdo inserido voluntariamente pelo usuário no Sales Coach, exclusivamente para retornar a sugestão solicitada | Lovable DPA assinado (17/11/2025, PDF público) + Gemini API Additional Terms (vigência 23/03/2026) + Google Processor DPA v10 (07/05/2026) | https://lovable.dev/documents/Lovable_DPA_17Nov2025_Signed.pdf · https://ai.google.dev/gemini-api/terms · https://business.safety.google/processorterms/ | Coletado 13/12/2026 | 🟡 baixado, com condição de plano: Lovable DPA só Business/Enterprise; Gemini DPA só Paid Services (ver pendências) |

**Fonte da lista:** Política de Privacidade v6.8, §5 (destinatários) e
§10 (transferência internacional — Supabase, Vercel, Google/Firebase e
Lovable/Gemini, EUA, com cláusulas contratuais padrão).

## Pendências de clique/decisão do Renner

1. **Sentry — aceite formal no painel.** O texto do DPA já está
   guardado, mas o aceite é eletrônico dentro da conta:
   **Organization Settings > Legal & Compliance** (revisar ou aceitar
   como pessoa autorizada pela organização). Referência:
   https://docs.sentry.io/security-legal-pii/security/terms/
2. **Firebase/Google Cloud — conferir incorporação do Cloud DPA.** Os
   termos já estão guardados e vigentes por incorporação ao acordo. O
   aceite click-through só é necessário se o acordo Google Cloud da
   conta não incorporar o Cloud Data Processing Addendum por
   referência. Caminho oficial: Google Cloud Console → **IAM & Admin**
   → selecionar um projeto → seção "Cloud Data Processing Addendum" →
   **Review and Accept** → **I Accept** (basta um projeto).
   Referência: https://support.google.com/cloud/answer/6329727
3. **Lovable — DPA só nos planos Business e Enterprise.** Free/Pro não
   incluem DPA. Para ter cobertura: upgrade do workspace em
   **Workspace settings → Plans & credit usage**. Enterprise pode
   pedir DPA customizado ao account team; DPO: dpo@lovable.dev.
4. **Google Gemini — DPA só nos Paid Services.** Com billing ativo no
   Cloud Project, prompts/respostas são processados conforme o Google
   Processor DPA v10. Nos Unpaid Services não há DPA (o Google usa o
   conteúdo para melhorar produtos, com revisão humana, e os termos
   mandam não enviar dado pessoal/sensível). Se o ItaSuper usa Gemini
   sem billing, não há cobertura de DPA para o Sales Coach.
5. **Vercel — DPA só Enterprise e Pro.** Conta Hobby não é coberta
   pelo DPA baixado. Se a conta do ItaSuper é Hobby, a cobertura
   depende de upgrade para Pro.
6. **Mercado Pago — texto dos Termos.** A página oficial é renderizada
   via JavaScript e o texto integral não pôde ser extraído na coleta
   de 13/12/2026. Para arquivar o texto, abrir
   https://www.mercadopago.com.br/ajuda/termos-e-condicoes_299 num
   navegador comum (página pública, sem login) e salvar/imprimir.
7. **Woovi, Mercado Pago e AbacatePay — sem DPA separado localizado.**
   Só foram encontrados Termos de Uso e Política de Privacidade
   públicos (guardados). Se quiser um DPA formal com esses
   provedores, é solicitação ao suporte/comercial de cada um.

## Observações da coleta (13/12/2026)

- Nenhum dos 12 operadores ofereceu o DPA em PDF público, exceto a
  Lovable (PDF 1.6 verificado). Os demais documentos são páginas HTML
  públicas salvas com URL oficial, data de coleta e versão no topo.
- Supabase: um espelho encontrado na busca exibia "Version 1 —
  August 1, 2026", mas o texto da página oficial atual difere e não
  traz versão/data; a versão do espelho não foi registrada como
  vigente.
- Asaas: o texto foi obtido pela API pública da Central de Ajuda
  (Zendesk) do mesmo artigo oficial, porque o acesso direto retornou
  página de desafio; conferido contra a página aberta.
- Lovable: a página HTML do DPA diverge do PDF assinado (data, DPO e
  endereço); vale o PDF, divergência registrada na cópia guardada.

## Se algum fornecedor não tiver DPA

Registrar a lacuna nesta tabela (coluna Status) e decidir se o
fornecedor é mantido. Não apagar a linha — a lacuna documentada vale
mais que o silêncio. (Aplicado em 13/12/2026 a Woovi, Mercado Pago e
AbacatePay: sem DPA separado localizado, termos e privacidade
guardados, DPA formal só via solicitação.)

## Nota — criptografia em repouso (item 3)

O repouso dos dados é a **criptografia gerenciada do Supabase**
(criptografia do disco/banco feita pela plataforma; não há
criptografia em nível de coluna no código hoje). Isso fecha o item 3
para o porte atual. A criptografia em nível de coluna com `pgcrypto`
para `profiles.document` e `profiles.pix_key` é opcional, de esforço
grande e com risco de migração — só com a palavra do Renner.

## Nota — backups (item 31)

Backup e PITR do Supabase Pro só se confirmam no painel
(Database → Backups). **Não confirmado até 23/11/2026** — é passo do
Renner no painel. Anotar aqui a data da confirmação e do teste de
restore quando forem feitos (o restore é feito num projeto de teste,
nunca por cima do banco vivo).
