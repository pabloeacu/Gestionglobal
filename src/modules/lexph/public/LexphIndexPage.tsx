// LexphIndexPage · home pública de LexPH (/lexph). F3 · piel editorial premium.
// R19: trae el feed completo de publicados y filtra por tipo/tema/búsqueda en memoria.
// noindex mientras la web está en preview (se abre a indexación cuando Pablo lo decida).

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Search, Star } from 'lucide-react';
import { TrianglesAccent } from '@/components/brand/TrianglesAccent';
import { cn } from '@/lib/cn';
import { foldText } from '@/lib/searchText';
import { useSeo } from '@/lib/seo';
import { TIPOS, tipoMeta } from '../constants';
import {
  listPublicados,
  getEdicionActual,
  type LexphFeedItem,
  type LexphPublicTag,
  type LexphEdicionActual,
} from '@/services/api/lexphPublic';
import {
  LexphPublicShell,
  LexphComingSoon,
  LexphLoader,
  LexphCard,
  LexphCover,
  LexphMasthead,
  LexphBadge,
  LexphNuevoBadge,
  fmtDMY,
  fmtFechaCorta,
  fmtFechaLarga,
  useLexphPublicoStatus,
} from './components/shared';
import { LexphDigest } from './components/LexphDigest';
import { LexphSuscripcion } from './components/LexphSuscripcion';

const CANONICAL = 'https://www.gestionglobal.ar/lexph';

