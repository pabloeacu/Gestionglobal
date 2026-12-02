// ============================================================================
// ListoParaCerrarWidget · Dashboard gerencia (DGG-153, pedido de Pablo)
//
// "El aviso 'Listo para cerrar' [mail + campanita] también tiene que aparecer
//  como banner en el Inicio, para reforzarlo y que no se nos pase."
//
// CONSIGNA (DGG-235, mig 0626/0627): "listo para cerrar" = alumno EGRESÓ
// (matrícula 'completada' o 'vencida') Y su certificado ya tiene +30 días —
// el MISMO predicado `private.curso_cert_mas30` que usan el agente de cierre
// y el aviso por-alumno (cron `gg-cursos-avisar-listo-cerrar`). Fuente única,
// sin divergencias (E-GG-241). OJO: NO es el mismo gate que el asistente
// "Cerrar y programar" del detalle (TrackingDetailPage), que aparece ya al
// egresar — el cierre MANUAL se permite a criterio del gerente antes de los
// +30d; este banner/agente es la señal de AUTO-cierre. Cada item linkea al
// detalle. Cuando el trámite se cierra, la fila desaparece sola (realtime);
// la aparición al cruzar +30d llega vía el cron de aviso (que escribe la fila).
// `listo_desde` = momento real de elegibilidad (cert+30d), no `updated_at`, para
// que el filtro de novedad (dismiss) no oculte una fila recién lista. Tono
// brand-cyan (birrete). Vacío → no renderiza.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { GraduationCap, ChevronRight } from 'lucide-react';
import { fetchListoParaCerrar, type ListoParaCerrarRow } from '@/services/api/dashboard';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { useCardDismiss } from '@/hooks/useCardDismiss';
import { PremiumBanner } from '@/modules/portal/components/premiumBanner';

export function ListoParaCerrarWidget({ limit = 6 }: { limit?: number }) {
  const [items, setItems] = useState<ListoParaCerrarRow[]>([]);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    const res = await fetchListoParaCerrar();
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

  // Realtime: la matrícula pasa a 'vencida' (cron de vencimiento) o el gerente
  // cierra el trámite → re-fetch para que el banner aparezca/desaparezca solo.
  useRealtimeRefresh(['curso_matriculas', 'tramites'], load);

  // La X oculta el card hasta que aparezca un alumno NUEVO listo para cerrar.
  const { dismissedAt, dismiss } = useCardDismiss('gg.dismiss.listoParaCerrar');
  const nuevos = items.filter((i) => Date.parse(i.listo_desde) > dismissedAt);

  if (loading || nuevos.length === 0) return null;

  const total = nuevos.length;
  const visibles = nuevos.slice(0, limit);

  return (
    <PremiumBanner
      tone="logro"
      icon={<GraduationCap size={20} />}
      kicker="Cursos · listos para cerrar"
      ariaLabel="Cursos listos para cerrar"
      title={
        <>
          <span key={total} className="tabular-nums">{total}</span>{' '}
          {total === 1 ? 'alumno listo para cerrar' : 'alumnos listos para cerrar'}
        </>
      }
      onDismiss={dismiss}
      dismissLabel="Ocultar hasta que haya un nuevo alumno listo para cerrar"
    >
      <p className="text-white/80">
        Terminaron el curso y su plazo de gracia finalizó. Cerrá el trámite y programá el próximo
        vencimiento desde el detalle.
      </p>
      <ul className="mt-3 space-y-1.5">
        {visibles.map((i) => (
          <li key={i.matricula_id} className="flex items-start gap-2 gg-chamfer-sm bg-white/5 p-1.5 ring-1 ring-white/10">
            <Link
              to={`/gerencia/trackings/${i.tramite_id}`}
              className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded px-1 py-1 transition hover:bg-white/10"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">{i.cliente_nombre}</p>
                <p className="truncate text-xs text-white/60">
                  {i.curso_titulo ?? 'Curso'}
                  {i.matricula_estado === 'vencida' ? ' · plazo de gracia finalizado' : ''}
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
      {total > visibles.length && (
        <p className="mt-3 text-xs font-medium text-white/60">
          y {total - visibles.length} más…
        </p>
      )}
    </PremiumBanner>
  );
}
