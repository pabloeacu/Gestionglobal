// ============================================================================
// EgresadosSinCertWidget · Dashboard gerencia (DGG-166, pedido de Pablo)
//
// "Para los cursos que NO tengan configurada la extensión automática del
//  certificado (p. ej. CABA, cuya certificación depende de terceros), cuando un
//  alumno egresa hay que avisar a gerencia por banner + push + mail para
//  gestionarlo por afuera."
//
// Espejo del patrón ListoParaCerrarWidget. El push+mail+campanita los dispara el
// trigger `trg_matricula_condiciones_avisar_egreso` (mig 0471); este banner es el
// refuerzo persistente en el Inicio. Lista los egresados (todas las condiciones
// cumplidas) de cursos con `cert_emite_auto=false` sin certificado emitido. Cada
// item linkea a la pestaña Alumnos del curso, donde gerencia emite el cert a mano.
// Cuando el gerente emite el certificado, la fila desaparece sola (realtime).
// Tono ámbar (acción pendiente). Vacío → no renderiza.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Award, ChevronRight } from 'lucide-react';
import { fetchEgresadosSinCert, type EgresadoSinCertRow } from '@/services/api/dashboard';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { useCardDismiss } from '@/hooks/useCardDismiss';
import { PremiumBanner } from '@/modules/portal/components/premiumBanner';
import { CertificadoExternoButton } from '@/modules/campus/components/CertificadoExternoButton';

export function EgresadosSinCertWidget({ limit = 6 }: { limit?: number }) {
  const [items, setItems] = useState<EgresadoSinCertRow[]>([]);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    const res = await fetchEgresadosSinCert();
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

  // Realtime: el alumno cumple la última condición (egresa) o el gerente emite el
  // certificado → re-fetch para que el banner aparezca/desaparezca solo.
  useRealtimeRefresh(['matricula_condiciones', 'curso_matriculas', 'certificados'], load);

  // La X oculta el card hasta que aparezca un egresado NUEVO.
  const { dismissedAt, dismiss } = useCardDismiss('gg.dismiss.egresadosSinCert');
  const nuevos = items.filter((i) => Date.parse(i.egreso_desde) > dismissedAt);

  if (loading || nuevos.length === 0) return null;

  const total = nuevos.length;
  const visibles = nuevos.slice(0, limit);

  return (
    <PremiumBanner
      tone="exito"
      icon={<Award size={20} />}
      kicker="Cursos · certificado a gestionar"
      ariaLabel="Egresados sin certificado automático para gestionar a mano"
      title={
        <>
          <span key={total} className="inline-block animate-fade-in tabular-nums">
            {total}
          </span>{' '}
          {total === 1 ? 'egresado sin certificado automático' : 'egresados sin certificado automático'}
        </>
      }
      onDismiss={dismiss}
      dismissLabel="Ocultar hasta que haya un nuevo egresado por certificar"
    >
      <p className="text-white/80">
        Completaron todas las condiciones, pero el curso no emite el certificado solo. Es tiempo de
        gestionarlo para completar la graduación.
      </p>
      <ul className="mt-3 space-y-1.5">
        {visibles.map((i) => (
          <li
            key={i.matricula_id}
            className="flex items-center gap-2 gg-chamfer-sm bg-white/5 p-1.5 ring-1 ring-white/10"
          >
            <Link
              to={`/gerencia/campus/${i.curso_id}`}
              className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded px-1 py-1 transition hover:bg-white/10"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">{i.alumno_nombre}</p>
                <p className="truncate text-xs text-white/60">{i.curso_titulo ?? 'Curso'}</p>
              </div>
              <ChevronRight
                size={16}
                className="shrink-0 text-white/50 transition group-hover:translate-x-0.5 group-hover:text-white"
              />
            </Link>
            {/* DGG-279: certificación de tercero (p.ej. GESTAR) → acción directa en
                la línea del alumno. Si lo emite GG, se gestiona desde el curso (Link). */}
            {i.cert_entidad_externa && (
              <CertificadoExternoButton
                matriculaId={i.matricula_id}
                emisor={i.cert_entidad_externa}
                alumnoNombre={i.alumno_nombre}
                onDone={load}
                label="Entregado"
                className="shrink-0 rounded-md bg-white/15 px-2.5 py-1.5 text-[11px] font-semibold text-white ring-1 ring-white/25 transition hover:bg-white/25 disabled:opacity-60"
              />
            )}
          </li>
        ))}
      </ul>
      {total > visibles.length && (
        <p className="mt-3 text-xs font-medium text-white/70">y {total - visibles.length} más…</p>
      )}
    </PremiumBanner>
  );
}