export function LexphIndexPage() {
  const status = useLexphPublicoStatus();
  const [items, setItems] = useState<LexphFeedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [tipo, setTipo] = useState<string | null>(null);
  const [tagSlug, setTagSlug] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [soloNuevo, setSoloNuevo] = useState(false);
  const [edicion, setEdicion] = useState<LexphEdicionActual | null>(null);

  useEffect(() => {
    if (status !== 'on') return;
    let cancelled = false;
    void Promise.all([listPublicados(), getEdicionActual()]).then(([r, ed]) => {
      if (cancelled) return;
      if (r.ok) setItems(r.data);
      setEdicion(ed);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [status]);

  const jsonLd = useMemo(
    () => ({
      '@context': 'https://schema.org',
      '@type': 'Blog',
      name: 'LexPH — Novedades jurídicas en propiedad horizontal',
      publisher: { '@type': 'Organization', name: 'Gestión Global' },
      url: CANONICAL,
    }),
    [],
  );

  useSeo({
    title: 'LexPH · Novedades jurídicas en propiedad horizontal',
    description:
      'Fallos, normativas, novedades internacionales e insights de propiedad horizontal, explicados para administrar mejor. Un servicio de Gestión Global.',
    canonical: CANONICAL,
    robots: 'noindex, nofollow',
    ogType: 'website',
    jsonLd: status === 'on' ? jsonLd : null,
  });

  // Materias disponibles (derivadas del universo) para la nube de temas.
  const materias = useMemo(() => {
    const map = new Map<string, LexphPublicTag>();
    for (const a of items) for (const t of a.tags) if (t.tipo === 'materia') map.set(t.slug, t);
    return Array.from(map.values()).sort((a, b) => a.nombre.localeCompare(b.nombre));
  }, [items]);

  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const a of items) m[a.tipo] = (m[a.tipo] ?? 0) + 1;
    return m;
  }, [items]);

  const hasFilter = tipo !== null || tagSlug !== null || q.trim() !== '' || soloNuevo;

  const filtrados = useMemo(() => {
    const needle = foldText(q); // insensible a mayúsculas y acentos ("balcon" ↔ "balcón")
    return items.filter((a) => {
      if (soloNuevo && !(edicion && a.edicion_id === edicion.id)) return false;
      if (tipo && a.tipo !== tipo) return false;
      if (tagSlug && !a.tags.some((t) => t.slug === tagSlug)) return false;
      if (needle) {
        const hay =
          foldText(a.titulo).includes(needle) ||
          foldText(a.resumen).includes(needle) ||
          a.tags.some((t) => foldText(t.nombre).includes(needle));
        if (!hay) return false;
      }
      return true;
    });
  }, [items, tipo, tagSlug, q, soloNuevo, edicion]);

  // --- Edición actual: privilegio absoluto + badge "Nuevo" + regla cap-6 (Pablo) ---
  // La nota DEBUTA en una edición (edicion_id) y se acumula/queda vigente para siempre.
  const edId = edicion?.id ?? null;
  const esNuevo = useMemo(
    () => (a: LexphFeedItem) => edId !== null && a.edicion_id === edId,
    [edId],
  );
  const nuevos = useMemo(() => items.filter(esNuevo), [items, esNuevo]);
  const historicos = useMemo(() => items.filter((a) => !esNuevo(a)), [items, esNuevo]);
  // El badge "Nuevo" sólo aporta si hay contraste: si TODO es nuevo, no se marca.
  const marcarNuevos = nuevos.length > 0 && historicos.length > 0;
  // Regla de Pablo: lo INTERNACIONAL nunca ocupa más relevancia que lo nacional en la portada
  // curada (hero + "Lo último"), por un tema de aplicación. Orden estable que lo empuja al final.
  const relevanciaTipo = (t: string) => (t === 'internacional' ? 1 : 0);
  const nuevosCurados = useMemo(
    () => [...nuevos].sort((a, b) => relevanciaTipo(a.tipo) - relevanciaTipo(b.tipo)),
    [nuevos],
  );
  // Universo del home sin filtro (regla de Pablo): la edición actual tiene privilegio; se
  // rellena con los históricos más recientes hasta 6; sólo pasa de 6 cuando todas son nuevas.
  const homeCap = Math.max(6, nuevos.length);
  const homeUniverse = useMemo(
    () => (edicion ? [...nuevosCurados, ...historicos].slice(0, homeCap) : items),
    [edicion, nuevosCurados, historicos, homeCap, items],
  );

  // Vista curada (sin filtro): nota de tapa (= destacada de la edición) + secciones por tipo.
  const featured = useMemo(() => {
    if (hasFilter) return undefined;
    // La tapa elegida se busca en el universo COMPLETO: una destacada explícita se honra aunque
    // el cap-6 la dejara fuera de homeUniverse. Fallback: la nota más reciente del home.
    const dest = edicion?.destacado_slug
      ? items.find((a) => a.slug === edicion.destacado_slug)
      : undefined;
    return dest ?? homeUniverse[0];
  }, [hasFilter, edicion, items, homeUniverse]);
  const latest = useMemo(
    () => (hasFilter ? [] : homeUniverse.filter((a) => a.id !== featured?.id).slice(0, 3)),
    [hasFilter, homeUniverse, featured],
  );
  // Lo que ya salió arriba (tapa + "lo último") NO se repite en las secciones.
  const excludeIds = useMemo(
    () => new Set(featured ? [featured.id, ...latest.map((a) => a.id)] : []),
    [featured, latest],
  );
  // Secciones curadas (regla de Pablo): ACUMULAN a través de ediciones. A diferencia del
  // hero / "Lo último" / digest —que son privilegio exclusivo de la edición actual
  // (homeUniverse, cap-6)— cada sección por tipo recopila: primero las de la edición en curso
  // (badge "Nuevo") y detrás se rellena con las históricas más recientes, hasta un tope por
  // sección. El archivo completo de cada tipo vive en "Ver todas" / la vista filtrada.
  const SECCION_CAP = 6;
  const curadoUniverso = useMemo(() => [...nuevos, ...historicos], [nuevos, historicos]);
  const fallos = useMemo(
    () => curadoUniverso.filter((a) => a.tipo === 'fallo' && !excludeIds.has(a.id)).slice(0, SECCION_CAP),
    [curadoUniverso, excludeIds],
  );
  const normativas = useMemo(
    () => curadoUniverso.filter((a) => a.tipo === 'normativa' && !excludeIds.has(a.id)).slice(0, SECCION_CAP),
    [curadoUniverso, excludeIds],
  );
  const internacionales = useMemo(
    () => curadoUniverso.filter((a) => a.tipo === 'internacional' && !excludeIds.has(a.id)).slice(0, SECCION_CAP),
    [curadoUniverso, excludeIds],
  );
  const insights = useMemo(
    () => curadoUniverso.filter((a) => a.tipo === 'insight' && !excludeIds.has(a.id)).slice(0, SECCION_CAP),
    [curadoUniverso, excludeIds],
  );

  // Título del hero cuando no hay nota de tapa (vista filtrada o 0 artículos):
  // garantiza un <h1> en TODOS los estados (a11y).
  const heroTitulo = !hasFilter
    ? 'Novedades jurídicas en propiedad horizontal'
    : tipo
      ? tipoMeta(tipo).plural
      : tagSlug
        ? materias.find((m) => m.slug === tagSlug)?.nombre ?? 'Resultados'
        : q.trim()
          ? `Resultados para “${q.trim()}”`
          : soloNuevo
            ? 'Lo nuevo de esta edición'
            : 'Resultados';

  const clearAll = () => {
    setTipo(null);
    setTagSlug(null);
    setQ('');
    setSoloNuevo(false);
  };

  // Coachmark del filtro "Lo nuevo": globo tipo tour anclado al riel. Aparece cuando el riel
  // entra en viewport; "Aplicar"/"Omitir" lo cierran por esta pasada (reaparece en la próxima),
  // "No mostrar más" lo apaga para siempre (localStorage, por-dispositivo).
  const railRef = useRef<HTMLDivElement>(null);
  const [railInView, setRailInView] = useState(false);
  const [coachPass, setCoachPass] = useState(false);
  const [coachDone, setCoachDone] = useState(() => {
    try {
      return localStorage.getItem('lexph_lonuevo_coach') === 'off';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const el = railRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries[0];
        if (!e) return;
        setRailInView(e.isIntersecting);
        if (!e.isIntersecting) setCoachPass(false); // se re-arma para la próxima pasada
      },
      { threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [status]); // el riel sólo existe cuando status === 'on'; re-engancha al montarse
  const hayNuevo = !!edicion && nuevos.length > 0;
  const coachOpen = railInView && hayNuevo && !soloNuevo && !coachPass && !coachDone;
  const aplicarLoNuevo = () => {
    setSoloNuevo(true);
    setTipo(null);
    setTagSlug(null);
    setQ('');
    setCoachPass(true);
  };
  const apagarCoach = () => {
    setCoachDone(true);
    try {
      localStorage.setItem('lexph_lonuevo_coach', 'off');
    } catch {
      /* almacenamiento no disponible: se omite la persistencia */
    }
  };

  // La flecha del globo apunta al centro EXACTO del tab "Lo nuevo": se recalcula al abrir,
  // al redimensionar y al scrollear el riel en horizontal (mobile).
  const loNuevoRef = useRef<HTMLButtonElement>(null);
  const [coachPos, setCoachPos] = useState<{ cardLeft: number; cardW: number; arrow: number } | null>(null);
  useEffect(() => {
    if (!coachOpen) return;
    const measure = () => {
      const tab = loNuevoRef.current;
      const wrap = railRef.current;
      if (!tab || !wrap) return;
      const t = tab.getBoundingClientRect();
      const w = wrap.getBoundingClientRect();
      const center = t.left + t.width / 2 - w.left; // centro del tab, relativo al riel
      const cardW = Math.min(280, w.width - 32);
      // la card se clampa para no desbordar; la flecha sigue al tab (o se pega al borde de la card)
      const cardLeft = Math.max(16, Math.min(center - 24, w.width - cardW - 16));
      const arrow = Math.max(14, Math.min(center - cardLeft, cardW - 14));
      setCoachPos({ cardLeft, cardW, arrow });
    };
    measure();
    const scroller = railRef.current?.querySelector('[data-rail-scroll]');
    window.addEventListener('resize', measure);
    scroller?.addEventListener('scroll', measure, { passive: true });
    return () => {
      window.removeEventListener('resize', measure);
      scroller?.removeEventListener('scroll', measure);
    };
  }, [coachOpen]);

  return (
    <LexphPublicShell darkHero={false}>
      {status === 'loading' ? (
        <div className="pt-28">
          <LexphLoader />
        </div>
      ) : status === 'off' ? (
        <div className="pt-16">
          <LexphComingSoon />
        </div>
      ) : (
        <>
          {/* ---------- MASTHEAD (franja blanca) ---------- */}
          <LexphMasthead />

          {/* ---------- HERO (nota de tapa, oscuro) ---------- */}
          <section
            className="relative overflow-hidden text-white"
            style={{
              background:
                'radial-gradient(1200px 520px at 85% -10%, rgba(0,158,202,.5), transparent 60%), linear-gradient(135deg, rgb(var(--brand-night-rgb)) 0%, rgb(var(--brand-night-2-rgb)) 45%, #0d3a5c 100%)',
            }}
          >
            <TrianglesAccent position="top-right" tone="cyan" density="rich" size={340} className="opacity-20" />
            <div className="relative mx-auto max-w-6xl px-6 pb-14 pt-10 sm:pt-14">
              {items.length > 0 && items[0]?.publicado_at && (
                <p className="font-gg-display mb-6 text-right text-[11px] uppercase tracking-[0.1em] text-white/50 tabular-nums">
                  Última actualización: {fmtDMY(items[0].publicado_at)}
                </p>
              )}
              {loading ? (
                <div className="py-12">
                  <LexphLoader />
                </div>
              ) : featured ? (
                <>
                  {/* Nota de tapa: foto a la izquierda, texto a la derecha */}
                  <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-12">
                    <Link
                      to={`/lexph/${featured.slug}`}
                      className="lexph-chamfer group block aspect-[16/10] overflow-hidden"
                    >
                      <LexphCover item={featured} className="transition duration-500 group-hover:scale-[1.02]" />
                    </Link>
                    <div>
                      <div className="mb-4 flex flex-wrap items-center gap-3">
                        <LexphBadge tipo={featured.tipo} />
                        <span className="font-gg-display text-[11px] font-semibold uppercase tracking-[0.14em] text-white/70">
                          Nota de tapa
                        </span>
                      </div>
                      <Link to={`/lexph/${featured.slug}`} className="group block">
                        <h1 className="font-display text-[1.9rem] font-extrabold leading-[1.08] tracking-tight transition group-hover:text-brand-cyan-pale sm:text-[2.4rem]">
                          {featured.titulo}
                        </h1>
                      </Link>
                      {featured.resumen && (
                        <p className="lexph-serif mt-4 max-w-[52ch] text-lg leading-[1.5] text-white/85 sm:text-xl">
                          {featured.resumen}
                        </p>
                      )}
                      <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-white/70">
                        <span className="tabular-nums">{fmtFechaLarga(featured.publicado_at)}</span>
                        {featured.tags.slice(0, 2).map((t) => (
                          <span key={t.slug} className="flex items-center gap-3">
                            <span aria-hidden>·</span>
                            {t.nombre}
                          </span>
                        ))}
                      </div>
                      <Link
                        to={`/lexph/${featured.slug}`}
                        className="lexph-cta mt-6 inline-flex items-center gap-2 bg-brand-cyan px-6 py-3 font-gg-display text-sm font-semibold uppercase tracking-[0.07em] text-white"
                      >
                        Leer {featured.tipo === 'fallo' ? 'el fallo' : 'la nota'}
                        <ArrowRight size={16} />
                      </Link>
                    </div>
                  </div>

                  {/* "Lo último" — fila horizontal con números fantasma (estilo "top") */}
                  {latest.length > 0 && (
                    <div className="mt-14 border-t border-white/15 pt-8">
                      <p className="font-gg-display mb-6 text-[12px] font-semibold uppercase tracking-[0.12em] text-brand-cyan">
                        Lo último
                      </p>
                      <div className="grid gap-x-8 gap-y-7 sm:grid-cols-2 lg:grid-cols-3">
                        {latest.map((a, i) => {
                          const t0 = a.tags[0];
                          return (
                            <Link key={a.id} to={`/lexph/${a.slug}`} className="group flex items-center gap-4">
                              <span
                                aria-hidden
                                className="font-gg-display shrink-0 text-[66px] font-bold leading-[0.8] text-transparent [-webkit-text-stroke:1.5px_rgba(255,255,255,0.33)]"
                              >
                                {String(i + 2).padStart(2, '0')}
                              </span>
                              <span>
                                <span className="font-display block text-[15px] font-semibold leading-snug transition group-hover:text-brand-cyan-pale">
                                  {a.titulo}
                                </span>
                                <span className="font-gg-display mt-1.5 block text-[11px] uppercase tracking-[0.08em] text-white/60">
                                  {tipoMeta(a.tipo).label}
                                  {t0 ? ` · ${t0.nombre}` : ''}
                                </span>
                              </span>
                            </Link>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <h1 className="max-w-3xl font-display text-2xl font-extrabold leading-tight tracking-tight text-white sm:text-3xl">
                  {heroTitulo}
                </h1>
              )}
            </div>
          </section>

          {/* ---------- DIGEST DE LA EDICIÓN (intro · resumen · tendencias · editorial) ---------- */}
          {!hasFilter && edicion && <LexphDigest edicion={edicion} />}

          {/* ---------- RIEL DE FILTROS (sticky bajo la nav fija de 80px) ---------- */}
          <div ref={railRef} className="sticky top-20 z-20 border-b border-slate-200 bg-white/92 backdrop-blur-md">
            <div data-rail-scroll className="mx-auto flex max-w-6xl items-center gap-1.5 overflow-x-auto px-6 py-2.5">
              <RailTab active={!hasFilter} label="Todo" onClick={clearAll} />
              {edicion && nuevos.length > 0 && (
                <RailTab
                  btnRef={loNuevoRef}
                  active={soloNuevo}
                  label="Lo nuevo"
                  star
                  count={nuevos.length}
                  onClick={() => {
                    setSoloNuevo((v) => !v);
                    setTipo(null);
                    setTagSlug(null);
                    setQ('');
                  }}
                />
              )}
              {TIPOS.filter((t) => (counts[t.value] ?? 0) > 0).map((t) => (
                <RailTab
                  key={t.value}
                  active={tipo === t.value}
                  label={t.plural}
                  dot={t.accent}
                  count={counts[t.value]}
                  onClick={() => {
                    setTipo(tipo === t.value ? null : t.value);
                    setTagSlug(null);
                    setSoloNuevo(false);
                  }}
                />
              ))}
              <div className="relative ml-auto hidden min-w-[220px] sm:block">
                <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-brand-muted" />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Buscar en LexPH…"
                  aria-label="Buscar en LexPH"
                  className="w-full border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-brand-ink outline-none focus:border-brand-cyan focus:ring-2 focus:ring-brand-cyan/20"
                />
              </div>
            </div>
            {coachOpen && coachPos && (
              <div
                role="dialog"
                aria-label="Sugerencia: filtro Lo nuevo"
                style={{ left: `${coachPos.cardLeft}px`, width: `${coachPos.cardW}px` }}
                className="absolute top-full z-30 mt-2"
              >
                <div
                  aria-hidden
                  style={{ left: `${coachPos.arrow}px` }}
                  className="absolute -top-[7px] h-3.5 w-3.5 -translate-x-1/2 rotate-45 border-l border-t border-brand-cyan/50 bg-brand-night"
                />
                <div className="lexph-chamfer-sm border border-brand-cyan/40 bg-brand-night p-4 text-white shadow-[0_26px_55px_-16px_rgb(var(--brand-night-rgb)/0.9)]">
                  <p className="font-gg-display mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-brand-cyan-light">
                    <Star size={12} strokeWidth={0} className="fill-brand-cyan-light" aria-hidden /> Lo nuevo
                  </p>
                  <p className="text-sm leading-snug text-white/90">
                    Si sólo querés ver lo nuevo de esta edición, elegí este filtro.
                  </p>
                  <div className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <button
                      type="button"
                      onClick={aplicarLoNuevo}
                      className="lexph-cta inline-flex items-center gap-1.5 bg-brand-cyan px-3.5 py-2 font-gg-display text-[12px] font-semibold uppercase tracking-[0.06em] text-white"
                    >
                      <Star size={12} strokeWidth={0} className="fill-white" aria-hidden /> Aplicar filtro
                    </button>
                    <button
                      type="button"
                      onClick={() => setCoachPass(true)}
                      className="font-gg-display text-[12px] font-semibold uppercase tracking-[0.06em] text-white/70 transition hover:text-white"
                    >
                      Omitir
                    </button>
                    <button
                      type="button"
                      onClick={apagarCoach}
                      className="ml-auto text-[11px] text-white/55 underline underline-offset-2 transition hover:text-white/85"
                    >
                      No mostrar más
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="mx-auto max-w-6xl px-6 py-12">
            {/* Búsqueda en mobile (en desktop vive en el riel) */}
            <div className="relative mb-6 sm:hidden">
              <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-brand-muted" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Buscar en LexPH…"
                aria-label="Buscar en LexPH"
                className="w-full border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm text-brand-ink outline-none focus:border-brand-cyan focus:ring-2 focus:ring-brand-cyan/20"
              />
            </div>

            {/* Nube de materias */}
            {materias.length > 0 && (
              <div className="mb-10 flex flex-wrap gap-1.5">
                {materias.map((t) => (
                  <button
                    key={t.slug}
                    type="button"
                    onClick={() => {
                      setTagSlug(tagSlug === t.slug ? null : t.slug);
                      setQ('');
                    }}
                    className={cn(
                      'border px-3 py-1 text-xs font-medium transition',
                      tagSlug === t.slug
                        ? 'border-brand-cyan bg-brand-cyan text-white'
                        : 'border-slate-200 bg-white text-brand-ink hover:border-brand-cyan/50',
                    )}
                  >
                    {t.nombre}
                  </button>
                ))}
              </div>
            )}

            {loading ? (
              <LexphLoader />
            ) : items.length === 0 ? (
              <p className="py-16 text-center text-brand-muted">Todavía no hay artículos publicados.</p>
            ) : hasFilter ? (
              /* ---------- Vista filtrada ---------- */
              <>
                <div className="mb-6 flex items-center justify-between">
                  <p className="font-gg-display text-sm uppercase tracking-[0.08em] text-brand-muted">
                    {filtrados.length} resultado{filtrados.length === 1 ? '' : 's'}
                  </p>
                  <button
                    type="button"
                    onClick={clearAll}
                    className="font-gg-display text-xs uppercase tracking-[0.08em] text-brand-cyan hover:underline"
                  >
                    Limpiar filtros
                  </button>
                </div>
                {filtrados.length === 0 ? (
                  <p className="py-16 text-center text-brand-muted">Sin resultados para este filtro.</p>
                ) : (
                  <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                    {filtrados.map((a) => (
                      <LexphCard key={a.id} item={a} nuevo={marcarNuevos && esNuevo(a)} />
                    ))}
                  </div>
                )}
              </>
            ) : (
              /* ---------- Vista curada por secciones ---------- */
              <div className="space-y-16">
                {fallos.length > 0 && (
                  <Section titulo="Fallos comentados" accent="#009ECA" onMore={() => setTipo('fallo')}>
                    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                      {fallos.map((a) => (
                        <LexphCard key={a.id} item={a} nuevo={marcarNuevos && esNuevo(a)} />
                      ))}
                    </div>
                  </Section>
                )}

                {normativas.length > 0 && (
                  <Section titulo="Normativa & agenda" accent="#159AA6" onMore={() => setTipo('normativa')}>
                    <div className="border-t border-slate-200">
                      {normativas.map((a) => (
                        <AgendaRow key={a.id} item={a} nuevo={marcarNuevos && esNuevo(a)} />
                      ))}
                    </div>
                  </Section>
                )}

                {internacionales.length > 0 && (
                  <Section titulo="Mirada internacional" accent="#2E6FB0">
                    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                      {internacionales.map((a) => (
                        <LexphCard key={a.id} item={a} nuevo={marcarNuevos && esNuevo(a)} />
                      ))}
                    </div>
                  </Section>
                )}

                {insights.length > 0 && (
                  <Section titulo="Insights" accent="#0B1F33" onMore={() => setTipo('insight')}>
                    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                      {insights.map((a) => (
                        <LexphCard key={a.id} item={a} nuevo={marcarNuevos && esNuevo(a)} />
                      ))}
                    </div>
                  </Section>
                )}
              </div>
            )}

            <p className="mt-14 text-center text-xs text-brand-muted">
              Contenido informativo, no constituye asesoramiento jurídico.{' '}
              <Link to="/" className="font-medium text-brand-cyan hover:underline">
                Gestión Global
              </Link>
            </p>
          </div>

          {/* ---------- Franja newsletter (teaser · F2 conecta el envío) ---------- */}
          <div
            className="relative overflow-hidden text-white"
            style={{ background: 'linear-gradient(120deg, rgb(var(--brand-teal-rgb)), rgb(var(--brand-cyan-rgb)))' }}
          >
            <TrianglesAccent position="top-right" tone="cyan" density="soft" size={220} className="opacity-20" />
            <div className="relative mx-auto flex max-w-6xl flex-col gap-6 px-6 py-12 md:flex-row md:items-center md:justify-between">
              <div>
                <h3 className="font-gg-display text-2xl font-bold uppercase tracking-[0.02em] sm:text-3xl">
                  Recibí LexPH en tu correo
                </h3>
                <p className="mt-2 max-w-[52ch] text-white/90">
                  Los fallos, normativas y vencimientos que mueven la propiedad horizontal, destilados y
                  explicados para administrar mejor.
                </p>
              </div>
              <div className="w-full md:w-[420px] md:shrink-0">
                <LexphSuscripcion />
              </div>
            </div>
          </div>
        </>
      )}
    </LexphPublicShell>
  );
}

// ---------- subcomponentes ----------

function RailTab({
  active,
  label,
  dot,
  star,
  count,
  onClick,
  btnRef,
}: {
  active: boolean;
  label: string;
  dot?: string;
  star?: boolean;
  count?: number;
  onClick: () => void;
  btnRef?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={btnRef}
      type="button"
      onClick={onClick}
      className={cn(
        'flex shrink-0 items-center gap-2 border px-4 py-2 font-gg-display text-[13px] font-semibold uppercase tracking-[0.06em] transition',
        active
          ? 'border-slate-200 bg-brand-cyan-pale/60 text-brand-ink'
          : 'border-transparent text-brand-muted hover:text-brand-ink',
      )}
    >
      {star ? (
        <Star size={12} strokeWidth={0} className="shrink-0 fill-brand-cyan" aria-hidden />
      ) : (
        dot && <span className="h-[7px] w-[7px]" style={{ backgroundColor: dot }} />
      )}
      {label}
      {count != null && <span className="text-[11px] opacity-60">{count}</span>}
    </button>
  );
}

function Section({
  titulo,
  accent,
  onMore,
  children,
}: {
  titulo: string;
  accent: string;
  onMore?: () => void;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div
        className="mb-7 flex items-baseline justify-between border-t-2 pt-3.5"
        style={{ borderColor: accent }}
      >
        <h2 className="font-gg-display text-2xl font-bold uppercase tracking-[0.03em]" style={{ color: accent }}>
          {titulo}
        </h2>
        {onMore && (
          <button
            type="button"
            onClick={onMore}
            className="font-gg-display text-xs font-semibold uppercase tracking-[0.08em] hover:underline"
            style={{ color: accent }}
          >
            Ver todas →
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

function AgendaRow({ item, nuevo = false }: { item: LexphFeedItem; nuevo?: boolean }) {
  const tag0 = item.tags[0];
  return (
    <Link
      to={`/lexph/${item.slug}`}
      className="grid grid-cols-1 items-center gap-x-5 gap-y-1 border-b border-slate-200 px-1 py-5 transition hover:bg-slate-50 sm:grid-cols-[110px_1fr_auto]"
    >
      <div
        className={cn(
          'font-gg-display text-[13px] font-semibold uppercase tracking-[0.05em] tabular-nums',
          nuevo ? 'text-brand-teal' : 'text-brand-ink',
        )}
      >
        {fmtFechaCorta(item.publicado_at)}
      </div>
      <div>
        <h3 className="font-display text-[1.05rem] font-semibold leading-snug text-brand-ink">
          {nuevo && (
            <LexphNuevoBadge iconSize={9} className="mr-2 translate-y-[-1px] px-1.5 py-0.5 text-[9px] align-middle" />
          )}
          {item.titulo}
        </h3>
        {item.resumen && <p className="mt-1 text-sm text-brand-muted">{item.resumen}</p>}
      </div>
      {tag0 && (
        <span className="font-gg-display w-fit border border-slate-200 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-brand-muted">
          {tag0.nombre}
        </span>
      )}
    </Link>
  );
}
