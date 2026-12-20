-- Publicação legal 19/12/2026 (autorizada pelo Renner): Termos 7.0,
-- Privacidade 6.9 e Cookies 1.0, publicadas em 19/12/2026 e vigentes a
-- partir de 18/01/2027 (30 dias de aviso, como prometem os Termos
-- vigentes para mudança comercial; modal em modo notice até lá e
-- binding sozinho na vigência). Cadastros novos aceitam a versão nova
-- desde já pelas constantes do front.
--
-- Também fecha a divergência site x banco: registra Termos 6.9 e
-- Privacidade 6.8 (servidas no site sem linha no registro) como versões
-- arquivadas, e cria o tipo 'cookies' em legal_documents.
--
-- Prova de aceite: trigger preenche terms_document_id,
-- privacy_document_id e ip_address (x-forwarded-for do PostgREST)
-- quando o cliente não manda — vale para cadastro, reaceite e demais
-- escritores de terms_acceptance.
--
-- Ordem segura: aplicar esta migration ANTES do deploy do front que
-- serve os textos novos e bumpa as constantes.

BEGIN;

ALTER TABLE public.legal_documents DROP CONSTRAINT legal_documents_kind_check;
ALTER TABLE public.legal_documents ADD CONSTRAINT legal_documents_kind_check
  CHECK (kind = ANY (ARRAY['terms'::text, 'privacy'::text, 'cookies'::text]));

-- Versões servidas no site sem registro formal: arquivadas, não vigentes.
INSERT INTO public.legal_documents (kind, version, version_num, effective_date, content_md, summary, is_current)
VALUES ('terms', '6.9', 690, '2026-12-19T03:00:00Z', $terms_v69$# Termos de Uso do ItaSuper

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
  'Termos 6.9 servidos no site em dezembro de 2026 sem registro formal; arquivados na publicação da 7.0.', false)
ON CONFLICT (kind, version) DO UPDATE SET content_md = EXCLUDED.content_md, summary = EXCLUDED.summary, is_current = false;

