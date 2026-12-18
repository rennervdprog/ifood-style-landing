-- Publicação dos Termos de Uso v6.9 (item 22 da auditoria dos 40).
--
-- Remove da tabela comercial as menções à taxa de R$ 1,99 por pedido via
-- PIX online — modalidade extinta em 25/11/2026; o checkout só oferece Pix
-- Direto, sem taxa, e o Pix pago pelo cliente é 100% da loja. São 3 linhas:
-- a frase da introdução da cláusula 6 sobre "configuração legada" exibir
-- modalidade adicional (falsa hoje), a linha do Essencial e a linha do
-- Autonomia (plano legado). Nenhuma outra regra muda; as versões antigas
-- nunca são editadas. O texto embutido abaixo é idêntico a
-- src/content/legal/terms_v6_9.md (mesmo modelo da v6.8).
--
-- VIGÊNCIA (decisão do Renner, 06/12): 30 dias a partir da publicação.
-- "Publicação" é o dia em que esta migration for aplicada — por isso a
-- effective_date é CALCULADA na aplicação (CURRENT_DATE + 30 dias,
-- meia-noite de America/Sao_Paulo), e NÃO uma data fixa, que ficaria velha
-- se a aplicação demorar. Com vigência futura, a RPC
-- get_pending_legal_changes devolve mode = 'notice': o modal de reaceite
-- aparece como aviso (não bloqueia, dá pra fechar e "ver depois") e só vira
-- obrigatório quando a data chegar, sozinho, sem novo deploy. Isso cumpre o
-- aviso prévio de 30 dias corridos prometido na cláusula 6.2.
--
-- A Privacidade NÃO é tocada aqui: continua na 6.7 no banco (o site já
-- serve a 6.8) — isso é outro item.
--
-- NÃO APLICADA — draft: o banco está pausado. Aplicar junto com o deploy do
-- código que serve a 6.9 (TermosDeUso.tsx + CURRENT_TERMS_VERSION), na mesma
-- janela: banco antes do código deixa /termos-de-uso na 6.8; código antes do
-- banco grava aceite 6.9 sem a linha no banco e o modal aparece no primeiro
-- login. Publicar a 6.9 dispara o modal de reaceite para 173 perfis.
--
-- Não executa pedidos, pagamentos, cobranças ou transferências.

BEGIN;

UPDATE public.legal_documents
SET is_current = false
WHERE is_current = true
  AND kind = 'terms';

