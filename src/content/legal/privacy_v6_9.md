# Política de Privacidade do ItaSuper

**Versão 6.9 — publicada em 19 de dezembro de 2026, vigente a partir de 18 de janeiro de 2027.** Para cadastros novos, vale desde o aceite no cadastro.

Controlador: **Renner Vinicius Dias (MEI), CNPJ 66.155.289/0001-26, Rua São Francisco, 635, Itatinga/SP**. O ItaSuper é agente de tratamento de pequeno
porte nos termos da Resolução CD/ANPD nº 2/2022 (microempreendedor
individual) e, por essa condição, não está obrigado a indicar
encarregado (DPO); disponibiliza canal de comunicação com o titular,
atendido por Renner Vinicius Dias: Itasupersuporte@gmail.com e WhatsApp +55 22 99279-6291.

## 1. Papéis: quem é controlador e quem é operador

| Fluxo | Papel do ItaSuper | Papel da loja |
|---|---|---|
| Conta do lojista, assinatura, suporte, antifraude do trial | Controlador | Titular/usuário |
| Produtos, estoque, vendas de balcão, operadores do PDV | Operador (trata por ordem da loja) | Controlador dos dados da operação dela |
| Cliente final da loja (cadastro, fiado, pedido futuro) | Operador, salvo conta própria do cliente no ItaSuper | Controlador da relação com o cliente dela |
| Motoboy da loja (cadastro, localização na entrega) | Operador da loja; controlador dos dados de conta dele na plataforma | Controlador da entrega |
| Marketing do ItaSuper para lojistas | Controlador | Destinatário |
| Lista de espera do delivery | Controlador | Titular/usuário |

A loja é responsável por ter base legal para os dados dos clientes e
operadores dela e por atender pedidos deles sobre esses dados; o ItaSuper
apoia tecnicamente quando a loja pede.

## 2. Dados tratados e base legal por finalidade

- **Conta e assinatura do lojista:** nome, e-mail, telefone, CPF/CNPJ,
  dados da loja, chave Pix de recebimento informada pela loja. Base:
  execução de contrato e obrigação legal/fiscal. O documento também é
  usado para impedir repetição do teste grátis (legítimo interesse
  antifraude, com registro mínimo).
- **Operação do PDV:** produtos, preços, custos (visíveis só à loja),
  estoque, vendas, caixa, operadores (nome e PIN guardado de forma
  protegida, nunca em texto aberto), auditoria de ações sensíveis. Base:
  execução de contrato com a loja.
- **Cliente final (delivery futuro e fiado):** nome, telefone, endereço,
  pedidos, observações (que podem citar alergia ou restrição — tratamos
  como dado sensível potencial: acesso restrito à loja do pedido, sem uso
  para perfilamento). Base: execução do pedido e legítimo interesse da
  loja; consentimento quando a lei exigir.
- **Motoboy:** nome, telefone, documento quando cadastrado, localização
  durante o período online/entrega. Base: execução do serviço de entrega
  e segurança.
- **Lista de espera e marketing:** contato informado por você. Base:
  consentimento, revogável a qualquer momento. Aceitar os Termos **não**
  é consentimento de marketing.
- **Logs e segurança:** data/hora, IP, dispositivo/navegador, eventos de
  aceite de documentos e de auditoria. Base: legítimo interesse em
  segurança e prova, e obrigação legal quando aplicável.

Não vendemos dados pessoais. Não usamos conversa ou pedido para treinar
modelo de IA sem base legal específica e aviso. Recurso de IA, quando
existir (ex.: sugestão assistida no painel), processa só o conteúdo que o
usuário enviar para aquela função, com intervenção humana possível e sem
compartilhar dado de uma loja com outra.

## 3. Localização

- Cliente: só com permissão do aparelho, para endereço e cobertura.
- Motoboy: localização coletada enquanto estiver online no aplicativo de
  entrega, para a loja e o cliente acompanharem a entrega, com
  notificação permanente visível no aparelho enquanto a coleta estiver
  ativa. Guardamos **uma única posição por motoboy**, sobrescrita a cada
  envio e **apagada ao ficar offline**; não mantemos histórico de trajeto.
  O motoboy controla a coleta ficando offline, revogando a permissão de
  localização no aparelho ou desinstalando o aplicativo.

## 4. WhatsApp e atendimento automatizado (futuro)

Quando o bot de WhatsApp do lojista lançar: mensagens, áudios e imagens
da conversa são tratados para montar e provar o pedido, com opt-out a
qualquer momento e transferência para humano a pedido; o prazo de
retenção das conversas será declarado na tela de contratação do recurso.
O número é do lojista e a conversa segue também as regras da
Meta/WhatsApp. A lista de espera do delivery hoje é um link de WhatsApp:
quem entra nela conversa pelo WhatsApp, e esse dado fica no
WhatsApp/Meta, fora do banco do ItaSuper.

## 5. Subprocessadores

Usamos fornecedores para operar o serviço. Lista atualizável nesta página,
com finalidade e região quando conhecida:

- **Supabase** — banco de dados, autenticação, arquivos e funções.
- **Vercel** — hospedagem do site e do painel, e medição de uso/velocidade
  só com consentimento de analytics.