INSERT INTO public.legal_documents (kind, version, version_num, effective_date, content_md, summary, is_current)
VALUES ('privacy', '6.8', 680, '2026-11-21T03:00:00Z', $privacy_v68$# Política de Privacidade do ItaSuper

**Versão 6.8 — vigente a partir de 21 de novembro de 2026**

## 1. Quem controla os dados e como falar conosco

Esta Política explica como o **ItaSuper** trata dados pessoais ao disponibilizar seu site, aplicações web, aplicativos móveis e serviços relacionados. O controlador das operações de tratamento descritas nesta Política é **Renner Vinicius Dias (MEI)**, CNPJ **66.155.289/0001-26**, com endereço físico na **Rua São Francisco, 635, Itatinga/SP**, doravante denominado **ItaSuper**. **Renner Vinicius Dias é o responsável pelo canal de privacidade**, atendido pelo e-mail **Itasupersuporte@gmail.com** e pelo WhatsApp **+55 22 99279-6291**.

O ItaSuper é um **agente de tratamento de pequeno porte** nos termos da Resolução CD/ANPD nº 2, de 27 de janeiro de 2022, que enquadra nessa categoria o microempreendedor individual. Por essa condição, o ItaSuper **não está obrigado a indicar um encarregado**, mas, conforme o art. 11 da mesma Resolução, **disponibiliza um canal de comunicação com o titular**, que é justamente o e-mail e o WhatsApp indicados acima. Esse enquadramento é revisto sempre que houver mudança de porte, de faturamento ou de natureza do tratamento; caso o ItaSuper passe a realizar tratamento de alto risco na forma do art. 4º da Resolução, o regime simplificado deixa de ser aplicado.

Para dúvidas, solicitações ou exercício de direitos previstos na Lei Geral de Proteção de Dados Pessoais — LGPD, o titular pode escrever para **Itasupersuporte@gmail.com** ou falar com o responsável pelo canal, **Renner Vinicius Dias**, pelo WhatsApp **+55 22 99279-6291**. O contato deve informar, quando possível, o nome, e-mail/telefone vinculado à conta, pedido realizado e a solicitação desejada. Poderemos pedir informação adicional razoável para confirmar a identidade e proteger os dados contra acesso indevido.

## 2. A quem esta Política se aplica e papéis no tratamento

Esta Política se aplica a Clientes, Lojistas, motoboys cadastrados na Plataforma, visitantes e demais pessoas que utilizem ou interajam com a Plataforma. O ItaSuper é controlador quando decide as finalidades e os meios do tratamento necessários para operar a Plataforma, como cadastro, autenticação, segurança, suporte, notificações, prevenção a fraude e administração de funcionalidades próprias.

O Lojista normalmente decide finalidades relevantes do tratamento de dados de seus consumidores para preparar, entregar, atender e eventualmente divulgar seus próprios produtos. Conforme a atividade concreta, o Lojista poderá atuar como controlador independente ou compartilhar decisões com o ItaSuper em relação a uma operação específica. O papel de cada parte depende das finalidades e dos meios efetivamente definidos; esta Política não substitui a avaliação do caso concreto nem obrigações legais próprias do Lojista.

Quanto ao **motoboy**, o ItaSuper é controlador dos dados da conta que o próprio profissional cria na Plataforma (cadastro, autenticação, status operacional e localização enquanto ele está online). O **Lojista** é quem decide contratar, orientar e remunerar o motoboy, e é controlador dos dados dessa relação de trabalho ou de prestação de serviço, que ocorre fora da Plataforma. O ItaSuper **não trata dados de pagamento, valor de corrida, contrato, habilitação, veículo ou documentação do motoboy** — ver a cláusula "Não vinculação" dos Termos de Uso.

## 3. Quais dados podemos tratar

| Categoria | Exemplos de dados | Contexto de uso |
|---|---|---|
| Cadastro e contato | Nome, e-mail, telefone, senha protegida pelo serviço de autenticação, cidade e informações de perfil. | Criar conta, autenticar, prestar suporte e proteger o acesso. |
| Pedido e atendimento | Loja, itens, complementos, valores, endereço de entrega, contato, método de pagamento, status, código de confirmação e histórico do Pedido. | Enviar o Pedido à loja, organizar o atendimento e entrega, dar suporte e resolver disputas. |
| Localização do Cliente | Endereço informado e, quando o Usuário permitir no aparelho, localização aproximada ou coordenadas. | Preencher endereço, calcular cobertura/rota quando habilitado e apoiar entrega. A permissão de localização pode ser alterada nas configurações do dispositivo. |
| Localização do motoboy em segundo plano | Latitude, longitude, precisão, velocidade, direção e, quando houver, o pedido em andamento. | Mostrar à loja e ao Cliente onde está a entrega. O funcionamento detalhado, inclusive quando o rastreamento liga e desliga, está descrito na cláusula 3.1. |
| Dispositivo e segurança | IP, navegador, sistema operacional, identificadores técnicos, registros de sessão, token de notificação e eventos de segurança. | Autenticação, prevenção a fraude, suporte técnico, estabilidade e notificações. |
| Lojistas | CPF/CNPJ, dados do estabelecimento, dados para recebimento e cobrança, cardápio, marca, imagens, planos, valores comerciais, informações de suporte e configurações comerciais. | Operar a loja, cumprir obrigações comerciais, gerar cobranças, relatórios e integrar pagamentos. |
| Motoboys cadastrados | Nome, contato, cidade, foto de perfil quando enviada, status online/offline, vínculo com lojas, pedidos atribuídos e contagem de entregas concluídas. | Permitir que o motoboy use o aplicativo, que a loja o convide e lhe atribua pedidos, e que ambos acompanhem o status. **O ItaSuper não trata valor de corrida, saldo, dados bancários, chave PIX de recebimento de corrida, CNH, CRLV ou contrato do motoboy.** |
| Comunicação e suporte | Chamados, mensagens, registros de atendimento, confirmação de envio de notificações e comunicações por canais habilitados. | Responder solicitações, registrar atendimento, prevenir abuso e aperfeiçoar o serviço. |
| Conteúdo enviado a IA | Conversas ou textos que o administrador/lojista voluntariamente inserir no recurso Sales Coach. | Gerar sugestão de comunicação comercial. Não insira dados sensíveis, dados financeiros, senhas, documentos ou dados de terceiros sem autorização e base legal adequada. |

### 3.1. Localização do motoboy em segundo plano — como funciona de verdade

**Esta cláusula descreve tratamento de dados de geolocalização e deve ser lida com atenção.**

Quando o motoboy usa o aplicativo em um aparelho Android e concede a permissão de localização, o ItaSuper mantém um **serviço em primeiro plano (Foreground Service)** que coleta a posição do aparelho. O Android exige e o ItaSuper mantém uma **notificação permanente e visível** na barra de status enquanto esse serviço está ativo, com o texto "Entrega em andamento — ItaSuper está rastreando sua localização para entregas". Enquanto essa notificação estiver na tela, a coleta está ligada; quando ela desaparece, a coleta parou.

**O rastreamento fica ativo enquanto o motoboy estiver com o status "online" no aplicativo, mesmo que não haja entrega em andamento naquele momento**, e também enquanto houver pedido ativo atribuído a ele. Esse é o comportamento real do aplicativo e ele é descrito aqui de forma expressa para que o profissional saiba exatamente o que está sendo coletado e quando.

Os dados coletados são latitude, longitude, precisão, velocidade, direção e o identificador do pedido em andamento, quando existir. A coleta respeita um filtro de distância de aproximadamente **8 metros** e o envio ao servidor é adaptativo conforme o deslocamento: cerca de **3 segundos** em movimento rápido, **8 segundos** em movimento lento e **20 segundos** quando praticamente parado.

O ItaSuper **não mantém histórico de trajeto**. O servidor guarda **uma única posição por motoboy**, que é sobrescrita a cada novo envio. Não há rota gravada, não há linha do tempo de deslocamento e não é possível reconstruir por onde o profissional passou.

**Quando o motoboy fica offline, o serviço é encerrado e a posição é apagada do servidor.** O motoboy controla a coleta por três meios: ficar offline no aplicativo, revogar a permissão de localização nas configurações do Android ou desinstalar o aplicativo. A posição é compartilhada com a loja vinculada e, quando o recurso estiver habilitado no Pedido, com o Cliente que aguarda aquela entrega — em ambos os casos, apenas para acompanhar a entrega em curso.

A base legal é a execução do contrato e dos procedimentos correlatos com o motoboy e com a loja, para viabilizar a coordenação da entrega, somada à permissão de sistema concedida no próprio aparelho, revogável a qualquer tempo.

### 3.2. Diretório de motoboys por cidade — exibição de contato mediante autorização

O motoboy pode, **por escolha própria**, autorizar que seu contato seja exibido às lojas da sua cidade. Somente com essa autorização ativa o profissional aparece na busca que o Lojista faz na base da cidade. A autorização pode ser retirada a qualquer momento nas configurações do aplicativo, e o profissional deixa de ser listado. Sem essa autorização, o motoboy continua podendo usar o aplicativo normalmente com as lojas às quais já esteja vinculado — apenas não é exibido na busca.

No checkout do Cliente, os métodos atualmente previstos são **Pix Direto com comprovante, cartão e dinheiro**. Nas configurações padrão da Plataforma, o Cliente não utiliza PIX online ItaSuper nem PIX na maquininha pelo checkout; lojas com configuração legada podem exibir modalidade adicional, sempre identificada na tela de pagamento. No Pix Direto, o comprovante e os dados de conferência podem ser enviados à loja; a transferência ocorre fora da liquidação do ItaSuper. PIX online é reservado à relação financeira entre Lojista e ItaSuper, como mensalidades e cobranças acumuladas. O ItaSuper não solicita o número completo do cartão quando o pagamento online é coletado diretamente pelo parceiro de pagamento. Se o Usuário fornecer informação opcional em campos livres, poderá tratar-se de dado pessoal adicional; por isso, pedimos que evite compartilhar dados sensíveis ou dados de terceiros sem necessidade.

## 4. Por que tratamos dados e qual é a base legal

Tratamos dados pessoais quando necessário para executar o contrato ou procedimentos preliminares solicitados pelo Usuário, como criar conta, processar Pedido, coordenar a entrega entre o Lojista e o motoboy por ele escolhido, disponibilizar suporte e administrar serviços contratados pelo Lojista. Também podemos tratar dados para cumprir obrigações legais e regulatórias, especialmente registros necessários a obrigações fiscais, financeiras, prevenção a fraude e atendimento de requisições de autoridades competentes.

Quando o tratamento for necessário para segurança, prevenção a fraude, integridade da Plataforma, suporte técnico, auditoria e melhoria de serviços, poderemos utilizar o legítimo interesse, após avaliação de necessidade, proporcionalidade e impacto nos direitos do titular. Quando a legislação exigir consentimento, inclusive para determinada permissão do dispositivo ou comunicação opcional, apresentaremos a solicitação aplicável; o consentimento pode ser revogado pelos meios informados, sem afetar tratamentos já realizados com base válida.

Mensagens transacionais relacionadas a Pedido, segurança ou execução de serviço podem ser enviadas pelo canal habilitado, quando necessárias à operação. Comunicações promocionais devem observar a base legal aplicável e oferecer opção de recusa. O Lojista é responsável pelas campanhas e mensagens de marketing que definir para seus clientes.

## 5. Com quem os dados podem ser compartilhados

Compartilhamos apenas os dados necessários para a finalidade correspondente, observando controles e obrigações aplicáveis.

| Destinatário ou categoria | Finalidade do compartilhamento |
|---|---|
| Lojista responsável pelo Pedido | Receber e atender o Pedido, preparar produtos, organizar a entrega com o motoboy que ele escolheu, contato operacional e suporte ao consumidor. |
| Motoboy vinculado à loja | Dados mínimos para retirar e entregar o Pedido, como identificação, endereço, contato operacional e status. O compartilhamento é limitado ao necessário para a entrega em curso; o motoboy é escolhido, contratado e remunerado pelo Lojista, fora do ItaSuper. |
| Processadores de pagamento e instituições financeiras indicados no fluxo | Criar cobranças, processar pagamentos, administrar subcontas, conciliar transações, repasses, estornos ou obrigações de segurança. Conforme o fluxo habilitado, podem incluir **Asaas, Woovi, Mercado Pago e AbacatePay**, ou outro fornecedor apresentado ao Usuário na própria tela de pagamento. O Pix Direto do Cliente ocorre fora da liquidação do ItaSuper. |
| Hospedagem, banco de dados, autenticação e arquivos | Provedores técnicos como Supabase e Vercel, necessários para armazenar e disponibilizar a Plataforma. |
| Notificações e diagnóstico | Provedores como Firebase/Google, OneSignal e Sentry, quando habilitados, para enviar notificações, medir estabilidade e diagnosticar falhas técnicas. |
| Geocodificação e mapas | Serviços de mapas/geocodificação, como OpenStreetMap/Nominatim, quando necessários para converter endereço em coordenadas ou calcular cobertura. |
| Mensageria | Integrações de WhatsApp e seus provedores técnicos, quando o Usuário ou Lojista habilitar a funcionalidade de comunicação. |
| Recurso Sales Coach | O conteúdo voluntariamente inserido pelo Usuário é enviado ao gateway de IA Lovable, configurado para utilizar modelo Google Gemini, exclusivamente para retornar a sugestão solicitada. |
| Autoridades, consultores ou defesa de direitos | Quando exigido por lei, ordem válida, prevenção/investigação de fraude ou necessário para exercício regular de direitos. |

O ItaSuper não vende dados pessoais. Não autorizamos o uso de dados pelos fornecedores para finalidade incompatível com o serviço prestado, ressalvadas hipóteses em que o próprio fornecedor atue como controlador sob sua política e obrigação legal, como pode ocorrer com instituições de pagamento.

## 6. Cookies, armazenamento local e notificações

### Tabela de cookies

| Nome | Finalidade | Tipo | Prazo |
|------|-----------|------|-------|
| `session` | Manter sessão do usuário logado | Essencial | Sessão |
| `cart` | Preservar itens do carrinho | Essencial | 7 dias |
| `prefs` | Lembrar preferências (tema, cidade) | Funcional | 30 dias |
| `legal_version` | Registrar versão dos termos aceitos | Essencial | 1 ano |
| `itasuper_consent` | Registrar a escolha de cookies do visitante (necessários, analytics, marketing) | Funcional | 1 ano |

Cookies essenciais não podem ser desativados sem prejudicar o funcionamento. Para os demais, o usuário pode gerenciar o consentimento no banner exibido no primeiro acesso, no centro de preferências ou na página de Política de Cookies (`/cookies`), ou nas configurações do navegador.

### Medição de uso — só com consentimento

O ItaSuper **não usa Google Analytics** (não há `_ga` nem nenhum código do Google Analytics no site). A medição de uso é feita apenas por:

| Ferramenta | O que mede | Quando liga |
|---|---|---|
| Firebase Analytics (aplicativo Android) | Uso do aplicativo: telas visitadas e eventos de uso, sem identificar o usuário por nome, e-mail ou documento | Só quando o visitante aceita a categoria **Analytics** no banner ou nas preferências |
| Vercel Analytics e Speed Insights (site) | Páginas visitadas e velocidade de carregamento, de forma agregada | Só quando o visitante aceita a categoria **Analytics** no banner ou nas preferências |

Sem o consentimento de analytics, nenhuma das duas ferramentas coleta dados — o site e o aplicativo funcionam normalmente, sem nenhuma medição. Recusar não muda nada no uso: pedidos, carrinho, login e acompanhamento continuam iguais. A escolha pode ser alterada a qualquer momento no centro de preferências ou na página de Política de Cookies (`/cookies`).


A Plataforma pode utilizar cookies, armazenamento local do navegador, armazenamento seguro do aplicativo e tecnologias semelhantes para manter sessão, lembrar preferências, preservar itens do carrinho, registrar versão de documento legal aceita, melhorar estabilidade e reduzir fraude. O Usuário pode apagar ou bloquear parte desses recursos no navegador ou dispositivo; isso pode impedir o funcionamento de recursos como autenticação, carrinho e preferências.

As notificações push dependem de permissão no sistema operacional e podem ser desativadas nas configurações do dispositivo ou do aplicativo. A desativação não impede o acesso à conta, mas o Usuário pode deixar de receber avisos de Pedido, segurança ou alterações importantes pelo canal de push. A notificação permanente do serviço de localização do motoboy, descrita na cláusula 3.1, é exigida pelo sistema operacional enquanto a coleta estiver ativa e não pode ser ocultada sem encerrar o rastreamento.

## 7. Retenção, exclusão e anonimização

### Prazos de retenção por categoria

| Categoria de dado | Prazo de retenção |
|-------------------|-------------------|
| Dados de cadastro | Enquanto a conta estiver ativa + 5 anos (obrigação fiscal) |
| Histórico de pedidos | 5 anos (obrigação fiscal/tributária) |
| Localização do motoboy | Apenas última posição (apagada ao ficar offline) |
| Logs de segurança/fraude | 6 meses (art. 13 do Marco Civil da Internet) |
| Dados de suporte/atendimento | 2 anos após encerramento do chamado |
| Backups | Até o ciclo técnico de substituição (máx. 90 dias) |


Mantemos dados pelo período necessário para as finalidades descritas nesta Política, para cumprir obrigações legais, fiscais, contábeis e regulatórias, prevenir fraude, resolver disputas, exercer direitos e manter a segurança dos sistemas. O prazo concreto pode variar conforme a categoria de dado, o tipo de conta, o Pedido e a obrigação aplicável.

A **localização do motoboy** segue a regra própria da cláusula 3.1: existe apenas a última posição conhecida, sobrescrita a cada envio e apagada quando o profissional fica offline. Não há retenção de histórico de trajeto.

Quando uma conta é excluída, o fluxo atual verifica pedidos ativos, registra uma cópia restrita de auditoria em arquivo de contas arquivadas, remove endereços salvos e identificadores de notificação, anonimiza o perfil ativo e tenta encerrar as credenciais de autenticação. Registros relacionados a pedidos, transações, aceite de documentos, prevenção a fraude, obrigações legais ou defesa de direitos podem ser preservados pelo prazo necessário. Backups podem reter cópias temporárias até serem substituídos nos ciclos técnicos de segurança. O arquivo de auditoria deve ter acesso restrito e seguir matriz interna de retenção e eliminação.

A exclusão pode ser temporariamente impedida enquanto houver Pedido ativo ou obrigação operacional pendente. Isso não impede o titular de solicitar informação sobre o tratamento ou de exercer outros direitos previstos em lei.

## 8. Direitos do titular

Nos termos da LGPD, o titular pode solicitar confirmação da existência de tratamento, acesso, correção, informação sobre compartilhamentos, anonimização, bloqueio ou eliminação quando aplicável, portabilidade, eliminação de dados tratados com consentimento, revogação de consentimento e oposição a determinados tratamentos. O titular também pode solicitar revisão de decisão tomada unicamente de forma automatizada que produza efeitos relevantes sobre seus interesses.

A confirmação e o acesso simplificado serão fornecidos imediatamente quando possível. A declaração completa observará o prazo legal de até **15 dias**. Como agente de tratamento de pequeno porte, o ItaSuper pode se valer dos prazos ampliados previstos no art. 14 da Resolução CD/ANPD nº 2/2022; quando isso ocorrer, o titular será informado da prorrogação e do motivo. Algumas solicitações podem ser limitadas por direitos de terceiros, sigilo comercial, segurança, prevenção a fraude, obrigação legal ou necessidade de preservar registros para exercício regular de direitos; nessa hipótese, explicaremos a razão de modo apropriado.

O titular pode contatar o ItaSuper por **Itasupersuporte@gmail.com**, pelo suporte ou pela funcionalidade disponível no perfil. Caso entenda que não houve tratamento adequado, pode apresentar reclamação à Autoridade Nacional de Proteção de Dados — ANPD.

## 9. Segurança e comunicação de incidentes

Adotamos medidas técnicas e organizacionais razoáveis e compatíveis com a natureza da operação para proteger dados pessoais contra acesso não autorizado, perda, alteração, divulgação ou destruição indevida. Essas medidas incluem controles de autenticação e acesso, políticas de acesso por linha de registro no banco de dados, segregação de permissões, registros de segurança, uso de conexões protegidas e limitação de exposição de dados por perfil de acesso. Como agente de tratamento de pequeno porte, o ItaSuper mantém política de segurança simplificada nos termos dos arts. 12 e 13 da Resolução CD/ANPD nº 2/2022.

Nenhum ambiente digital é inteiramente livre de risco. O Usuário também deve manter sua senha em sigilo, usar dispositivo protegido, verificar comunicações e não compartilhar códigos de acesso.

Em caso de incidente de segurança que possa acarretar risco ou dano relevante aos titulares, o ItaSuper comunicará a **ANPD e os titulares afetados** no prazo previsto no art. 6º da Resolução CD/ANPD nº 15, de 24 de abril de 2024, de **3 dias úteis** contados do conhecimento do incidente, prazo que, por sua condição de agente de pequeno porte, pode ser contado em dobro na forma do art. 14, II, da Resolução CD/ANPD nº 2/2022. As informações complementares que não estiverem disponíveis na comunicação inicial serão apresentadas em até **20 dias úteis** contados da comunicação preliminar, conforme o art. 9º da Resolução nº 15/2024. A comunicação preliminar, por si só, não exaure o dever previsto no art. 48 da LGPD. A comunicação aos titulares descreverá, em linguagem clara, a natureza dos dados afetados, os riscos envolvidos, as medidas adotadas e as recomendações de proteção.

## 10. Transferência internacional de dados

A transferência internacional de dados observa os mecanismos do art. 33 da LGPD. Os principais fornecedores com operação fora do Brasil e os mecanismos adotados:

| Fornecedor | País | Mecanismo |
|-----------|------|-----------|
| Supabase (hospedagem) | EUA | Cláusulas contratuais padrão |
| Vercel (hospedagem) | EUA | Cláusulas contratuais padrão |
| Google/Firebase (notificações, mapas) | EUA | Cláusulas contratuais padrão |
| Lovable/Gemini (IA Sales Coach) | EUA | Cláusulas contratuais padrão |


Alguns fornecedores tecnológicos podem processar ou armazenar dados fora do Brasil. Quando houver transferência internacional de dados pessoais, o ItaSuper buscará utilizar mecanismo admitido pela LGPD e pelas normas da ANPD, como decisão de adequação, cláusulas-padrão ou outra salvaguarda aplicável ao caso. O titular pode solicitar informações gerais sobre as categorias de destinatários e o tratamento envolvido pelo canal de privacidade.

## 11. Crianças e adolescentes

A Plataforma não é destinada a menores de 16 anos. Adolescentes entre 16 e 18 anos devem utilizar a Plataforma com assistência e responsabilidade de pais ou responsáveis, conforme a legislação aplicável. Caso tomemos conhecimento de tratamento inadequado de dados de criança ou adolescente, adotaremos as providências cabíveis, inclusive restrição de conta e análise de eliminação ou anonimização quando aplicável.

## 12. Atualizações desta Política

Podemos atualizar esta Política para refletir mudanças legais, tecnológicas, de segurança ou de serviços. Quando a alteração for relevante, comunicaremos por meio razoável, como aviso na Plataforma, e-mail, notificação ou pedido de novo aceite, quando aplicável. A versão vigente e o histórico relevante de alterações ficam disponíveis na Plataforma.

## 13. Contato

**Responsável pelo canal de privacidade:** Renner Vinicius Dias
**Assuntos de privacidade e proteção de dados:** Itasupersuporte@gmail.com · WhatsApp **+55 22 99279-6291**
**Suporte geral:** canais disponíveis na Plataforma
**Controlador:** Renner Vinicius Dias (MEI) — CNPJ 66.155.289/0001-26 — Rua São Francisco, 635, Itatinga/SP.

**Última atualização:** 21 de novembro de 2026. **Vigência:** a partir de 21 de novembro de 2026, observadas as bases legais e os direitos previstos na legislação aplicável.

---

### Referências legais consultadas

- Lei nº 13.709/2018 — Lei Geral de Proteção de Dados Pessoais: https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm
- Resolução CD/ANPD nº 2, de 27 de janeiro de 2022 — agentes de tratamento de pequeno porte: https://www.in.gov.br/web/dou/-/resolucao-cd/anpd-n-2-de-27-de-janeiro-de-2022-376562019
- Resolução CD/ANPD nº 15, de 24 de abril de 2024 — comunicação de incidente de segurança: https://www.gov.br/anpd/pt-br/assuntos/comunicacao-de-incidentes-de-seguranca-cis
- ANPD — Direito dos Titulares: https://www.gov.br/anpd/pt-br/assuntos/titular-de-dados-1/direito-dos-titulares
- ANPD — Transferência Internacional de Dados: https://www.gov.br/anpd/pt-br/assuntos/assuntos-internacionais/transferencia-internacional-de-dados


## Histórico de versões

| Versão | Vigência | Principais alterações |
|--------|----------|----------------------|
| 6.8 | 21/11/2026 | §6 corrigido: removido `_ga` (não há Google Analytics no site); listados Firebase Analytics e Vercel Analytics, só com consentimento; criada a página de Política de Cookies (`/cookies`) e o banner de consentimento |
| 6.7 | 15/10/2026 | Ajustes de redação; detalhamento de cookies, transferência internacional e retenção |
| 6.6 | 13/09/2026 | Versão anterior |
$privacy_v68$,
  'Privacidade 6.8 servida no site desde 21/11/2026 sem registro formal; arquivada na publicação da 6.9.', false)