WITH new_terms AS (
  INSERT INTO public.legal_documents (
    kind, version, version_num, effective_date, content_md, summary, is_current
  ) VALUES (
    'terms',
    '6.9',
    690,
    ((CURRENT_DATE + interval '30 days')::timestamp AT TIME ZONE 'America/Sao_Paulo'),
    $terms_v69$# Termos de Uso do ItaSuper

**Versão 6.9 — vigente a partir de 30 dias após a publicação**

## 1. Quem somos e alcance destes Termos

O **ItaSuper** é uma plataforma digital de intermediação tecnológica operada por **Renner Vinicius Dias (MEI)**, inscrito no CNPJ sob o nº **66.155.289/0001-26**, com endereço físico na **Rua São Francisco, 635, Itatinga/SP**. Estes Termos regulam o uso do site, aplicações web, aplicativos móveis e demais interfaces ItaSuper por Clientes, Lojistas, motoboys cadastrados e demais pessoas cadastradas.

O ItaSuper disponibiliza infraestrutura tecnológica para apresentação de lojas e cardápios, realização e acompanhamento de pedidos, comunicação relacionada ao pedido, recursos de pagamento disponibilizados por parceiros, coordenação operacional da entrega entre Lojista e motoboy, ferramentas de gestão para lojistas e, quando contratado ou habilitado, recursos como PDV, cupons, fidelidade, relatórios e suporte. Cada produto, oferta, loja, preço, prazo, área de entrega e forma de pagamento depende da configuração e da disponibilidade informadas no fluxo aplicável.

Ao criar uma conta, fazer um pedido, utilizar painel de loja, aceitar uma entrega ou continuar a utilizar a Plataforma após ser informado sobre uma versão vigente destes Termos, o Usuário confirma que leu e concorda com este documento. Estes Termos não afastam direitos assegurados por lei, especialmente os aplicáveis às relações de consumo.

## 2. Definições essenciais

Para estes Termos, **Cliente** é a pessoa que busca ou compra produtos e serviços por meio da Plataforma. **Lojista** é a pessoa física ou jurídica responsável pela loja, cardápio, oferta, preparo, atendimento do pedido e contratação da entrega. **Motoboy** é o profissional autônomo de moto-frete que se cadastra na Plataforma por conta própria e que, quando vinculado a uma loja, é escolhido, contratado e remunerado pelo Lojista. **Pedido** é a solicitação de compra enviada pelo Cliente e sujeita à confirmação pela loja. **Plataforma** é o conjunto de interfaces e serviços tecnológicos ItaSuper.

O **Fornecedor** do produto é o Lojista identificado na tela da loja e no pedido. O **Processador de Pagamento** é a instituição ou empresa indicada no respectivo fluxo de pagamento, responsável pelos serviços financeiros que lhe compõem. **Dados Pessoais** têm o significado previsto na legislação brasileira de proteção de dados.

## 3. Cadastro, idade, acesso e segurança

O Usuário deve fornecer informações verdadeiras, completas e atualizadas e manter sigilo sobre senha, códigos de acesso e dispositivos autorizados. O Usuário deve comunicar pelo suporte qualquer suspeita de uso indevido da conta. O ItaSuper pode adotar controles de segurança, inclusive encerramento de sessões e verificação de dispositivo, para proteger contas e prevenir fraude.

A Plataforma não é destinada a menores de 16 anos. Pessoas entre 16 e 18 anos somente devem utilizá-la como Clientes com assistência e responsabilidade de pais ou responsáveis, conforme a legislação aplicável. O cadastro e a atuação como Lojista ou Motoboy exigem capacidade civil compatível com as obrigações assumidas e, quando aplicável, documentos e autorizações legalmente exigidos.

O Usuário não pode criar conta em nome de terceiro sem autorização, compartilhar credenciais, inserir informação fraudulenta, tentar burlar controles de segurança, explorar falhas, coletar dados de modo automatizado sem autorização ou usar a Plataforma para finalidade ilícita.

## 4. Papel do ItaSuper, dos Lojistas e dos Motoboys

O ItaSuper atua como provedor de tecnologia e ambiente de intermediação digital. Salvo quando houver informação expressa em sentido diverso no fluxo específico, o ItaSuper não fabrica, armazena, prepara, embala ou vende os produtos anunciados pelos Lojistas.

O Lojista é responsável pela legalidade de sua atividade, disponibilidade, preço, descrição, composição, alergênicos quando exigíveis, qualidade, higiene, validade, preparo, emissão de documentos fiscais quando aplicável, atendimento e solução de problemas relativos aos produtos que oferece. O Lojista deve manter dados cadastrais, horários, área de atendimento, cardápio, estoque e restrições atualizados.

O ItaSuper **não possui entregadores próprios, não contrata motoboys, não remunera motoboys e não intermedeia o pagamento da corrida**. O que a Plataforma oferece a Lojistas e motoboys é **software de coordenação**: cadastro, busca na base da cidade entre profissionais que autorizaram exibição de contato, convite e vínculo entre loja e motoboy, atribuição de pedidos, atualização de status e registro operacional das entregas. O que cada entrega vale, quando e como é pago é **negociado e executado diretamente entre Lojista e motoboy, fora da Plataforma**, sem participação, ciência ou garantia do ItaSuper. A regra está detalhada na cláusula 10.

## 5. Oferta, pedidos, preços e disponibilidade

Antes da confirmação, o Cliente deve conferir a loja, os itens, complementos, quantidade, endereço, forma de pagamento, valor dos produtos, descontos, taxa de entrega, outras despesas apresentadas e valor total. O valor exibido no checkout é a referência da contratação daquele Pedido, salvo erro material evidente ou correção informada antes da confirmação.

A disponibilidade de produtos, horários, área de entrega, prazo estimado, mínimo de pedido e formas de pagamento é definida pela loja e pode variar. O envio do Pedido pelo Cliente representa uma solicitação de compra; a aceitação, preparação e atendimento dependem da confirmação da loja e das condições informadas na Plataforma.

O ItaSuper disponibiliza recursos para que o Cliente identifique e corrija dados antes de finalizar o Pedido e registra a confirmação do recebimento da solicitação. O histórico do Pedido pode ser acessado pelos meios disponibilizados na conta, preservadas as regras de retenção e privacidade.

## 6. Planos comerciais, taxas, mensalidades e cobranças de Lojistas

As formas de pagamento do Pedido exibidas no checkout dependem da configuração da loja e do Pedido e podem incluir **Pix Direto com comprovante, cartão e dinheiro**. Nas configurações padrão da Plataforma, **PIX online ItaSuper e PIX na maquininha não são oferecidos ao Cliente no checkout**. No Pix Direto, a transferência é feita para a chave informada pelo Lojista, fora da liquidação do ItaSuper; Cliente e Lojista devem conferir chave, valor, favorecido, comprovante e confirmação efetiva. Separadamente, na relação ItaSuper–Lojista, o PIX é utilizado para mensalidades e para cobranças de repasses acumulados. O ItaSuper não solicita nem armazena dados completos de cartão de pagamento quando o processamento é realizado diretamente pelo parceiro habilitado.

### 6.1. Valores e regras dos planos comerciais vigentes

A tabela abaixo explicita os valores e regras comerciais cadastrados como planos públicos ativos em **21 de outubro de 2026**. Os valores são expressos em reais (R$). Para lojas com proposta, contrato ou condição comercial individual, prevalecerá a condição específica que tiver sido formalmente acordada e apresentada ao Lojista.

| Plano ou módulo | Valor mensal | Regra de ativação e componentes previstos |
|---|---:|---|
| **Essencial** | **R$ 89,90/mês** | Único plano com delivery aberto a novos cadastros. Período de análise de **60 dias** em janela móvel e gratuidade até o gatilho acumulado de **R$ 5.000,00** em pedidos. Após o gatilho e o aviso prévio de 30 dias, incide a mensalidade de R$ 89,90, sem retorno automático à gratuidade; **0% de comissão por pedido online**; taxa da plataforma de **R$ 0,99 por entrega**, conforme a cláusula 6.3. |
| **Somente PDV** | **R$ 120,00/mês** | Aberto a novos cadastros. Frente de caixa para operação física e balcão, sem comissão por venda, sem taxa de plataforma por entrega e sem taxa de PIX. Não inclui vitrine pública, cardápio online ou serviços de delivery. |
| **PDV Add-on** | **R$ 49,00/mês** | Módulo adicional de PDV integrado ao plano Essencial quando habilitado. O valor é somado à cobrança mensal enquanto o módulo estiver ativo. |
| **Autonomia** | **R$ 199,90/mês** | **Plano legado**, não oferecido a novos cadastros. Mantido para lojas que já o contrataram, com gratuidade até R$ 2.500,00 em vendas, e isenção da taxa de R$ 0,99 por entrega. Prevalecem a contratação e as regras formalmente apresentadas ao Lojista. |
| **Planos legados e condição individual** | Conforme contratado | Planos por comissão, híbridos, de apoiador e condições contratuais específicas permanecem válidos para as lojas que os contrataram e não são oferecidos a novos cadastros. Valores, comissões e prazos são os do instrumento correspondente. |

### 6.2. Alterações de preços, planos e regras comerciais

O ItaSuper poderá atualizar mensalidades, percentuais de comissão, taxas operacionais, limites de faturamento gratuito, valores de módulos ou regras dos planos. Qualquer alteração comercial será comunicada ao Lojista com antecedência mínima de **30 dias corridos** da entrada em vigor, por meio de aviso no painel, e-mail, WhatsApp ou notificação, informando claramente o **valor atual**, o **novo valor**, a **data de vigência** e a **forma de cancelamento ou migração**.

A alteração de preços ou taxas **não terá efeito retroativo** sobre ciclos de faturamento já quitados, pedidos já confirmados ou cobranças já vencidas sob a regra anterior, salvo correção de erro material evidente, prevenção a fraude ou imposição legal. Períodos de teste, campanhas promocionais ou gratuidade obedecerão às regras específicas divulgadas em sua oferta, cujo término não gera direito a reembolso ou cobrança retroativa.

Caso o Lojista não concorde com a alteração comunicada, poderá solicitar o cancelamento da assinatura ou a migração para outro plano compatível **antes da data de vigência da mudança, sem incidência de multa de rescisão**, ressalvada a quitação de valores devidos por serviços já prestados e pedidos já entregues. A ausência de manifestação até a data de vigência, mantido o uso da Plataforma, será entendida como concordância com a nova condição, sem prejuízo do direito de cancelar depois.

### 6.3. Taxa ItaSuper por entrega de R$ 0,99 e sua variação futura

A taxa da plataforma por entrega é de **R$ 0,99** na data desta versão. Ela remunera o uso da infraestrutura de coordenação da entrega e **não é remuneração do motoboy** — ver cláusula 10.

**Esta taxa pode ser alterada no futuro.** O ItaSuper poderá reajustar ou modificar o valor de R$ 0,99 em razão de custos operacionais, tributos, custos de infraestrutura, variação de indexadores ou reposicionamento comercial. Toda alteração observará, cumulativamente:

1. **aviso prévio de no mínimo 30 dias corridos** antes da vigência, no painel do Lojista e por pelo menos um canal direto (e-mail, WhatsApp ou notificação), informando valor atual, novo valor e data de início;
2. **ausência de efeito retroativo** — pedidos já confirmados, ciclos já fechados e cobranças já geradas permanecem sob o valor vigente à época;
3. **direito de saída sem multa** — o Lojista que não concordar pode cancelar ou migrar de plano antes da vigência, sem multa de rescisão;
4. **preservação do preço exibido ao Cliente** — nenhum reajuste altera o valor total já apresentado ao Cliente no checkout de um Pedido confirmado.

Como a taxa é acrescida à taxa de entrega conforme a configuração de rateio escolhida pela loja, a forma de rateio vigente é sempre informada no painel do Lojista e pode ser uma destas: **integralmente somada ao valor pago pelo Cliente**, **dividida em partes iguais entre Cliente e Lojista** ou **integralmente absorvida pelo Lojista**, hipótese em que nada é somado ao valor do Cliente. Qualquer que seja o rateio, o **valor total exibido ao Cliente no checkout é o que vincula aquele Pedido**, nos termos dos arts. 30 e 35 do Código de Defesa do Consumidor. O Cliente nunca é cobrado, depois da confirmação, por diferença decorrente de mudança de taxa.

### 6.4. Acúmulo e cobrança dos valores devidos pelo Lojista

O Lojista deve conferir os lançamentos exibidos no painel e comunicar eventuais divergências pelo suporte antes do vencimento. A taxa ItaSuper por entrega acumula-se no painel quando o pedido é recebido diretamente pelo Lojista em dinheiro ou PIX direto. A cobrança do valor acumulado é gerada via **PIX toda segunda-feira** quando o ciclo atingir **R$ 150,00**. O saldo pode gerar bloqueio operacional a partir de **R$ 500,00**, e uma cobrança não regularizada por mais de **30 dias** pode resultar em suspensão, conforme avisos e procedimentos do painel. Em caso de inadimplência, o ItaSuper poderá enviar avisos, restringir funcionalidades não essenciais ou suspender o acesso conforme a gravidade, o contrato comercial e a legislação, assegurando canal de atendimento para regularização e preservando o tratamento adequado de pedidos em andamento quando aplicável.

## 7. Cancelamentos, reembolsos e direito do consumidor

O Cliente deve solicitar cancelamento pelo fluxo disponível no Pedido ou pelo suporte. A possibilidade de cancelamento antes da confirmação ou durante o preparo pode depender do estágio operacional do Pedido; a Plataforma apresentará as opções disponíveis e registrará a solicitação.

Nas contratações à distância, o consumidor possui os direitos previstos na legislação aplicável, inclusive o direito de arrependimento nas hipóteses legais. O ItaSuper não utiliza estes Termos para afastar direitos por produto inadequado, vício, divergência da oferta, não entrega ou falha de serviço. A natureza do produto, o estágio de preparo, as condições da oferta e a legislação serão considerados no atendimento de cada solicitação.

Quando houver pagamento online elegível a estorno, o ItaSuper e/ou o Lojista encaminharão a solicitação ao parceiro de pagamento aplicável. O prazo efetivo de devolução pode depender do meio utilizado, da instituição financeira, do estágio da transação e das regras legais. Em pagamentos feitos diretamente ao Lojista, a solução financeira poderá exigir atuação do próprio Lojista, sem prejuízo da mediação e do atendimento disponibilizados pelo ItaSuper.

## 8. Obrigações do Cliente

O Cliente deve informar endereço e contato corretos, estar disponível para receber o Pedido, observar as condições exibidas no checkout, tratar Lojistas e motoboys com respeito e não realizar pedidos fraudulentos ou abusivos. Quando o Pedido utilizar código de confirmação, o Cliente deve compartilhar o código apenas no momento adequado de recebimento e nunca com terceiros que não estejam envolvidos na entrega.

## 9. Obrigações do Lojista

O Lojista deve possuir autorização para operar o estabelecimento e comercializar os itens ofertados, observar normas sanitárias, de defesa do consumidor, fiscais e de proteção de dados que lhe sejam aplicáveis, e manter seus dados e informações comerciais atualizados. Produtos de farmácia, medicamentos ou produtos que exijam receita, validação profissional, idade mínima ou outro controle permanecem **bloqueados no checkout comum do ItaSuper** até que exista fluxo específico validado. O Lojista responde pelo conteúdo do cardápio, imagens, marcas e materiais que publicar, garantindo que possui os direitos necessários para utilizá-los.

O Lojista autoriza o ItaSuper a exibir seu nome comercial, marca, cardápio, fotos, preços, horários e informações necessárias para divulgar e executar seus pedidos enquanto a relação estiver ativa. Após o encerramento, o ItaSuper poderá manter informações estritamente necessárias para concluir pedidos pendentes, cumprir obrigações legais, resguardar direitos e remover conteúdos de caches, backups e índices dentro de seus ciclos técnicos aplicáveis.

Recursos de PDV, relatórios, cupons, fidelidade e comunicação são ferramentas de apoio. O Lojista continua responsável pela escrituração, obrigações fiscais, emissão de documentos e decisões comerciais que lhe cabem.

## 10. Não vinculação: o motoboy, o Lojista e o ItaSuper

**Esta cláusula limita e delimita direitos e responsabilidades e deve ser lida com atenção.**

### 10.1. O que o ItaSuper oferece

O ItaSuper oferece a Lojistas e motoboys **exclusivamente software de coordenação operacional**. Pela Plataforma é possível: o motoboy criar sua conta por iniciativa própria; o motoboy autorizar, se quiser, que seu contato apareça para lojas da sua cidade; o Lojista pesquisar essa base e enviar convite; o motoboy aceitar ou recusar o convite; o Lojista atribuir pedidos ao motoboy vinculado; ambos acompanharem o status da entrega; e ambos registrarem, para controle próprio, quais entregas já foram acertadas entre si.

### 10.2. O que o ItaSuper não faz

O ItaSuper **não**: contrata motoboy; emprega motoboy; define preço de corrida; calcula, retém, intermedeia, transfere, garante ou tem ciência do valor pago pela entrega; mantém carteira, saldo ou conta de motoboy; paga motoboy por qualquer meio; exige exclusividade; impõe jornada, escala, turno, rota obrigatória ou meta; aplica sanção disciplinar; verifica CNH, CRLV, registro de moto-frete, curso especializado, seguro, colete ou equipamento; nem fiscaliza o cumprimento da Lei nº 12.009/2009 e do Código de Trânsito Brasileiro pelo profissional.

**O ItaSuper não sabe quanto vale uma entrega.** Esse valor não trafega, não é calculado e não é armazenado pela Plataforma. Telas de acerto entre Lojista e motoboy exibem apenas contagem de entregas e o registro de que o acerto foi feito, sem qualquer valor.

### 10.3. Quem responde pelo quê

O motoboy é **profissional autônomo de moto-frete**, responsável por sua habilitação, veículo, documentação, autorização para transporte remunerado de mercadorias, equipamentos de segurança, tributos e contribuições próprias. O Lojista é quem escolhe, contrata, orienta, dirige e remunera o motoboy que utiliza, e responde pelas obrigações decorrentes dessa relação conforme a legislação aplicável e os fatos concretos.

A existência de funcionalidade tecnológica de vínculo entre loja e motoboy, atribuição de pedido, comunicação, acompanhamento de status ou localização **não cria, não presume e não substitui** relação de emprego, de representação, de prestação de serviço ou de mandato entre o ItaSuper e o motoboy, nem entre o ItaSuper e o Lojista. A qualificação jurídica de qualquer relação será a que decorrer dos fatos e da lei.

### 10.4. Adesão e desligamento

O motoboy adere à Plataforma por vontade própria, pode recusar qualquer convite ou pedido, pode ficar offline quando quiser, pode atender quantas lojas quiser, dentro ou fora do ItaSuper, e pode encerrar sua conta a qualquer momento pelos meios disponibilizados, sem multa, carência ou penalidade. O Lojista pode desvincular um motoboy a qualquer tempo. Nenhuma das duas partes deve ao ItaSuper valor decorrente do desligamento.

### 10.5. Uso dos dados do Cliente pelo motoboy

O motoboy deve utilizar os dados do Cliente **somente** para executar a entrega em curso e proteger o Pedido, sendo vedado armazenar, copiar, divulgar, comercializar ou usar esses dados para qualquer outra finalidade.

## 11. Comunicações, WhatsApp e notificações

O ItaSuper pode enviar comunicações transacionais relacionadas a cadastro, segurança, Pedido, pagamento, entrega, suporte e mudanças relevantes na Plataforma por e-mail, notificações do dispositivo, WhatsApp ou outros canais habilitados. O Usuário pode gerenciar permissões de notificação nas configurações do aplicativo ou do dispositivo; a desativação de comunicações não impede mensagens estritamente necessárias para segurança, execução do Pedido ou cumprimento de obrigação legal, quando admitidas pela legislação.

O Lojista que conectar seu próprio canal de WhatsApp é responsável pelo número, pelos modelos, pelo conteúdo e pelas comunicações que determinar. Mensagens de marketing exigem base legal e escolha apropriada do destinatário. O ItaSuper pode limitar, interromper ou bloquear integrações que apresentem risco de fraude, spam, abuso, violação de direitos ou descumprimento das regras do provedor de mensagens.

## 12. Recursos de inteligência artificial e decisões automatizadas

Alguns recursos podem utilizar inteligência artificial para gerar sugestões operacionais ou comerciais, como o Sales Coach. Essas sugestões são auxiliares e não substituem a avaliação humana, profissional, jurídica, contábil ou comercial do Usuário. Quem inserir conteúdo nesses recursos deve ter autorização para compartilhar os dados fornecidos e não deve inserir dados sensíveis, confidenciais ou de terceiros sem base legal adequada.

O ItaSuper pode utilizar mecanismos automatizados de prevenção a fraude e segurança. O Usuário pode solicitar informação e revisão humana de decisão que produza efeitos relevantes sobre seus interesses, pelos canais indicados na Política de Privacidade, observadas as limitações de segurança e prevenção a fraude previstas em lei.

## 13. Privacidade e dados pessoais

O tratamento de Dados Pessoais é descrito na **Política de Privacidade do ItaSuper**, que integra estes Termos. O Usuário pode exercer seus direitos e enviar dúvidas sobre dados pessoais para **Itasupersuporte@gmail.com** ou pelos canais de suporte indicados na Plataforma.

## 14. Propriedade intelectual e conteúdo

A marca ItaSuper, interfaces, software, textos, elementos visuais e demais ativos próprios são protegidos pela legislação aplicável. O Usuário recebe uma licença limitada, revogável, não exclusiva e intransferível para utilizar a Plataforma conforme estes Termos. É proibida a cópia, engenharia reversa, exploração comercial não autorizada ou remoção de avisos de propriedade intelectual, exceto quando a legislação permitir expressamente.

## 15. Limites de responsabilidade

Cada parte responde pelos danos que causar na extensão definida pela legislação aplicável. O ItaSuper não assume responsabilidade por fatos atribuíveis exclusivamente ao Lojista, Cliente, motoboy, instituição de pagamento, operadora de telecomunicações ou outro terceiro, como informação incorreta, indisponibilidade externa, falha de conexão, qualidade de produto, ato de entrega do motoboy contratado pelo Lojista, acerto financeiro entre Lojista e motoboy ou descumprimento de obrigação do Lojista. Esta disposição não exclui responsabilidades que não possam ser excluídas por lei nem limita direitos de consumidores.

## 16. Suspensão, encerramento e alterações

O ItaSuper pode suspender ou encerrar contas em caso de fraude, violação destes Termos, risco de segurança, exigência legal ou prejuízo a terceiros, buscando comunicar a medida e oferecer canal de suporte quando isso não comprometer a segurança, a investigação de fraude ou obrigação legal. O Usuário pode solicitar exclusão da conta pelos meios disponibilizados, sujeito à conclusão de pedidos ativos e à retenção/anonimização necessária prevista na Política de Privacidade e na legislação.

Mudanças relevantes nestes Termos serão comunicadas por meio razoável, como aviso na Plataforma, e-mail ou notificação, antes de sua vigência quando a lei ou a natureza da mudança exigir. A versão atual e as versões anteriores relevantes poderão ser consultadas na Plataforma. Caso o Usuário não concorde com mudança que afete materialmente sua relação, poderá deixar de utilizar o serviço e solicitar encerramento, sem prejuízo de obrigações já constituídas.

## 17. Lei aplicável e foro


**Ressalva:** Nenhuma disposição desta cláusula limita direitos que a legislação consumerista (Lei nº 8.078/1990) ou outra norma de ordem pública assegure ao Usuário, nem exclui responsabilidade por dolo ou culpa grave do ItaSuper.


Aplica-se a legislação brasileira. Para relações de consumo, será respeitado o foro do domicílio do consumidor e as normas protetivas aplicáveis. Para relações empresariais, eventual foro contratual observará a legislação e a validade da relação concreta.

## 18. Atendimento

Dúvidas, solicitações, reclamações e pedidos de informação podem ser encaminhados pelo suporte disponível na Plataforma ou pelo WhatsApp **+55 22 99279-6291**. Para assuntos de privacidade, o canal é **Itasupersuporte@gmail.com**.

---

**Controlador/Operador da Plataforma:** 66.155.289 Renner Vinicius Dias (MEI) — CNPJ 66.155.289/0001-26.
**Última atualização:** 15 de outubro de 2026. **Vigência:** a partir de 15 de outubro de 2026, sujeita aos direitos legais aplicáveis e às condições específicas formalmente contratadas por Lojistas legados.

---

### Referências legais consultadas

- Constituição Federal, arts. 5º, X, XXXII e XXXV, e 170, V: https://www.planalto.gov.br/ccivil_03/constituicao/constituicao.htm
- Lei nº 8.078/1990 — Código de Defesa do Consumidor, em especial arts. 30, 31, 35, 46, 47, 51 e 54: https://www.planalto.gov.br/ccivil_03/leis/l8078compilado.htm
- Lei nº 12.009/2009 — exercício das atividades de moto-frete e motoboy: https://www.planalto.gov.br/ccivil_03/_ato2007-2010/2009/lei/l12009.htm
- Lei nº 13.709/2018 — Lei Geral de Proteção de Dados Pessoais: https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm
- Decreto nº 7.962/2013 — contratação no comércio eletrônico: https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2013/decreto/d7962.htm


## Histórico de versões

| Versão | Vigência | Principais alterações |
|--------|----------|----------------------|
| 6.7 | 15/10/2026 | Ajustes de redação; detalhamento de cookies, transferência internacional e retenção |
| 6.6 | 13/09/2026 | Versão anterior |
$terms_v69$,
    'Termos de Uso v6.9: remove da tabela comercial as menções à taxa de R$ 1,99 por pedido via PIX online (modalidade extinta em 25/11/2026; o checkout só oferece Pix Direto, sem taxa) e a frase da cláusula 6 sobre modalidade adicional em configuração legada; nenhuma outra cláusula alterada em relação à v6.8.',
    true
  )
  RETURNING id
)
INSERT INTO public.legal_document_changes
  (document_id, section, change_type, summary, legal_basis, audience, display_order)
SELECT new_terms.id, 'Tabela comercial dos planos'::text,
  'removed'::text,
  'Removida da tabela comercial dos planos a taxa de R$ 1,99 por pedido recebido via PIX online (Essencial e Autonomia, plano legado): a modalidade foi extinta em 25/11/2026 e o checkout só oferece Pix Direto, sem taxa — o Pix pago pelo cliente é 100% da loja. Também removida a frase da introdução da cláusula 6 que sugeria que lojas com configuração legada poderiam exibir modalidade adicional de pagamento. Mantidos: Essencial a R$ 89,90/mês, Somente PDV a R$ 120,00/mês, PDV Add-on a R$ 49,00/mês, Autonomia a R$ 199,90/mês (legado) e a taxa de R$ 0,99 por entrega. Condições individuais formalmente acordadas com lojistas continuam prevalecendo, conforme a própria tabela ressalva.'::text,
  'CDC, arts. 6º, III, 31 e 46; Decreto nº 7.962/2013, art. 2º'::text,
  ARRAY['all']::text[],
  10
FROM new_terms;

COMMIT;
