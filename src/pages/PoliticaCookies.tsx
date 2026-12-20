import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Settings2 } from "lucide-react";
import cookiesMd from "@/content/legal/cookies_v1_0.md?raw";
import { requestOpenPreferences } from "@/lib/cookieConsent";

/**
 * Página pública da Política de Cookies (versão 1.0).
 * O conteúdo vem do markdown versionado em src/content/legal, o mesmo
 * texto registrado em legal_documents (kind = 'cookies').
 */
export default function PoliticaCookies() {
  const navigate = useNavigate();

  return (
    <main className="min-h-screen bg-background">
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="Voltar"
            className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <h1 className="text-base font-black text-foreground">Política de Cookies</h1>
        </div>
      </header>

      <article className="prose prose-sm mx-auto max-w-3xl px-4 py-6 dark:prose-invert">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{cookiesMd}</ReactMarkdown>
        <button
          type="button"
          onClick={requestOpenPreferences}
          className="mt-6 flex h-11 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-black text-primary-foreground"
        >
          <Settings2 className="h-4 w-4" />
          Gerenciar minhas preferências
        </button>
      </article>
    </main>
  );
}