ON CONFLICT (kind, version) DO UPDATE SET content_md = EXCLUDED.content_md, summary = EXCLUDED.summary, is_current = false;

UPDATE public.legal_documents SET is_current = false WHERE is_current = true;

WITH new_terms AS (
  INSERT INTO public.legal_documents (kind, version, version_num, effective_date, content_md, summary, is_current)
  VALUES ('terms', '7.0', 700, '2027-01-18T03:00:00Z', $terms_v70$# Termos de Uso do ItaSuper

**Versão 7.0 — publicada em 19 de dezembro de 2026, vigente a partir de 18 de janeiro de 2027.** Para cadastros novos, esta versão vale desde o aceite no cadastro. Para quem já usa a plataforma, ela entra em vigor na data acima, com aviso prévio no painel; até lá, valem as condições da versão anterior nos pontos em que houver diferença.

> Resumo honesto: hoje o ItaSuper vende o **Somente PDV** (ponto de venda de
> balcão) por R$ 120/mês, com 7 dias de teste grátis sem cartão. O delivery
> (plano Essencial) está **em breve**, com lista de espera — ainda não está
> à venda. Pix, cartão e dinheiro no PDV são **registro manual** do que a
> loja recebeu. O ItaSuper emite **cupom não fiscal**; não emite NFC-e,
> NF-e nem SAT.

## 1. Quem somos e o que estes Termos cobrem

O ItaSuper é uma plataforma de software para lojas. Estes Termos valem para
quem cria conta de lojista e usa o painel, o PDV e, quando lançarem, os
recursos de delivery. Ao criar a conta, você aceita estes Termos e a
Política de Privacidade. O aceite é registrado com versão, data e hora.

O ItaSuper é operado por **Renner Vinicius Dias (MEI), CNPJ 66.155.289/0001-26, Rua São Francisco, 635, Itatinga/SP**. Contato: Itasupersuporte@gmail.com e WhatsApp +55 22 99279-6291.

## 2. O que está disponível hoje e o que é futuro

- **Disponível hoje:** Somente PDV — venda de balcão, produtos, estoque,
  caixa (abertura, sangria, suprimento, fechamento cego), operadores com
  PIN, relatórios, financeiro da gaveta e do mês, código de barras.
- **Em breve (não está à venda):** delivery pelo plano Essencial — vitrine,
  link da loja, pedidos, bot de WhatsApp do lojista, aplicativo do cliente
  e do motoboy. Enquanto não lançar, vale apenas a lista de espera. Preço
  de referência do Essencial quando lançar: R$ 89,90/mês + R$ 0,99 por
  entrega (ver cláusula 5). Preço de referência pode mudar antes do
  lançamento; o preço que vale é o exibido na contratação.
- Recursos marcados como "em breve" não fazem parte do plano contratado e
  não geram direito a reembolso pela ausência.

## 3. Conta, cadastro e responsabilidade

- O cadastro pede dados verdadeiros da loja e do responsável, incluindo
  CPF ou CNPJ. Um documento só ganha um período de teste (cláusula 4).
- Cadastro e atuação como lojista ou motoboy exigem **18 anos ou mais** e
  capacidade civil para as obrigações assumidas. Conta de cliente menor de
  idade só com assistência e responsabilidade dos pais ou responsáveis,
  conforme a legislação aplicável.
- Você é responsável pelas senhas e pelos PINs de gerente e de operadores
  da sua loja. Ação feita com PIN válido é considerada autorizada pela
  loja e fica registrada na Auditoria do PDV.
- Operador comum vende; ações sensíveis (preço, custo, estoque, relatórios
  com lucro, financeiro, configurações, sangria, suprimento, desconto
  acima do limite) pedem PIN do gerente. Configurar operadores e PINs é
  responsabilidade da loja.

## 4. Teste grátis (trial) do Somente PDV

- **7 dias grátis, sem cartão** e sem cobrança automática ao fim.
- Avisamos no **dia 5** e no **último dia** do teste.
- Ao fim dos 7 dias, você escolhe: assinar pagando a mensalidade por Pix
  ou **encerrar sem dever nada**. Não há conversão automática nem dívida
  pelo período de teste.
- **Um teste por CPF/CNPJ.** Documento que já usou o teste não ganha
  outro; nesse caso o PDV só libera após o pagamento da mensalidade.
- Caixa aberto quando o teste expira pode terminar a venda, a sangria e o
  fechamento; abrir novo caixa pede assinatura ativa. Seus dados ficam
  guardados conforme a Política de Privacidade e a cláusula 10.

## 5. Preços, taxa por entrega e o que "sem comissão" significa

- **Somente PDV: R$ 120/mês fixos.** Sem taxa por venda e sem taxa por
  entrega — no balcão não há entrega do ItaSuper.
- **Essencial (quando lançar): R$ 89,90/mês + R$ 0,99 por entrega**
  concluída. A taxa de R$ 0,99 é paga **pelo cliente final por padrão** e
  aparece discriminada para ele antes de confirmar o pedido; a loja pode
  configurar dividir meio a meio ou absorver a taxa, e nesse caso o valor
  acumula para repasse semanal ao ItaSuper: a cobrança é gerada às
  segundas-feiras quando o saldo acumulado atinge **R$ 150,00 ou mais**;
  saldo de **R$ 500,00 ou mais**, ou mais de 30 dias sem pagamento, pode
  bloquear novos pedidos até a regularização. Pedido cancelado não gera a
  taxa; taxa cobrada de pedido cancelado é estornada no repasse seguinte.
- O ItaSuper **não cobra comissão sobre o valor da venda**. Isso não
  esconde a taxa de R$ 0,99 por entrega do Essencial, descrita acima.
- **O cliente paga 100% à loja.** Não existe divisão automática (split) de
  pagamento: a loja recebe tudo e repassa ao ItaSuper apenas o que for
  devido (mensalidade e, no Essencial, a taxa quando absorvida/dividida).
- **A entrega é sempre da loja**: o ItaSuper não oferece motoboy, não
  contrata entregador e a taxa de entrega cobrada do cliente é da loja,
  nunca ganho do ItaSuper.
- O ItaSuper **não garante cliente novo, volume de pedidos nem
  faturamento**. A plataforma organiza a operação; trazer cliente é da
  loja.

## 6. Assinatura, vencimento, suspensão e cancelamento

- A mensalidade é paga por **Pix** (cobrança gerada pelo ItaSuper via
  provedor de pagamentos). Não há débito automático em cartão.
- O vencimento é o mesmo dia do mês da primeira cobrança (ex.: pagou dia
  31, no mês seguinte vence no último dia do mês).
- Sem pagamento após o vencimento, o acesso pode ser suspenso para abrir
  novo caixa, mantidos os dados e o acesso de leitura ao plano e à
  exportação. Pagando, o acesso volta.
- Você pode cancelar quando quiser, sem multa. Cancelamento não gera
  reembolso proporcional do mês já pago, salvo disposição legal em
  contrário. O comprovante do Pix é o registro do pagamento da
  mensalidade; documento fiscal da mensalidade, quando exigível, é
  emitido conforme a obrigação aplicável.
- Reajuste de preço só com aviso prévio de pelo menos 30 dias e vale a
  partir do ciclo seguinte; se não concordar, você pode cancelar antes da
  vigência do novo preço.

## 7. Pagamentos no PDV são registro manual

- Dinheiro, Pix, cartão e fiado no PDV são **formas de recebimento da
  loja registradas manualmente** pelo operador. O ItaSuper não processa,
  não confirma e não concilia esses pagamentos: não há QR Code de Pix do
  ItaSuper no balcão, não há confirmação automática de Pix nem de cartão.
- Conferir se o Pix caiu, se o comprovante é verdadeiro, se o cartão foi
  aprovado e tratar estorno, chargeback e divergência é responsabilidade
  da loja com o seu banco/maquininha.
- Fiado é crédito que a loja concede ao cliente dela; o ItaSuper só
  registra. Cobrar o fiado é da loja.

## 8. Fiscal: cupom não fiscal, sem NFC-e

- O ItaSuper emite **cupom não fiscal** de venda. **Não emite NFC-e, NF-e
  nem SAT** enquanto não houver integração fiscal anunciada.
- A obrigação fiscal da venda é da loja. Se a sua operação exige nota
  fiscal eletrônica, você precisa de solução fiscal própria; o ItaSuper
  pode exportar os dados de venda para o seu contador.
- Cadastro de produto (NCM, alíquota, preço, custo) é responsabilidade da
  loja.

## 9. Operação do PDV, disponibilidade e suporte

- Trabalhamos para manter o serviço disponível, mas **não prometemos SLA
  de disponibilidade** nem operação ininterrupta. Manutenções programadas
  serão avisadas quando possível.
- O PDV guarda catálogo e fila de vendas no aparelho para vender sem
  internet com caixa já aberto; a sincronização ocorre quando a conexão
  volta. Pix não funciona offline. Aparelho perdido com vendas ainda não
  sincronizadas pode perder essas vendas.
- Backup: mantemos cópias de segurança da base conforme a Política de
  Privacidade, sem garantia de restauração de dado apagado pela loja.
- Suporte por Itasupersuporte@gmail.com e WhatsApp +55 22 99279-6291, em horário comercial, sem prazo garantido de
  resposta.

## 10. Saída, exportação e exclusão

- Ao cancelar ou encerrar, você pode exportar produtos, clientes, vendas,
  estoque e financeiro em formato aberto (CSV) pelo painel, enquanto a
  conta estiver ativa, ou pedindo ao suporte após o encerramento.
- Após o encerramento, os dados são excluídos ou anonimizados nos prazos
  da Política de Privacidade, ressalvadas obrigações legais de guarda.

## 11. Delivery futuro: WhatsApp, app do cliente e motoboy

Cláusulas que só valem quando o delivery lançar e forem aceitas na
contratação do Essencial:

- **Bot de WhatsApp:** o atendimento automatizado se identifica como
  automatizado, oferece transferência para humano e respeita pedidos de
  parada (opt-out). O número é do lojista; uso para spam é proibido e pode
  gerar bloqueio do número pela Meta, risco que é do lojista. Conversas
  ficam retidas conforme a Política de Privacidade e servem como registro
  do pedido.
- **App do cliente:** o formato (aplicativo, página web ou link) e a
  necessidade de conta serão declarados na tela de contratação quando o
  delivery lançar. O PIN de entrega é gerado por pedido, tem tentativas
  limitadas e deve ser informado só ao entregador na entrega;
  entregar a terceiro/portaria é decisão do cliente. Se a loja habilitar
  modo que exibe o PIN ao entregador, o PIN sozinho não serve como prova
  isolada de recebimento.
- **Motoboy:** é da loja ou contratado por ela; não há vínculo de emprego
  com o ItaSuper. Localização é coletada durante a entrega para
  acompanhamento, conforme a Política de Privacidade.

## 12. Uso proibido e produtos regulados

É proibido usar a plataforma para fraude, spam, venda de produto ilegal ou
sem autorização, e violar direitos de terceiros. Álcool e produtos
regulados só podem ser vendidos a maiores de idade, com verificação pela
loja/entregador na entrega. Podemos suspender conta que viole estes
Termos, com aviso quando cabível.

## 13. Limitação de responsabilidade

Na medida permitida por lei, o ItaSuper não responde por: venda perdida
por falta de internet/energia do aparelho da loja, pagamento manual não
conferido, obrigação fiscal da loja, entrega feita pela loja, bloqueio de
número de WhatsApp por uso indevido e dado cadastrado errado pela loja.
Nada nestes Termos limita direito que a lei não permite limitar.

## 14. Mudanças destes Termos e aceite

- Cada versão tem número e data de vigência. Mudança relevante é avisada
  com antecedência e pode pedir novo aceite no painel antes de continuar
  usando.
- O aceite de cada versão é registrado com usuário, loja, versão, data e
  hora.
- Histórico de versões:

| Versão | Vigência | Principais alterações |
|---|---|---|
| 7.0 | 18/01/2027 (publicada em 19/12/2026) | Somente PDV como oferta atual, trial de 7 dias, Essencial em breve, Pix/cartão manuais, cupom não fiscal sem NFC-e |
| 6.9 | Servida no site em dezembro de 2026 | Remoção da taxa de Pix online extinta |
| 6.8 | 21/10/2026 | Somente PDV a R$ 120/mês na tabela comercial |
| 6.6 | 13/09/2026 | Software de coordenação lojista–motoboy; regra de alteração da taxa por entrega |

## 15. Lei e foro

Estes Termos seguem a lei brasileira. Para relações de consumo, será
respeitado o foro do domicílio do consumidor e as normas protetivas
aplicáveis. Para relações empresariais, eventual foro contratual
observará a legislação e a validade da relação concreta.

## 16. Atendimento

Dúvidas, solicitações e reclamações: suporte na plataforma, Itasupersuporte@gmail.com e WhatsApp +55 22 99279-6291.
$terms_v70$,
    'Termos 7.0 publicados em 19/12/2026, vigentes em 18/01/2027: Somente PDV como oferta atual com trial de 7 dias, Essencial em breve, pagamentos manuais e cupom não fiscal sem NFC-e.', true)
  ON CONFLICT (kind, version) DO UPDATE SET content_md = EXCLUDED.content_md, summary = EXCLUDED.summary,
    effective_date = EXCLUDED.effective_date, is_current = true
  RETURNING id
)
, del_old AS (
  DELETE FROM public.legal_document_changes WHERE document_id IN (SELECT id FROM new_terms) RETURNING 1
)
INSERT INTO public.legal_document_changes (document_id, section, change_type, summary, legal_basis, audience, display_order)
SELECT new_terms.id, v.section, v.change_type, v.summary, v.legal_basis, v.audience, v.display_order
FROM new_terms CROSS JOIN (VALUES ('Oferta atual e futuro', 'modified', 'Somente PDV (R$ 120/mês) é a oferta disponível, com 7 dias de teste grátis sem cartão, aviso no dia 5 e no último dia, sem cobrança automática e um teste por CPF/CNPJ. O delivery pelo plano Essencial está em breve, com lista de espera e preço de referência de R$ 89,90/mês + R$ 0,99 por entrega quando lançar.', 'CDC, arts. 6º, III, 31 e 46', ARRAY['lojista']::text[], 10),
('Taxa por entrega e repasse', 'modified', 'A taxa de R$ 0,99 por entrega do Essencial é paga pelo cliente final por padrão, discriminada antes da confirmação, com rateio configurável pela loja. Cobrança do acumulado às segundas quando o saldo atinge R$ 150 ou mais; bloqueio a partir de R$ 500 ou mais de 30 dias sem pagamento. Sem comissão sobre o valor da venda, sem esconder a taxa.', 'CDC, arts. 6º, III, 31 e 46', ARRAY['lojista']::text[], 20),
('Pagamentos manuais e fiscal', 'added', 'Pix, cartão, dinheiro e fiado no PDV são registro manual do recebimento da loja, sem processamento nem conciliação automática pelo ItaSuper. O ItaSuper emite cupom não fiscal e não emite NFC-e, NF-e nem SAT; a obrigação fiscal da venda é da loja.', 'CDC, arts. 6º, III e 31', ARRAY['lojista']::text[], 30),
('Operação, saída e suporte', 'modified', 'Sem SLA de disponibilidade prometido; offline do PDV com limites escritos; exportação de produtos, clientes, vendas, estoque e financeiro em CSV; cancelamento sem multa e sem reembolso proporcional do mês pago, salvo disposição legal.', 'CDC, arts. 6º, III e 51', ARRAY['lojista']::text[], 40),
('Delivery futuro', 'added', 'Bot de WhatsApp, aplicativo do cliente, PIN de entrega e motoboy são cláusulas do delivery futuro e só valem no lançamento do Essencial, com identificação de atendimento automatizado, opt-out e transferência para humano.', 'LGPD; CDC, art. 31', ARRAY['all']::text[], 50)) AS v(section, change_type, summary, legal_basis, audience, display_order);

