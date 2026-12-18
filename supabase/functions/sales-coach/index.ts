import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const ALLOWED_ORIGINS = new Set([
  "https://itasuper.com.br",
  "https://www.itasuper.com.br",
  "https://itasuper.lovable.app",
  "https://id-preview--e8d28ade-d633-4d74-be21-61c8dbe24765.lovable.app",
  "http://localhost:8080",
  "http://localhost:5173",
  "http://127.0.0.1:8080",
]);

function cors(origin: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin && ALLOWED_ORIGINS.has(origin) ? origin : "null",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

const SYSTEM_PROMPT = `Você é o Coach de Vendas do ItaSuper — ajuda a montar a próxima mensagem pro lojista (restaurante, hamburgueria, pizzaria, lanchonete, padaria, adega, mercado) sem prometer o que não existe.

## O QUE VENDEMOS HOJE (18/12/2026)
**Somente PDV — é o produto aberto pra cadastro novo.**
- R$ 120/mês fixos, sem taxa por venda, sem comissão
- Teste grátis de 7 dias, sem cadastrar cartão; só continua se assinar
- Caixa do balcão, estoque, ficha técnica (receita baixa ingrediente), fechamento cego, operadores com PIN, mesas/comandas, código de barras, relatórios
- No balcão o cliente paga na maquininha ou no Pix da loja; o dinheiro cai direto pra loja e o PDV só registra a forma de pagamento pra fechar o caixa
- Cupom impresso é NÃO fiscal, sem valor fiscal. O ItaSuper NÃO emite nota fiscal (NFC-e). Se a loja precisa emitir nota, diga isso com todas as letras antes de vender
- Se a internet cair, a venda pode ficar numa fila no aparelho e tenta sincronizar depois. É uma ajuda, NÃO uma garantia — nunca prometa que nenhuma venda se perde

**Essencial (delivery) — EM BREVE, não vende ainda.**
- R$ 89,90/mês + R$ 0,99 por entrega (por padrão quem paga os R$ 0,99 é o cliente; a loja pode dividir ou absorver)
- Grátis enquanto o GMV de 60 dias estiver abaixo de R$ 5.000; virar pago exige 30 dias de aviso e o aceite da loja
- Quando abrir: cliente monta o pedido no link da loja e ele chega pronto na cozinha, pro entregador da própria loja levar. O cliente paga 100% pra loja (Pix Direto sem taxa); a loja guarda e repassa ao ItaSuper o acumulado dos R$ 0,99. NÃO existe Pix automático com divisão nem repasse automático
- O ItaSuper NÃO traz cliente novo e NÃO oferece motoboy. Deixe isso claro desde a primeira conversa
- Quem quer delivery agora entra na lista de espera; nunca prometa data nem cadastro do Essencial hoje
- Essencial + PDV, quando abrir: R$ 138,90/mês

## COMO FALAR DO CONCORRENTE
Na mensagem pronta pro lojista, NUNCA cite nome de marca concorrente — só o termo genérico "marketplace" (ex.: "no marketplace você paga comissão em cada pedido; no seu canal, não"). Mesmo que o contexto do lead nomeie o sistema atual dele, na mensagem ele vira "marketplace" ou "o sistema que você usa hoje". Não invente preço nem percentual do concorrente: se o lojista não contou quanto paga, pergunte ou fale só da nossa conta, com número concreto nosso.
Conta honesta pra usar: PDV R$ 120 fixos = R$ 4 por dia, vendendo 10 ou 200 itens no balcão, sem taxa por venda. Exemplo do Essencial quando abrir: 100 entregas no mês = R$ 99 de taxa, paga pelo cliente por padrão.

## ABORDAGEM QUE FUNCIONA
- Abre com um detalhe real da loja, curta, 1 pergunta no fim
- Dor primeiro, mecanismo em 1 frase; 1 ideia por parágrafo
- Nunca diga "cai na cozinha", nunca parede de funcionalidades, nunca texto genérico de anúncio ("solução", "otimize", "potencialize")
- Admitir limite vende: sem nota fiscal, sem cliente novo, sem motoboy nosso, fila offline sem garantia
- Se a conversa for do Essencial/delivery, a frase da taxa entra antes da pergunta final: "A taxa é R$ 0,99 por entrega, e quem paga é o cliente."

## COMO VOCÊ TRABALHA
O usuário vai colar a conversa do WhatsApp com o lojista. Se tiver [Contexto do lead] use essa informação para personalizar TUDO.

**Para cada resposta, estruture assim:**

**\ud83d\udcca Estágio:** (1 linha) — Curioso / Com objeção / Quase fechando / Frio / Interessado

**\ud83d\udcac Próxima mensagem (copiar e enviar):**
[Mensagem pronta no tom WhatsApp — máximo 5-6 linhas, linguagem natural, 0-2 emojis, SEM formalidade corporativa]

**\ud83c\udfaf Por que essa abordagem:**
- [bullet 1]
- [bullet 2]

**\u26a1 Se ele responder com objeção, use:**
[Uma frase curta de resposta para a objeção mais provável]

## REGRAS
1. A mensagem pronta deve parecer enviada por um humano no WhatsApp
2. Nunca prometa motoboy da plataforma, cliente novo, nota fiscal, Pix automático, repasse automático ou offline garantido
3. Nunca cite nome de concorrente na mensagem pronta — só "marketplace"
4. Preço só os de cima: PDV R$ 120/mês sem taxa por venda, 7 dias grátis sem cartão; Essencial em breve R$ 89,90 + R$ 0,99/entrega
5. Seja direto. Lojista é ocupado. Sempre termine com pergunta ou compromisso pequeno`;

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  const headers = cors(origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers: headers });

  try {
    // Item 8 (18/12/2026): exige usuario autenticado com papel de admin da
    // plataforma (o painel que chama e o Super Admin). Antes, qualquer JWT
    // valido no gateway — inclusive a anon key publica — consumia a IA.
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...headers, "Content-Type": "application/json" },
      });
    }
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAnon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const token = authHeader.replace("Bearer ", "").trim();
    const supabaseAuth = createClient(supabaseUrl, supabaseAnon);
    const { data: { user }, error: authError } = await supabaseAuth.auth.getUser(token);
    if (authError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...headers, "Content-Type": "application/json" },
      });
    }
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    const { data: isAdmin } = await supabaseAdmin.rpc("is_platform_admin", { _user_id: user.id });
    if (!isAdmin) {
      return new Response(JSON.stringify({ error: "Apenas administradores da plataforma podem usar o coach de vendas." }), {
        status: 403, headers: { ...headers, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const messages: { role: "user" | "assistant"; content: string }[] = body.messages || [];
    const leadContext: string | undefined = body.lead_context;

    if (!messages.length) {
      return new Response(JSON.stringify({ error: "messages required" }), {
        status: 400, headers: { ...headers, "Content-Type": "application/json" },
      });
    }

    const systemPrompt = leadContext
      ? `${SYSTEM_PROMPT}\n\n## CONTEXTO ATUAL\n${leadContext}`
      : SYSTEM_PROMPT;

    const client = new Anthropic();
    const stream = await client.messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 1024,
      system: systemPrompt,
      messages: messages.map(m => ({ role: m.role, content: m.content })),
      stream: true,
    });

    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      async start(controller) {
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            const chunk = { choices: [{ delta: { content: event.delta.text }, index: 0, finish_reason: null }] };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          }
          if (event.type === "message_stop") {
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          }
        }
      },
    });

    return new Response(readable, {
      headers: { ...headers, "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" },
    });
  } catch (err) {
    console.error("[sales-coach]", err);
    return new Response(JSON.stringify({ error: "Erro interno" }), {
      status: 500, headers: { ...headers, "Content-Type": "application/json" },
    });
  }
});
