import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Store as StoreIcon, ArrowLeft, Heart, TrendingUp, Flame } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useNavigate } from "react-router-dom";
import { citySlug, cityDisplay } from "@/lib/citySlug";
import { getStoreOpenStatus, type OpeningHour } from "@/lib/storeStatus";
import EmptyState from "@/components/EmptyState";
import { withQueryTimeout } from "@/lib/queryTimeout";

interface StoreRow {
  id: string;
  name: string;
  slug: string | null;
  image_url: string | null;
  category: string | null;
  is_open: boolean | null;
  force_closed: boolean | null;
  rating: number | null;
  address_city: string | null;
  address_state: string | null;
  address_neighborhood: string | null;
}

const BASE_URL = "https://www.itasuper.com.br";

function cityNameFromSlug(slug: string) {
  const parts = slug.split("-").filter(Boolean);
  const uf = parts.length > 1 && parts[parts.length - 1].length === 2
    ? parts.pop()?.toUpperCase()
    : null;
  const city = cityDisplay(parts.join(" "));
  return uf ? `${city} - ${uf}` : city;
}

export default function CityStoresPage() {
  const { cidade } = useParams<{ cidade: string }>();
  const navigate = useNavigate();
  const slug = (cidade || "").toLowerCase();
  const [stores, setStores] = useState<StoreRow[]>([]);
  const [hoursByStore, setHoursByStore] = useState<Map<string, OpeningHour[]>>(new Map());
  const [holidaysByStore, setHolidaysByStore] = useState<Map<string, { date: string; reason: string | null }[]>>(new Map());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [cityName, setCityName] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadError(false);
      setCityName(cityNameFromSlug(slug));
      try {
        // Timeout na operação inteira (lojas + horários + feriados): com o
        // banco fora, a página chega ao estado de erro em vez de ficar em
        // "Carregando..." ou fingir que a cidade tem zero lojas.
        const result = await withQueryTimeout(async () => {
          const { data, error } = await (supabase as any)
            .from("stores_public")
            .select("id, name, slug, image_url, category, is_open, force_closed, rating, address_city, address_state, address_neighborhood")
            .eq("status", "ativo")
            .limit(200);
          if (error) throw error;

          const filtered = ((data || []) as StoreRow[]).filter((store) => {
            const cityOnly = citySlug(store.address_city);
            const cityWithState = citySlug(
              [store.address_city, store.address_state].filter(Boolean).join("-"),
            );
            // Aceita /lojas/itatinga e /lojas/itatinga-sp. Antes, a URL com
            // UF nunca casava porque só o nome da cidade era comparado.
            return slug === cityOnly || slug === cityWithState;
          });
          const hours = new Map<string, OpeningHour[]>();
          const holidays = new Map<string, { date: string; reason: string | null }[]>();

          // Mesma regra de aberto/fechado da página da loja: cruza
          // opening_hours (antes a vitrine usava só is_open/force_closed e
          // marcava "Aberto" para loja fora do horário de funcionamento).
          // Horários/feriados são complementares: se falharem, a lista ainda
          // aparece usando is_open/force_closed, sem esconder as lojas.
          if (filtered.length > 0) {
            const ids = filtered.map((store) => store.id);
            const [{ data: hoursData }, { data: holidaysData }] = await Promise.all([
              supabase
                .from("opening_hours")
                .select("store_id, day_of_week, open_time, close_time, is_closed_all_day")
                .in("store_id", ids),
              (supabase as any)
                .from("store_holidays")
                .select("store_id, date, reason")
                .in("store_id", ids),
            ]);

            for (const h of (hoursData || []) as Array<OpeningHour & { store_id: string }>) {
              const list = hours.get(h.store_id) || [];
              list.push(h);
              hours.set(h.store_id, list);
            }
            for (const h of (holidaysData || []) as Array<{ store_id: string; date: string; reason: string | null }>) {
              const list = holidays.get(h.store_id) || [];
              list.push({ date: h.date, reason: h.reason });
              holidays.set(h.store_id, list);
            }
          }

          return { filtered, hours, holidays };
        });

        if (cancelled) return;
        const firstStore = result.filtered[0];
        setCityName(
          firstStore?.address_city
            ? `${cityDisplay(firstStore.address_city)}${firstStore.address_state ? ` - ${firstStore.address_state.toUpperCase()}` : ""}`
            : cityNameFromSlug(slug),
        );
        setStores(result.filtered);
        setHoursByStore(result.hours);
        setHolidaysByStore(result.holidays);
      } catch {
        if (cancelled) return;
        setStores([]);
        setHoursByStore(new Map());
        setHolidaysByStore(new Map());
        setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [slug, loadAttempt]);

  const title = cityName ? `Lojas em ${cityName} - ItaSuper` : "Lojas - ItaSuper";
  const description = cityName
    ? `Lojas, restaurantes e mercados em ${cityName} no ItaSuper. Veja cardápios e peça direto com a loja.`
    : "Lojas no ItaSuper.";
  const canonical = `${BASE_URL}/lojas/${slug}`;

  const jsonLd = useMemo(() => ({
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: title,
    itemListElement: stores.map((s, i) => ({
      "@type": "ListItem",
      position: i + 1,
      url: `${BASE_URL}/${s.slug || s.id}`,
      name: s.name,
    })),
  }), [stores, title]);

  const breadcrumbLd = useMemo(() => ({
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Início", item: BASE_URL },
      { "@type": "ListItem", position: 2, name: "Lojas", item: `${BASE_URL}/cliente` },
      { "@type": "ListItem", position: 3, name: cityName || slug, item: canonical },
    ],
  }), [cityName, slug, canonical]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    stores.forEach((s) => s.category && set.add(s.category));
    return Array.from(set).slice(0, 6);
  }, [stores]);

  const isStoreOpen = (s: StoreRow) =>
    getStoreOpenStatus(hoursByStore.get(s.id) || [], !!s.force_closed, !!s.is_open, undefined, holidaysByStore.get(s.id) || []).isOpen;

  const openCount = stores.filter(isStoreOpen).length;

  return (
    <div className="min-h-screen bg-background pb-20">
      <Helmet>
        <title>{title}</title>
        <meta name="description" content={description} />
        <meta name="robots" content="noindex, follow" />
        <link rel="canonical" href={canonical} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        <meta property="og:url" content={canonical} />
        <meta property="og:type" content="website" />
        <script type="application/ld+json">{JSON.stringify(jsonLd)}</script>
        <script type="application/ld+json">{JSON.stringify(breadcrumbLd)}</script>
      </Helmet>

      <header className="sticky top-0 z-40 bg-background/95 backdrop-blur-xl border-b border-border/60">
        <div className="flex items-center gap-3 px-4 h-14">
          <button
            onClick={() => navigate(-1)}
            className="p-2 -ml-2 rounded-full hover:bg-muted active:scale-95 transition"
            aria-label="Voltar"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="flex-1 min-w-0">
            <h1 className="text-[15px] font-bold truncate leading-tight">
              Lojas em {cityName || "..."}
            </h1>
            <p className="text-[11px] text-muted-foreground leading-tight">
              {loading ? "Carregando..." : loadError ? "Não foi possível carregar agora" : stores.length === 0 ? "Nenhuma loja disponível" : `${stores.length} ${stores.length === 1 ? "estabelecimento" : "estabelecimentos"}`}
            </p>
          </div>
        </div>
      </header>

      <main className="px-4 pt-4">
        {cityName && stores.length > 0 && (
          <section className="mb-5 rounded-2xl border border-border/60 bg-card p-4">
            <h2 className="text-base font-extrabold leading-tight">
              Delivery em {cityName}: peça em {stores.length} {stores.length === 1 ? "loja" : "lojas"} pelo ItaSuper
            </h2>
            <p className="mt-2 text-[13px] text-muted-foreground leading-relaxed">
              O ItaSuper reúne {stores.length === 1 ? "a loja ativa" : `as ${stores.length} lojas ativas`} de {cityName}
              {openCount > 0 ? ` (${openCount} aberta${openCount === 1 ? "" : "s"} agora)` : ""}
              {categories.length > 0 ? `, incluindo ${categories.join(", ").toLowerCase()}` : ""}.
              {" "}Faça pedido pelo app ou pelo site, pague no Pix, cartão ou na entrega, e acompanhe o motoboy em tempo real.
              Os estabelecimentos são locais — você apoia o comércio de {cityName} a cada pedido.
            </p>
          </section>
        )}

        <div className="flex items-center gap-2 mb-4">
          <StoreIcon className="h-6 w-6" strokeWidth={2.2} />
          <h2 className="text-2xl font-black tracking-tight">Lojas</h2>
        </div>

        {!loading && loadError && (
          <EmptyState
            icon={<StoreIcon className="h-6 w-6" />}
            title="Não foi possível carregar as lojas"
            description="A conexão com o ItaSuper falhou ou demorou demais. Tente de novo em instantes."
            actionLabel="Tentar de novo"
            onAction={() => setLoadAttempt((attempt) => attempt + 1)}
          />
        )}

        {!loading && !loadError && stores.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 text-center rounded-2xl border border-dashed border-border bg-muted/20">
            <div className="w-14 h-14 rounded-2xl bg-muted flex items-center justify-center mb-3">
              <StoreIcon className="h-6 w-6 text-muted-foreground" />
            </div>
            <p className="text-sm font-semibold">Nenhuma loja ativa em {cityName}</p>
            <p className="text-xs text-muted-foreground mt-1">Volte em breve, novidades chegando.</p>
            <Link to="/" className="mt-4 inline-flex items-center text-sm font-bold text-primary px-4 py-2 rounded-full bg-primary/10 active:scale-95 transition">
              Ver todas as lojas
            </Link>
          </div>
        )}

        <ul className="flex flex-col gap-3 pb-6">
          {stores.map((s) => {
            const open = isStoreOpen(s);
            const target = s.slug ? `/${s.slug}` : `/loja/${s.id}`;
            return (
              <li key={s.id}>
                <button
                  onClick={() => navigate(target)}
                  className="w-full text-left rounded-2xl bg-card border border-border/70 p-3 flex gap-3 active:scale-[0.99] transition hover:border-border hover:shadow-sm"
                >
                  <div className="shrink-0 w-[72px] h-[72px] rounded-2xl overflow-hidden bg-muted">
                    {s.image_url ? (
                      <img
                        src={s.image_url}
                        alt={s.name}
                        loading="lazy"
                        decoding="async"
                        className={`w-full h-full object-cover ${!open ? "grayscale opacity-70" : ""}`}
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-muted-foreground">
                        <StoreIcon className="h-6 w-6" />
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className={`font-bold text-[15px] leading-tight truncate ${!open ? "text-muted-foreground" : "text-foreground"}`}>
                          {s.name}
                        </h3>
                        <p className="text-[12px] text-muted-foreground mt-0.5 capitalize truncate">
                          {s.category || "Restaurante"}
                        </p>
                      </div>
                      <Heart className="h-[18px] w-[18px] text-muted-foreground/60 shrink-0" />
                    </div>

                    <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                      {open ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-emerald-500/60 text-emerald-600 text-[11px] font-semibold">
                          Aberto
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-border text-muted-foreground text-[11px] font-semibold">
                          Fechado
                        </span>
                      )}
                      {typeof s.rating === "number" && s.rating > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-primary/30 bg-primary/10 text-[11px] font-semibold text-primary">
                          <span className="text-[10px]">★</span>
                          {s.rating.toFixed(1).replace(".", ",")}
                        </span>
                      )}
                      {open && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-orange-50 dark:bg-orange-500/10 text-orange-600 dark:text-orange-400 text-[11px] font-semibold">
                          <Flame className="h-3 w-3" />
                          Popular
                        </span>
                      )}
                      {!open && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-muted text-muted-foreground text-[11px] font-semibold">
                          <TrendingUp className="h-3 w-3" />
                          Em breve
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </main>
    </div>
  );
}