WITH new_privacy AS (
  INSERT INTO public.legal_documents (kind, version, version_num, effective_date, content_md, summary, is_current)
  VALUES ('privacy', '6.9', 690, '2027-01-18T03:00:00Z', $privacy_v69$# Política de Privacidade do ItaSuper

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
$privacy_v69$,
    'Privacidade 6.9 publicada em 19/12/2026, vigente em 18/01/2027: papéis por fluxo, subprocessadores reais, retenção e cookies 1.0.', true)
  ON CONFLICT (kind, version) DO UPDATE SET content_md = EXCLUDED.content_md, summary = EXCLUDED.summary,
    effective_date = EXCLUDED.effective_date, is_current = true
  RETURNING id
)
, del_old AS (
  DELETE FROM public.legal_document_changes WHERE document_id IN (SELECT id FROM new_privacy) RETURNING 1
)
INSERT INTO public.legal_document_changes (document_id, section, change_type, summary, legal_basis, audience, display_order)
SELECT new_privacy.id, v.section, v.change_type, v.summary, v.legal_basis, v.audience, v.display_order
FROM new_privacy CROSS JOIN (VALUES ('Papéis e bases legais', 'modified', 'Matriz controlador/operador por fluxo (conta do lojista, operação do PDV, cliente final, motoboy, marketing e lista de espera), base legal por finalidade e consentimento de marketing separado do aceite dos Termos.', 'LGPD, arts. 7º e 11', ARRAY['all']::text[], 10),
('Subprocessadores', 'modified', 'Lista atualizada de fornecedores que processam dados para operar o serviço, incluindo pagamentos, mensageria, diagnóstico de erros com gravação de sessão, geocodificação, IA assistida e atualização do aplicativo.', 'LGPD, arts. 6º, VI, 33 e 39', ARRAY['all']::text[], 20),
('Localização e retenção', 'modified', 'Localização do motoboy é só a última posição, apagada ao ficar offline, sem histórico de trajeto. Prazos de referência de retenção por categoria e canal de direitos sem conta.', 'LGPD, arts. 6º, 15, 16 e 18', ARRAY['all']::text[], 30),
('Cookies e medição de visitas', 'modified', 'Política de Cookies 1.0 com inventário real do armazenamento local; medição de uso, incluindo a medição própria de visitas, só com consentimento de analytics. Sem Google Analytics e sem pixel de marketing hoje.', 'LGPD, arts. 7º, I, e 8º', ARRAY['all']::text[], 40)) AS v(section, change_type, summary, legal_basis, audience, display_order);

