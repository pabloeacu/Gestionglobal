// ============================================================================
// CertsRetenidosWidget · Dashboard gerencia (DGG-119)
//
// Banner cuando un alumno completó TODAS las condiciones de su curso pero el
// certificado quedó retenido porque el estado de pago de la matrícula no es
// «Pago completo». El gerente resuelve desde el curso (tab Alumnos): cambia
// el estado de pago o acredita la condición — el certificado se emite solo.
// Patrón E-GG-158: la X oculta hasta que aparezca un retenido NUEVO.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Award, ChevronRight } from 'lucide-react';
import { listCertsRetenidos, type CertRetenido } from '@/services/api/campus';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { useCardDismiss } from '@/hooks/useCardDismiss';
import { PremiumBanner } from '@/modules/portal/components/premiumBanner';

export function CertsRetenidosWidget({ limit = 5 }: { limit?: number }) {
  const [items, setItems] = useState<CertRetenido[]>([]);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    const res = await listCertsRetenidos();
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

  // Cambios en condiciones/matrículas/certificados re-fetchean.
  useRealtimeRefresh(['matricula_condiciones', 'curso_matriculas', 'certificados'], load);

  const { dismissedAt, dismiss } = useCardDismiss('gg.dismiss.certsRetenidos');
  const nuevos = items.filter((i) => Date.parse(i.detectado_at) > dismissedAt);

  if (loading || nuevos.length === 0) return null;

  const total = nuevos.length;
  const visibles = nuevos.slice(0, limit);

  return (
    <PremiumBanner
      tone="deuda"
      icon={<Award size={20} />}
      kicker="Campus · certificados retenidos"
      ariaLabel="Certificados retenidos por estado de pago"
      title={
        <>
          {total} {total === 1 ? 'certificado espera' : 'certificados esperan'} tu decisión
        </>
      }
      onDismiss={dismiss}
      dismissLabel="Ocultar hasta que haya retenciones nuevas"
    >
      <p className="text-white/80">
        Completaron el curso pero el pago no figura completo. Cambiá el estado
        de pago o acreditá la condición y el certificado se emite solo.
      </p>
      <ul className="mt-3 space-y-1.5">
        {visibles.map((i) => (
          <li
            key={i.matricula_id}
            className="flex items-start gap-2 gg-chamfer-sm bg-white/5 p-1.5 ring-1 ring-white/10"
          >
            <Link
              to={`/gerencia/campus/${i.curso_id}`}
              className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded px-1 py-1 transition hover:bg-white/10"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">
                  {i.alumno_nombre ?? 'Alumno'}
                </p>
                <p className="truncate text-xs text-white/60">
                  {i.curso_titulo} · pago: {i.estado_pago.replace('_', ' ')}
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
