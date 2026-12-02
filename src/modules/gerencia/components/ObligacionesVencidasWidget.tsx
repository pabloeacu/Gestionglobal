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
// Obligaciones de pago. En la RPC `listar_egresos`, `vencido` ya significa
// "estado='activo' AND saldo_pendiente > 0 AND vencimiento < CURRENT_DATE", así
// que el contador de este banner es idéntico al KPI "Vencidas" de esa pantalla.
// Tono ámbar (atención financiera), igual que el pasivo y el chip "Pendiente".
// ============================================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, CalendarClock } from 'lucide-react';
import { listObligaciones, type ObligacionEgreso } from '@/services/api/egresos';
import { formatMoneyExact } from '@/modules/finanzas/components/MoneySup';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';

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

  // Un pago contra una obligación crea un `movimientos` egreso y recalcula el
  // saldo de `egresos`; refrescamos ante cambios de esas tablas. Si alguna no
  // está en la publicación realtime, el refresh al volver al Inicio alcanza.
  useRealtimeRefresh(['egresos', 'movimientos'], load);

  // Mismo criterio exacto que el KPI "Vencidas" de ObligacionesPage.
  const vencidas = useMemo(() => items.filter((o) => o.vencido), [items]);

  if (loading || vencidas.length === 0) return null;

  const total = vencidas.length;
  const monto = vencidas.reduce((s, o) => s + Number(o.saldo_pendiente), 0);
  // `listar_egresos` ordena por vencimiento ASC entre las de saldo>0, así que la
  // primera es la más vieja; aun así lo calculamos para no depender del orden.
  const masVieja = vencidas.reduce<string | null>((min, o) => {
    if (!o.vencimiento) return min;
    return min === null || o.vencimiento < min ? o.vencimiento : min;
  }, null);

  return (
    <section className="relative overflow-hidden rounded-2xl border-2 border-amber-300/70 bg-gradient-to-br from-amber-50 via-white to-amber-50/60 p-5 shadow-md animate-fade-in">
      <header data-gg-plain className="mb-3 flex items-start gap-3">
        <span className="relative grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-amber-100 text-amber-700">
          <AlertTriangle size={18} />
          <span className="absolute -right-0.5 -top-0.5 flex h-3 w-3">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
            <span className="relative inline-flex h-3 w-3 rounded-full bg-amber-500 ring-2 ring-white" />
          </span>
        </span>
        <div className="min-w-0">
          <p className="kicker text-amber-700">Obligaciones de pago · vencidas</p>
          <h3 className="font-display text-lg font-bold text-brand-ink">
            Hay{' '}
            <span key={total} className="inline-block animate-fade-in tabular">
              {total}
            </span>{' '}
            {total === 1
              ? 'obligación por pagar vencida'
              : 'obligaciones por pagar vencidas'}
          </h3>
          <p className="mt-0.5 text-xs text-brand-muted">
            <span className="font-semibold text-amber-800 tabular-nums">
              {formatMoneyExact(monto)}
            </span>{' '}
            sin pagar y con el vencimiento ya pasado
            {masVieja ? (
              <>
                {' '}· la más vieja venció el{' '}
                <span className="tabular-nums">{fmtFecha(masVieja)}</span>
              </>
            ) : null}
            . Revisá y cancelá lo que corresponda.
          </p>
        </div>
      </header>

      <Link
        to="/gerencia/finanzas/obligaciones"
        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-700"
      >
        <CalendarClock size={13} />
        Ver obligaciones vencidas
        <ArrowRight size={13} />
      </Link>
    </section>
  );
}