INSERT INTO public.legal_documents (kind, version, version_num, effective_date, content_md, summary, is_current)
VALUES ('cookies', '1.0', 100, '2027-01-18T03:00:00Z', $cookies_v10$# Política de Cookies do ItaSuper

**Versão 1.0 — publicada em 19 de dezembro de 2026, vigente a partir de 18 de janeiro de 2027** (alinhada à Política de Privacidade 6.9).

Cookies e armazenamento local são pequenos registros no seu aparelho. No
ItaSuper eles servem para manter você logado, lembrar preferências, guardar
a fila offline do PDV e, só com seu consentimento, medir uso.

## Inventário

| Nome/tipo | Fornecedor | Duração | Finalidade | Consentimento |
|---|---|---|---|---|
| `sb-…-auth-token` (armazenamento local) | Supabase (ItaSuper) | Sessão/renovação | Manter login seguro | Essencial |
| `cart_items` (armazenamento local) | ItaSuper | Até limpar/concluir | Preservar itens do carrinho | Essencial |
| `itasuper_consent` (armazenamento local) | ItaSuper | Até revogar | Guardar sua escolha de cookies | Essencial |
| Preferências do PDV (ex.: Lista/Cards por loja, catálogo e fila offline) | ItaSuper | Até limpar/atualizar | Operação do caixa, inclusive offline | Essencial |
| `visitor_hash` (armazenamento local) | ItaSuper | Até revogar/limpar | Medição própria de visitas às páginas, de forma agregada | Só com consentimento de analytics |
| Analytics (Firebase no aplicativo; Vercel Analytics/Speed Insights no site) | Google/Vercel | Conforme o fornecedor | Medir uso de forma agregada | Só com consentimento |

Hoje **não usamos Google Analytics nem pixel de marketing**. A categoria
marketing do banner existe para o futuro e, sem consentimento, nada dela
coleta. Sem consentimento de analytics, nossa medição própria de visitas
também não roda.

Não usamos cookie para vender dado pessoal. Você pode rever ou revogar o
consentimento no banner/preferências de cookies e limpar os dados do site
no navegador; limpar dados do PDV pode apagar fila offline ainda não
sincronizada.

Dúvidas sobre privacidade: Itasupersuporte@gmail.com e WhatsApp +55 22 99279-6291. ItaSuper — Renner Vinicius Dias (MEI), CNPJ 66.155.289/0001-26, Rua São Francisco, 635, Itatinga/SP.
$cookies_v10$,
  'Política de Cookies 1.0 publicada em 19/12/2026, vigente em 18/01/2027: inventário real, medição de visitas só com consentimento, sem pixel de marketing.', true)
