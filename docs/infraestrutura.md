# Infraestrutura — registro consultável

Documento interno de referência (auditoria pública de 15/12/2026, item 4A).
Sem segredos: nenhum token, senha ou chave fica neste arquivo.
Atualizar a cada mudança de provedor, plano, vencimento ou estado.

## Banco de dados (Supabase)

- **Provedor:** Supabase (Postgres + Auth + Storage + Edge Functions).
- **Plano da organização:** Free.
- **Estado em 15/12/2026:** projeto **pausado desde 03/12/2026** por fatura
  em aberto de **US$ 11,67**. Decisão do Renner em 04/12/2026: não pagar
  agora; o banco fica pausado até haver retorno. Não insistir no pagamento.
- **Impacto enquanto pausado:** site abre, mas tudo que depende de banco
  (login, painel, PDV ao vivo, vitrines, blog, cadastro) não conclui. O
  front deve mostrar estado de erro/vazio com "tentar de novo", nunca
  spinner infinito (consertos da auditoria de 15/12/2026).
- **Caminho de reativação (quando o Renner decidir):** pagar as faturas
  abertas no painel de billing da organização e despausar o projeto
  manualmente, sem reativar plano pago. Depois de despausar, conferir:
  tamanho do banco (limite do Free: 500 MB), `pg_cron` ativo, instâncias
  de WhatsApp/Evolution, e reativar os alarmes pausados (abaixo). Projeto
  Free sem uso pode ser pausado de novo após 7 dias.
- **Vencimento:** não há vencimento recorrente ativo no Free; a pendência
  é a fatura em aberto acima. Ao assinar qualquer plano pago, registrar
  aqui provedor, plano, valor e data de vencimento.

## Hospedagem do site

- **Provedor:** Vercel (plano gratuito). Produção sai da branch
  `production`; `main` é integração. Deploy confirmado pelo status
  "Vercel" no commit, não pelo check de comentários de preview.
- **Domínio:** itasuper.com.br (apex redireciona para www).

## WhatsApp (Evolution)

- Instância própria em VPS (Locaweb), **fora do ar desde o início de
  dezembro/2026** por fatura vencida; decisão do Renner de não pagar
  agora. Sem ela, avisos de status por WhatsApp e auto-resposta com link
  do cardápio não funcionam. Ao voltar, reparear as instâncias por QR.

## Backups conhecidos

- Backup pré-pausa do banco confirmado antes da pausa de 03/12/2026.
- No plano Free não há backup automático contínuo: **procedimento ao
  reativar** — exportar dump completo (schema + dados) logo após
  despausar e guardar fora do provedor; depois definir rotina periódica
  (ex.: semanal) com destino e retenção registrados aqui. Exportação
  executável depende do banco voltar; nada a rodar enquanto pausado.
- Documentos legais versionados vivem no repo (`src/content/legal/`).

## Alarmes existentes (pausados)

Pausados em 04/12/2026 a pedido do Renner, por causa da pausa do banco.
**Reativar os dois quando o banco voltar:**

1. `whatsapp-health-alert` — saúde das instâncias de WhatsApp.
2. Alarme diário de falhas de pagamentos.

## Desenho do monitoramento de saúde do banco (não ativado)

Objetivo: nunca mais degradar em silêncio. Desenho para ativar com a
palavra do Renner, junto da reativação:

- **O que checar:** uma consulta mínima e barata ao banco (leitura de
  uma linha pública) + saúde do Auth, de fora para dentro, como um
  visitante. Falha = HTTP de erro, timeout ou resposta vazia inesperada.
- **Frequência:** a cada 15 minutos; alerta só após 2 falhas seguidas
  (evita alarme por oscilação de rede).
- **Canal:** mensagem direta ao Renner (mesmo canal dos alarmes
  existentes), com hora da primeira falha e link do painel do provedor.
  Recuperação também avisa, uma vez.
- **Visitante:** com o banco fora, páginas públicas mostram estado de
  erro claro com "tentar de novo" (já é a regra do front); página de
  manutenção completa só se a falha passar de algumas horas e com
  decisão do Renner, porque ela esconde também o que funciona sem banco
  (home do PDV, planos, cadastro informativo).
- **Registro:** toda queda e volta anotada neste documento com data,
  causa e duração.
