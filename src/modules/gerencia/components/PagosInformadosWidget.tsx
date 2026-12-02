// ============================================================================
// PagosInformadosWidget · Dashboard gerencia (E-GG-116 · P5-A, reporte JL)
//
// "Se podrá incluir que nos avise en el inicio los pagos informados ???" → banner
// EN TIEMPO REAL en el Inicio cuando un cliente informa un pago pendiente de
// conciliar (pagos_reportados.estado='reportado'). Mismo patrón que
// AportesGestoriaWidget / DocsClientePendientesWidget, tono ÁMBAR para distinguir
// (Docs=cian, Gestoría=violeta).
//   · Vacío/cargando → no renderiza nada.
//   · Activo → contador + lista; cada uno linkea a Pagos informados para conciliar.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Wallet, ChevronRight, ArrowRight } from 'lucide-react';
import {
  listPagosReportadosGerencia,
  type PagoReportadoGerencia,
} from '@/services/api/pagosReportados';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { useCardDismiss } from '@/hooks/useCardDismiss';
import { PremiumBanner, premiumCtaClass } from '@/modules/portal/components/premiumBanner';

const MEDIO_LABEL: Record<string, string> = {
  transferencia: 'Transferencia',
  deposito: 'Depósito',
  mercadopago: 'Mercado Pago',
  efectivo: 'Efectivo',
  otro: 'Otro',
};

function money(n: number): string {
  return '$' + n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function PagosInformadosWidget({ limit = 5 }: { limit?: number }) {
  const [items, setItems] = useState<PagoReportadoGerencia[]>([]);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    const res = await listPagosReportadosGerencia('reportado');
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

  // Tiempo real (mig 0342 agregó pagos_reportados a la publicación). RLS = staff.
  useRealtimeRefresh(['pagos_reportados'], load);

  // E-GG-158 · la X oculta el card hasta que un cliente informe un pago NUEVO.
  const { dismissedAt, dismiss } = useCardDismiss('gg.dismiss.pagosInformados');
  const nuevos = items.filter((p) => Date.parse(p.created_at) > dismissedAt);

  if (loading || nuevos.length === 0) return null;

  const total = nuevos.length;
  const visibles = nuevos.slice(0, limit);

  return (
    <PremiumBanner
      tone="alto"
      icon={<Wallet size={20} />}
      kicker="Pagos informados · en vivo"
      ariaLabel="Pagos informados"
      title={
        <>
          <span key={total} className="tabular-nums">{total}</span>{' '}
          {total === 1 ? 'pago para conciliar' : 'pagos para conciliar'}
        </>
      }
      onDismiss={dismiss}
      dismissLabel="Ocultar hasta que haya pagos informados nuevos"
      actions={
        <Link to="/gerencia/facturacion/pagos-informados" className={premiumCtaClass('alto')}>
          Ir a Pagos informados{total > visibles.length ? ` (${total})` : ''}
          <ArrowRight size={14} />
        </Link>
      }
    >
      <p className="text-white/80">
        Un cliente avisó que pagó. Verificá y conciliá para que impacte el saldo.
      </p>
      <ul className="mt-3 space-y-1.5">
        {visibles.map((p) => (
          <li key={p.id} className="flex items-start gap-2 gg-chamfer-sm bg-white/5 p-1.5 ring-1 ring-white/10">
            <Link
              to="/gerencia/facturacion/pagos-informados"
              className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded px-1 py-1 transition hover:bg-white/10"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">
                  {money(p.monto)}
                  <span className="text-white/60">
                    {' · '}
                    {p.administracion_nombre ?? 'Cliente'}
                  </span>
                </p>
                <p className="truncate text-xs text-white/60">
                  {MEDIO_LABEL[p.medio] ?? p.medio}
                  {p.referencia ? ` · Ref: ${p.referencia}` : ''}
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
