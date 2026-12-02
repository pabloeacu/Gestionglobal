// ============================================================================
// ObligacionesVencidasWidget · Dashboard gerencia (pedido Pablo 2026-12-02)
//
// Banner en el Inicio cuando GG tiene obligaciones de pago que YA VENCIERON y
// siguen impagas (pasivo en mora). Sólo aparece cuando existen — vacío →
// no renderiza nada. PERSISTENTE y no ocultable (como CredencialesModerarWidget):
// una obligación vencida sin pagar es plata que GG debe y no debería poder
// "taparse" desde el dashboard.
//
// Fuente de verdad ÚNICA (coherencia / feedback_consistencia_contable + R19):
// el mismo `listObligaciones()` + el mismo flag `vencido` que la pantalla de
// Obligaciones de pago. El contador es idéntico al KPI "Vencidas" de esa pantalla.
//
// DGG-278 · piel premium (PremiumBanner, tono 'deuda' = naranja/pasivo), misma
// familia visual que los banners del portal. Capa de presentación, lógica intacta.
// ============================================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, CalendarClock } from 'lucide-react';
import { listObligaciones, type ObligacionEgreso } from '@/services/api/egresos';
import { formatMoneyExact } from '@/modules/finanzas/components/MoneySup';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { PremiumBanner, premiumCtaClass } from '@/modules/portal/components/premiumBanner';

function fmtFecha(iso: string | null): string {
  return iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('es-AR') : '—';
}

export function ObligacionesVencidasWidget() {
  const [items, setItems] = useState<ObligacionEgreso[]>([]);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    const res = await listObligaciones(); // sólo activas; `vencido` ya exige saldo>0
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

  useRealtimeRefresh(['egresos', 'movimientos'], load);

  const vencidas = useMemo(() => items.filter((o) => o.vencido), [items]);

  if (loading || vencidas.length === 0) return null;

  const total = vencidas.length;
  const monto = vencidas.reduce((s, o) => s + Number(o.saldo_pendiente), 0);
  const masVieja = vencidas.reduce<string | null>((min, o) => {
    if (!o.vencimiento) return min;
    return min === null || o.vencimiento < min ? o.vencimiento : min;
  }, null);

  return (
    <PremiumBanner
      tone="deuda"
      icon={<AlertTriangle size={20} />}
      kicker="Obligaciones de pago · vencidas"
      ariaLabel="Obligaciones por pagar vencidas"
      title={
        <>
          Hay <span className="tabular-nums">{total}</span>{' '}
          {total === 1 ? 'obligación por pagar vencida' : 'obligaciones por pagar vencidas'}
        </>
      }
      actions={
        <Link to="/gerencia/finanzas/obligaciones" className={premiumCtaClass('deuda')}>
          <CalendarClock size={14} /> Ver obligaciones vencidas <ArrowRight size={14} />
        </Link>
      }
    >
      <span className="font-semibold tabular-nums text-white">{formatMoneyExact(monto)}</span>{' '}
      sin pagar y con el vencimiento ya pasado
      {masVieja ? (
        <>
          {' '}· la más vieja venció el{' '}
          <span className="tabular-nums">{fmtFecha(masVieja)}</span>
        </>
      ) : null}
      . Revisá y cancelá lo que corresponda.
    </PremiumBanner>
  );
}