- **Woovi** — cobrança Pix da mensalidade (e repasses quando o delivery
  lançar). **Asaas** e **Efi Bank** podem ser usados como provedores de
  pagamento de reserva, conforme o fluxo habilitado.
- **Meta/WhatsApp** e **Z-API** — mensageria, quando o recurso estiver
  habilitado para a loja.
- **Google/Firebase e OneSignal** — notificações push e, no aplicativo,
  medição de uso só com consentimento.
- **Sentry** — diagnóstico de erros, incluindo gravação de sessão
  (Session Replay) em parte das sessões, com redação de dados sensíveis,
  para reproduzir falhas.
- **Geocodificação e mapas** — OpenStreetMap/Nominatim, OSRM, PontoFato,
  BrasilAPI e ViaCEP, para converter endereço/CEP em coordenadas e
  calcular cobertura, enviando só o endereço necessário.
- **IA assistida** — Anthropic (recurso Sales Coach, só para
  administração/lojista que acionar) e Lovable/Google Gemini (leitura de
  cardápio em PDF enviada pelo lojista). Só processa o conteúdo enviado
  para aquela função.
- **Capgo** — atualização do aplicativo móvel.
- **Google Fonts, Unsplash/Pexels e DigitalOcean Spaces** — fontes e
  imagens exibidas nas páginas e vitrines.
- **api.qrserver.com** — geração de imagem de QR Code a partir do
  conteúdo do código (ex.: link da loja).

Alguns fornecedores processam dados fora do Brasil (ex.: Estados Unidos),
com as salvaguardas previstas nos contratos e termos de cada fornecedor.

## 6. Retenção e exclusão

Guardamos cada categoria só pelo tempo necessário:

- Conta e assinatura: durante o contrato e, após o fim, pelo prazo de
  obrigações legais/fiscais e defesa em disputas.
- Vendas, caixa e auditoria da loja: durante o contrato; após a saída,
  janela de exportação pelo painel/suporte e depois exclusão ou
  anonimização, ressalvada guarda legal.
- Prazos de referência por categoria: dados de cadastro enquanto a conta
  estiver ativa e por até 5 anos após o fim (obrigações fiscais);
  histórico de pedidos por até 5 anos; logs de segurança por 6 meses;
  dados de suporte por até 2 anos após o encerramento do chamado;
  localização do motoboy só a última posição, apagada ao ficar offline.
- Conversas de WhatsApp e comprovantes: prazos declarados nas seções
  próprias e na contratação do recurso correspondente.
- Lista de espera: até o lançamento ou até você pedir para sair.
- Backups: cópias de segurança expiram no ciclo técnico de substituição e não servem
  para restaurar dado excluído a pedido, salvo obrigação legal.
- Logs de aceite de documentos: enquanto durar a relação e pelo prazo de
  prova aplicável.

## 7. Seus direitos

Você pode pedir confirmação, acesso, correção, portabilidade, anonimização
ou exclusão (quando cabível), informação sobre compartilhamento e revisão
de decisão automatizada que afete você. Canal: Itasupersuporte@gmail.com e WhatsApp +55 22 99279-6291,
inclusive sem ter conta. Podemos pedir autenticação proporcional para não
entregar dado à pessoa errada. Respondemos nos prazos da LGPD.
Cliente final da loja: pedidos sobre dados da relação com a loja devem
ser feitos também à loja, controladora desses dados; apoiamos a loja
tecnicamente.

## 8. Segurança e incidentes

Usamos controle de acesso por papel, PIN de gerente para ações sensíveis,
auditoria, criptografia em trânsito e senhas/PINs protegidos. Nenhum
sistema é inviolável. Em incidente com risco relevante, notificamos o
lojista controlador afetado e, quando a lei exigir, a ANPD e os titulares,
nos prazos legais. Acesso de suporte a dados da loja é restrito, registrado
e só para resolver chamado ou obrigação legal.

## 9. Menores e produtos regulados

Conta de lojista é para maiores de 18 anos. Álcool e produtos regulados só
para maiores de idade, com verificação na entrega pela loja. Não
direcionamos marketing a menores.

## 10. Cookies

Usamos cookies e armazenamento local conforme a Política de Cookies
(versão 1.0), com banner de preferências e revogação. Cookie essencial de
sessão não depende de consentimento; analytics — incluindo nossa medição
própria de visitas às páginas — só com consentimento. Hoje não usamos
pixel de marketing nem Google Analytics.

## 11. Mudanças

Versão e vigência ficam no topo. Mudança relevante é avisada com
antecedência e pode pedir novo aceite. Histórico de versões:

| Versão | Vigência | Principais alterações |
|---|---|---|
| 6.9 | 18/01/2027 (publicada em 19/12/2026) | Papéis controlador/operador por fluxo, subprocessadores reais, IA sem treino sem base, cookies 1.0 |
| 6.8 | 21/11/2026 | Cookies e analytics só com consentimento |
| 6.7 | 15/10/2026 | Detalhamento de cookies, transferência internacional e retenção |
| 6.6 | 13/09/2026 | Localização do motoboy em segundo plano; agente de pequeno porte |
