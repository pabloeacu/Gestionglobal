// ============================================================================
// NuevasSolicitudesWidget · Dashboard gerencia
//
// Bloque B / obs 1: señal clara cuando ingresan solicitudes nuevas.
// F7 (Lista JL · DGG-62): el aviso ahora es un BANNER EN TIEMPO REAL —
//   · Se suscribe a Realtime de `solicitudes` (la tabla ya está en la
//     publicación supabase_realtime) → cuando entra una solicitud nueva,
//     el banner aparece / actualiza el contador SIN recargar.
//   · Estado activo = banner prominente ámbar con punto "en vivo" y el
//     número animado al cambiar (énfasis sutil, sin sonido ni toast).
//   · Estado vacío = barra slim discreta ("Todo al día"), no roba foco.
// El widget va arriba de todo en el Inicio (ver GerenciaHome).
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Inbox, ChevronRight, CheckCircle2, ArrowRight } from 'lucide-react';
import { Skeleton } from '@/components/common';
import { PremiumBanner, premiumCtaClass } from '@/modules/portal/components/premiumBanner';
import { listSolicitudesPendientes } from '@/services/api/solicitudes';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { useCardDismiss } from '@/hooks/useCardDismiss';

interface SolicitudPendiente {
  id: string;
  solicitante_nombre: string | null;
  solicitante_email: string | null;
  servicio_slug: string | null;
  created_at: string;
}

export function NuevasSolicitudesWidget({ limit = 5 }: { limit?: number }) {
  const [items, setItems] = useState<SolicitudPendiente[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    // Pendientes = estado 'recibida'/'en_revision' (aún sin derivar ni activar).
    const res = await listSolicitudesPendientes(limit);
    if (!mountedRef.current) return; // evita setState tras unmount (realtime)
    setLoading(false);
    if (res.ok) {
      setItems(res.data.rows as unknown as SolicitudPendiente[]);
      setTotal(res.data.total);
    }
  }, [limit]);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  // F7: tiempo real — re-fetch cuando entra/cambia/sale una solicitud.
  // La RLS de `solicitudes` filtra por staff (regla 2); el hook debouncea ráfagas.
  useRealtimeRefresh(['solicitudes'], load);

  // E-GG-158 · la X oculta el banner hasta que ENTRE una solicitud nueva.
  // Ojo: si hay pendientes pero todas descartadas, NO mostramos la barra
  // "Todo al día" (sería mentira) — simplemente no se muestra nada.
  const { dismissedAt, dismiss } = useCardDismiss('gg.dismiss.nuevasSolicitudes');
  const nuevos = items.filter((s) => Date.parse(s.created_at) > dismissedAt);

  if (loading) {
    return <Skeleton className="h-12 rounded-xl" />;
  }

  if (total > 0 && nuevos.length === 0) return null;

  // Estado vacío: barra slim discreta (no es un banner que robe foco).
  if (total === 0) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-brand-muted shadow-sm">
        <CheckCircle2 size={16} className="shrink-0 text-emerald-500" />
        <span>Sin solicitudes nuevas. Todo al día.</span>
      </div>
    );
  }

  // Estado activo: banner premium (tono 'brand', skill gestionglobal-ui). El punto
  // "en vivo" sobre el ícono señala que el banner se actualiza por Realtime (F7).
  // El contador usa key={nuevos.length} para remontar al cambiar el total.
  return (
    <PremiumBanner
      tone="brand"
      icon={
        <span className="relative inline-flex">
          <Inbox size={20} />
          {/* Punto "en vivo": señala que el banner se actualiza en tiempo real. */}
          <span className="absolute -right-1 -top-1 flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-cyan-light opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-brand-cyan ring-2 ring-brand-night" />
          </span>
        </span>
      }
      kicker="Tenés novedades · en vivo"
      ariaLabel="Nuevas solicitudes"
      title={
        <>
          <span key={nuevos.length} className="tabular-nums">{nuevos.length}</span>{' '}
          {nuevos.length === 1 ? 'nueva solicitud' : 'nuevas solicitudes'}
        </>
      }
      onDismiss={dismiss}
      dismissLabel="Ocultar hasta que haya solicitudes nuevas"
      actions={
        total > items.length ? (
          <Link to="/gerencia/solicitudes" className={premiumCtaClass('brand')}>
            Ver todas ({total}) <ArrowRight size={14} />
          </Link>
        ) : undefined
      }
    >
      <p className="text-white/80">
        Derivá al gestor o activá el wizard para arrancar el trámite.
      </p>
      <ul className="mt-3 space-y-1.5">
        {nuevos.map((s) => (
          <li key={s.id} className="flex items-start gap-2 gg-chamfer-sm bg-white/5 p-1.5 ring-1 ring-white/10">
            <Link
              to={`/gerencia/solicitudes/${s.id}`}
              className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded px-1 py-1 transition hover:bg-white/10"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">
                  {s.solicitante_nombre ?? 'Solicitante sin nombre'}
                </p>
                <p className="truncate text-xs text-white/60">
                  {s.servicio_slug ?? 'Servicio sin identificar'}
                  {s.solicitante_email ? ` · ${s.solicitante_email}` : ''}
                </p>
              </div>
              <ChevronRight
                size={16}
                className="shrink-0 text-white/50 transition group-hover:translate-x-0.5 group-hover:text-white"
              />
            </Link>
          </li>
        ))}
      </ul>
    </PremiumBanner>
  );
}
