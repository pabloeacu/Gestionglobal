// ============================================================================
// CredencialesModerarWidget · Dashboard gerencia (DGG-275 F1)
//
// Recordatorio PERSISTENTE de credenciales de portales (DDJJ) que la gestoría
// propuso y esperan moderación. A diferencia de AportesGestoriaWidget (novedades
// EN VIVO, ocultables), este banner NO se puede ocultar: se mantiene visible
// mientras HAYA algo pendiente, porque una credencial sin publicar deja al
// cliente sin acceso. "Gerencia siempre atenta a lo que requiere su atención"
// (pedido de Pablo). El aviso push/mail/campanita lo dispara la propuesta
// (mig 0748); este widget es el backstop de cola que no desaparece.
//   · Vacío → no renderiza nada.
//   · Activo → banner con contador + lista, cada fila linkea a Moderación.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { KeyRound, ChevronRight, ArrowRight } from 'lucide-react';
import {
  fetchCredencialModeracionPendientes,
  type CredencialModeracionPendiente,
} from '@/services/api/ddjj';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { PremiumBanner, premiumCtaClass } from '@/modules/portal/components/premiumBanner';

export function CredencialesModerarWidget({ limit = 5 }: { limit?: number }) {
  const [creds, setCreds] = useState<CredencialModeracionPendiente[]>([]);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    const res = await fetchCredencialModeracionPendientes();
    if (!mountedRef.current) return;
    setLoading(false);
    if (res.ok) setCreds(res.data);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  // Las credenciales no tienen realtime propio (store con RLS deny-all, fuera de
  // la publicación). Se refresca al montar (cada vez que se vuelve al Inicio) y,
  // de paso, cuando entra cualquier novedad de gestoría (tracking_lineas).
  useRealtimeRefresh(['tracking_lineas'], load);

  if (loading || creds.length === 0) return null;

  const total = creds.length;
  const visibles = creds.slice(0, limit);

  return (
    <PremiumBanner
      tone="ddjj"
      icon={<KeyRound size={20} />}
      kicker="Portales de DDJJ · pendiente"
      ariaLabel="Credenciales de portales DDJJ pendientes de moderar"
      title={
        <>
          <span className="tabular-nums">{total}</span>{' '}
          {total === 1 ? 'credencial para revisar' : 'credenciales para revisar'}
        </>
      }
      actions={
        <Link to="/gerencia/moderacion" className={premiumCtaClass('ddjj')}>
          Ir a Moderación{total > visibles.length ? ` (${total})` : ''}
          <ArrowRight size={14} />
        </Link>
      }
    >
      <p className="text-white/80">
        La gestoría informó accesos de portales. Revisalos y publicá lo que ve el cliente.
      </p>
      <ul className="mt-3 space-y-1.5">
        {visibles.map((c) => (
          <li
            key={`cred:${c.administracionId}:${c.plataforma}`}
            className="flex items-start gap-2 gg-chamfer-sm bg-white/5 p-1.5 ring-1 ring-white/10"
          >
            <Link
              to="/gerencia/moderacion"
              className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded px-1 py-1 transition hover:bg-white/10"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">
                  {c.adminNombre ?? 'Cliente'}
                  <span className="text-white/60">
                    {' '}· Credenciales {c.plataforma === 'ddjj' ? 'DDJJ' : 'ARCA'}
                  </span>
                </p>
                <p className="truncate text-xs text-white/60">
                  {c.propPor ? `${c.propPor} · ` : ''}
                  {c.actualUsuario || c.actualTienePassword
                    ? 'Actualización propuesta'
                    : 'Credenciales nuevas'}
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
