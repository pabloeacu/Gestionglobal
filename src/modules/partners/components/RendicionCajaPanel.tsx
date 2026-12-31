import { useEffect, useMemo, useState } from 'react';
import {
  Landmark,
  Camera,
  TrendingUp,
  TrendingDown,
  Scissors,
  Loader2,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { parseLocalDate } from '@/lib/dates';
import {
  getCajaSaldoEvolutivo,
  type CajaEvolucionRow,
} from '@/services/api/finanzas';
import { fmtMoneda, type PartnerRendicionRow, type PartnerRow } from '@/services/api/partners';

interface Props {
  rendicion: PartnerRendicionRow;
  partner: PartnerRow | null;
  // DGG-295 F2B · se incrementa al registrar/revertir un pago → re-fetch de la evolución.
  reloadToken?: number;
}

function fmtDia(iso: string | null): string {
  if (!iso) return '—';
  try {
    return parseLocalDate(iso.slice(0, 10)).toLocaleDateString('es-AR', {
      day: '2-digit',
      month: 'short',
    });
  } catch {
    return iso;
  }
}

// DGG-295 F2 · Panel de la caja bancaria del partner en la ficha de la rendición:
// foto del saldo congelada al cierre + evolución del saldo (running balance) con
// un "corte" en la fecha de cierre y resaltado de los pagos de ESTA liquidación.
export function RendicionCajaPanel({ rendicion, partner, reloadToken }: Props) {
  const cajaId = partner?.caja_id ?? null;
  const [rows, setRows] = useState<CajaEvolucionRow[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!cajaId) {
      setRows(null);
      return;
    }
    let vivo = true;
    setLoading(true);
    void (async () => {
      const res = await getCajaSaldoEvolutivo(cajaId, { limit: 60 });
      if (!vivo) return;
      setRows(res.ok ? res.data : []);
      setLoading(false);
    })();
    return () => {
      vivo = false;
    };
  }, [cajaId, reloadToken]);

  // Saldo vivo = running balance del movimiento más reciente (orden DESC).
  const saldoActual = rows && rows.length > 0 ? rows[0]!.saldo_running : null;
  const cierreDia = rendicion.cerrada_at ? rendicion.cerrada_at.slice(0, 10) : null;
  const snap = rendicion.saldo_caja_snapshot;

  // Para el corte: los movimientos con fecha > fecha de cierre son "post-cierre"
  // (la liquidación o el próximo período). Marcamos el primero post-cierre (en
  // orden descendente, el último de la lista post-cierre) con un divisor.
  const cortes = useMemo(() => {
    if (!rows || !cierreDia) return new Set<string>();
    // La lista viene DESC. El "corte" va justo encima del primer movimiento
    // cuya fecha es <= cierre (es decir, el salto de post-cierre a cierre-o-antes).
    const s = new Set<string>();
    for (let i = 0; i < rows.length; i++) {
      const prev = rows[i - 1];
      const cur = rows[i]!;
      const curPre = cur.fecha <= cierreDia;
      const prevPre = prev ? prev.fecha <= cierreDia : false;
      if (curPre && !prevPre && i > 0) s.add(cur.id);
    }
    return s;
  }, [rows, cierreDia]);

  if (!cajaId) {
    return (
      <section className="card-premium p-5">
        <p className="kicker text-brand-cyan inline-flex items-center gap-2">
          <Landmark size={14} /> Caja del partner
        </p>
        <p className="mt-2 text-sm text-brand-muted">
          Este partner no tiene una caja bancaria vinculada. Vinculala desde{' '}
          <span className="font-medium text-brand-ink">Editar partner</span> para ver
          el saldo, congelar la foto al cerrar y registrar la liquidación.
        </p>
      </section>
    );
  }

  return (
    <section className="card-premium overflow-hidden p-0">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div className="min-w-0">
          <p className="kicker text-brand-cyan inline-flex items-center gap-2">
            <Landmark size={14} /> Caja del partner
          </p>
          <p className="mt-0.5 truncate text-sm font-medium text-brand-ink">
            Evolución del saldo y corte de la liquidación
          </p>
        </div>
        <div className="flex flex-wrap items-stretch gap-2">
          {/* Foto del saldo al cierre (congelada) */}
          <div className="rounded-xl border border-brand-cyan/25 bg-brand-cyan-pale/30 px-3 py-2">
            <p className="kicker inline-flex items-center gap-1 text-brand-cyan">
              <Camera size={11} /> Saldo al cierre
            </p>
            {snap !== null && snap !== undefined ? (
              <>
                <p className="font-display text-lg font-bold tabular text-brand-ink">
                  {fmtMoneda(snap)}
                </p>
                <p className="text-[10px] text-brand-muted">
                  foto congelada {fmtDia(rendicion.saldo_caja_snapshot_at)}
                </p>
              </>
            ) : rendicion.estado === 'borrador' ? (
              <p className="mt-0.5 max-w-[11rem] text-[11px] text-brand-muted">
                la foto del saldo se congela al cerrar la rendición
              </p>
            ) : (
              <p className="mt-0.5 max-w-[11rem] text-[11px] text-brand-muted">
                sin foto (se cerró antes de activar esta función)
              </p>
            )}
          </div>
          {/* Saldo vivo */}
          <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
            <p className="kicker text-brand-muted">Saldo actual</p>
            <p
              className={cn(
                'font-display text-lg font-bold tabular',
                saldoActual !== null && saldoActual < 0 ? 'text-rose-700' : 'text-brand-ink',
              )}
            >
              {saldoActual !== null ? fmtMoneda(saldoActual) : '—'}
            </p>
          </div>
        </div>
      </header>

      {loading ? (
        <div className="grid place-items-center py-10 text-brand-muted">
          <Loader2 size={18} className="animate-spin" />
        </div>
      ) : !rows || rows.length === 0 ? (
        <p className="px-5 py-8 text-center text-sm text-brand-muted">
          La caja no tiene movimientos.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-brand-zebra text-left text-[11px] uppercase tracking-wider text-brand-muted">
              <tr>
                <th className="px-4 py-2">Fecha</th>
                <th className="px-4 py-2">Detalle</th>
                <th className="px-4 py-2 text-right">Monto</th>
                <th className="px-4 py-2 text-right">Saldo</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => {
                const esLiq = m.rendicion_id === rendicion.id;
                // E-GG-386: distinguir el pago activo del contra-asiento de reversión y
                // del leg revertido, para no mostrar un pago "activo" que ya volvió.
                const esReversion = esLiq && m.origen === 'reversion';
                const esRevertido = esLiq && !!m.revertido_at && m.origen !== 'reversion';
                const esLiqActivo = esLiq && !esReversion && !esRevertido;
                const ingreso = m.signo > 0;
                return (
                  <tr
                    key={m.id}
                    className={cn(
                      'border-t border-slate-100',
                      cortes.has(m.id) && 'border-t-2 border-dashed border-brand-cyan/50',
                      esLiqActivo && 'bg-brand-cyan-pale/20',
                      (esReversion || esRevertido) && 'bg-slate-50',
                    )}
                  >
                    <td className="whitespace-nowrap px-4 py-2 text-xs text-brand-muted tabular">
                      {fmtDia(m.fecha)}
                      {cortes.has(m.id) && (
                        <span className="ml-1 inline-flex items-center gap-0.5 text-[9px] font-semibold text-brand-cyan">
                          <Scissors size={9} /> cierre
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2">
                      <span className="line-clamp-1 text-brand-ink">
                        {m.descripcion ?? '—'}
                      </span>
                      {esLiqActivo && (
                        <span className="mt-0.5 inline-flex items-center rounded-full bg-brand-cyan/10 px-1.5 py-0.5 text-[9px] font-semibold text-brand-cyan">
                          Pago de esta rendición
                        </span>
                      )}
                      {esReversion && (
                        <span className="mt-0.5 inline-flex items-center rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold text-slate-500">
                          Reversión de pago
                        </span>
                      )}
                      {esRevertido && (
                        <span className="mt-0.5 inline-flex items-center rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold text-slate-500">
                          Pago revertido
                        </span>
                      )}
                    </td>
                    <td
                      className={cn(
                        'whitespace-nowrap px-4 py-2 text-right tabular font-medium',
                        ingreso ? 'text-emerald-700' : 'text-rose-700',
                      )}
                    >
                      <span className="inline-flex items-center justify-end gap-1">
                        {ingreso ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
                        {ingreso ? '+' : '−'} {fmtMoneda(m.monto)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-right tabular font-semibold text-brand-ink">
                      {fmtMoneda(m.saldo_running)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows[0] && rows[0].total_count > rows.length && (
            <p className="px-4 py-2 text-center text-[11px] text-brand-muted">
              Mostrando los {rows.length} movimientos más recientes de{' '}
              {rows[0].total_count}.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