ON CONFLICT (kind, version) DO UPDATE SET content_md = EXCLUDED.content_md, summary = EXCLUDED.summary,
  effective_date = EXCLUDED.effective_date, is_current = true;

CREATE OR REPLACE FUNCTION public.fill_terms_acceptance_proof()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE _headers jsonb;
BEGIN
  IF NEW.terms_document_id IS NULL THEN
    SELECT id INTO NEW.terms_document_id FROM public.legal_documents
    WHERE kind = 'terms' AND version = NEW.terms_version LIMIT 1;
  END IF;
  IF NEW.privacy_document_id IS NULL THEN
    SELECT id INTO NEW.privacy_document_id FROM public.legal_documents
    WHERE kind = 'privacy' AND version = NEW.privacy_version LIMIT 1;
  END IF;
  IF NEW.ip_address IS NULL OR NEW.ip_address = '' THEN
    BEGIN
      _headers := current_setting('request.headers', true)::jsonb;
      NEW.ip_address := NULLIF(split_part(COALESCE(_headers->>'x-forwarded-for', ''), ',', 1), '');
    EXCEPTION WHEN OTHERS THEN
      NEW.ip_address := NULL;
    END;
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_fill_terms_acceptance_proof ON public.terms_acceptance;
CREATE TRIGGER trg_fill_terms_acceptance_proof
  BEFORE INSERT ON public.terms_acceptance
  FOR EACH ROW EXECUTE FUNCTION public.fill_terms_acceptance_proof();

COMMIT;
