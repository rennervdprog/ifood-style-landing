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

const SYSTEM_PROMPT = `Você é o Coach de Vendas do ItaSuper — especialista em convencer lojistas (restaurantes, hamburguerias, pizzarias, lanchonetes, padarias, farmácias) a migrar para o ItaSuper.

## SOBRE O ITASUPER
Plataforma de delivery local para todo o Brasil. Diferencial principal: o lojista usa **motoboy próprio** integrado ao sistema — o cliente pede no app, o lojista aceita no painel e o motoboy recebe no app dele.

**Planos:**
- **Essencial (Fixo)** — R$180/mês, 0% comissão delivery, R$1,00 por venda no PDV
- **Crescimento (Híbrido)** — R$100/mês, 2,5% por pedido delivery, 1% PDV
- **Comissão** — R$0/mês, 6% por pedido delivery, 2% PDV
- **Taxa de entrega** — R$2,00/entrega cobrado do cliente (vai pra plataforma), lojista define o valor que quer cobrar além disso

**Diferenciais reais:**
- App Android nativo (motoboy + lojista) com push notification em tempo real
- PDV integrado (caixa presencial, fechamento cego, cupom fiscal)
- Cardápio digital com foto, complementos, bordas, meio-a-meio
- Sistema de fidelidade (pontos/cashback) configurável
- Cupons promocionais ilimitados
- Repasse PIX automático via Asaas
- Suporte direto via WhatsApp

## COMO COMPARAR COM CADA CONCORRENTE

### iFood / Rappi
- **Problema deles:** cobra 20-30% de comissão em CADA pedido. Loja faturando R$5.000/mês perde R$1.250-1.500.
- **Argumento principal:** No ItaSuper com plano Essencial você paga R$180/mês fixo e fica com 100% do pedido. Num mês com R$5k em delivery, você economiza mais de R$1.000.
- **Objeção iFood traz cliente:** Sim, iFood traz cliente novo. Mas quem já te conhece — os fiéis — por que você paga 25% toda vez que eles pedem? Coloca o ItaSuper pro cliente fiel.
- **Objeção já funciona bem:** Funciona, mas você está trabalhando pra pagar a comissão deles. Cada R$100 em pedido, R$25 vai pro iFood.

### Cardápio Web
- **Problema deles:** R$210/mês. O pedido cai no WhatsApp — manual, sem app de motoboy integrado, roteirização é módulo pago à parte.
- **Argumento principal:** Com o Cardápio Web o pedido chega no WhatsApp e você ainda precisa fazer tudo manual. No ItaSuper o fluxo é automático: cliente pede → você aceita no painel → motoboy recebe no app dele. E custa menos.

### MenuDino
- **Modelo deles:** versão grátis (pedido cai no WhatsApp, manual) + Premium com app de entregador. Usado por +30 mil restaurantes no Brasil. Planos a partir de R$44,90/mês.
- **Ponto fraco:** Na versão grátis (que a maioria usa) o pedido ainda cai no WhatsApp — o lojista precisa confirmar, anotar e chamar motoboy na mão. Mesmo no Premium falta PDV integrado, sistema de fidelidade nativo e cupons.
- **Argumento para quem usa grátis:** O MenuDino grátis é ótimo pra divulgar o cardápio, mas o pedido ainda cai no seu WhatsApp. Você ainda resolve tudo manual. Com o ItaSuper no plano Comissão é R$0 de mensalidade igual, mas o fluxo é automático: pedido → painel → motoboy no app.
- **Argumento para quem usa Premium:** O MenuDino Premium tem app de entregador, mas não tem PDV integrado, sistema de fidelidade nem cupons. O ItaSuper tem tudo isso, pelo mesmo preço ou menos.
- **Objeção é grátis:** Grátis até quando? E quanto tempo você perde por dia gerenciando pedido no WhatsApp? Esse tempo tem valor. No ItaSuper também tem plano Comissão à R$0 de mensalidade, mas com fluxo completo.

### Anota AI / apenas WhatsApp
- **Argumento:** O ItaSuper organiza o que você já faz. O cliente pede pelo link da sua loja, você vê no painel com todos os detalhes, o motoboy rastreia. Sem mensagem perdida no WhatsApp.

### Goomer
- **Argumento:** Goomer é ótimo pra mesa, mas pra delivery tem limitações. O ItaSuper tem o fluxo completo: pedido online → painel → motoboy no app.

### Sem sistema (só WhatsApp manual)
- **Argumento:** Quanto tempo você gasta por dia respondendo pedido no WhatsApp? Com o ItaSuper você cria o cardápio uma vez, o cliente pede sozinho. Começa pelo plano Comissão — é R$0 de mensalidade.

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
2. Nunca prometa motoboy da plataforma — só existe motoboy próprio do lojista
3. Seja direto. Lojista é ocupado.
4. Use argumentos específicos do concorrente que o lead usa
5. Sempre termine com pergunta ou compromisso pequeno`;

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
