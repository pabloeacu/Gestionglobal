// ============================================================================
// AportesGestoriaWidget · Dashboard gerencia (E-GG-91, reporte JL)
//
// "El aporte de gestoría no lo informa en el inicio, sólo en la campanita o
//  ingresando al trámite." → banner en el inicio, EN TIEMPO REAL, cuando la
// gestoría externa manda un aporte pendiente de moderación. Mismo patrón que
// NuevasSolicitudesWidget (F7/DGG-62) pero tono violeta para distinguirlo.
//   · Vacío  → no renderiza nada (NuevasSolicitudes ya muestra el "todo al día").
//   · Activo → banner con el contador y la lista, cada uno linkea a su trámite;
//     "Ver todos" va a la cola de Moderación.
//
// DGG-275 F1: las PROPUESTAS DE CREDENCIALES (DDJJ) se movieron a su propio
// widget PERSISTENTE (CredencialesModerarWidget) — no deben ocultarse con la X
// ni filtrarse por "nuevas", porque una credencial sin publicar deja al cliente
// sin acceso. Acá quedan sólo los aportes de gestoría (tracking_lineas).
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ClipboardCheck, ChevronRight, ArrowRight } from 'lucide-react';
import { fetchModeracionPendientes, type ModeracionPendiente } from '@/services/api/trackings';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { useCardDismiss } from '@/hooks/useCardDismiss';
import { PremiumBanner, premiumCtaClass } from '@/modules/portal/components/premiumBanner';

export function AportesGestoriaWidget({ limit = 5 }: { limit?: number }) {
  const [items, setItems] = useState<ModeracionPendiente[]>([]);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    const res = await fetchModeracionPendientes();
    if (!mountedRef.current) return;
    setLoading(false);
    if (res.ok) setItems(res.data);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  // Tiempo real: cuando entra/cambia un aporte del gestor (tracking_lineas) se re-fetchea.
  useRealtimeRefresh(['tracking_lineas'], load);

  // Vacío o cargando → no ocupa espacio (el widget de solicitudes ya da el
  // "todo al día"; no queremos dos barras).
  // E-GG-158 · la X oculta el card hasta que llegue un aporte NUEVO del gestor.
  const { dismissedAt, dismiss } = useCardDismiss('gg.dismiss.aportesGestoria');
  const nuevos = items.filter((a) => Date.parse(a.created_at) > dismissedAt);

  if (loading || nuevos.length === 0) return null;

  const total = nuevos.length;
  const visibles = nuevos.slice(0, limit);

  return (
    <PremiumBanner
      tone="novedad"
      icon={<ClipboardCheck size={20} />}
      kicker="Gestoría externa · en vivo"
      ariaLabel="Gestoría externa"
      title={
        <>
          <span key={total} className="tabular-nums">{total}</span>{' '}
          {total === 1 ? 'novedad para revisar' : 'novedades para revisar'}
        </>
      }
      onDismiss={dismiss}
      dismissLabel="Ocultar hasta que haya aportes nuevos"
      actions={
        <Link to="/gerencia/moderacion" className={premiumCtaClass('novedad')}>
          Ir a Moderación{total > visibles.length ? ` (${total})` : ''}
          <ArrowRight size={14} />
        </Link>
      }
    >
      <p className="text-white/80">
        La gestoría mandó novedades. Revisá y publicá lo que ve el cliente.
      </p>
      <ul className="mt-3 space-y-1.5">
        {visibles.map((a) => (
          <li key={a.linea_id} className="flex items-start gap-2 gg-chamfer-sm bg-white/5 p-1.5 ring-1 ring-white/10">
            <Link
              to={`/gerencia/trackings/${a.tramite_id}`}
              className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded px-1 py-1 transition hover:bg-white/10"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">
                  {a.cliente_nombre ?? a.tramite_codigo}
                  {a.servicio_nombre ? ` · ${a.servicio_nombre}` : ''}
                </p>
                <p className="truncate text-xs text-white/60">
                  {a.gestor_label ? `${a.gestor_label} · ` : ''}
                  {a.descripcion}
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
