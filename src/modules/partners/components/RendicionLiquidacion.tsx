import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Wallet,
  Plus,
  Pencil,
  Trash2,
  Banknote,
  ArrowLeftRight,
  Undo2,
  Sparkles,
  RotateCcw,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Link2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/cn';
import { parseLocalDate } from '@/lib/dates';
import {
  Modal,
  Button,
  Field,
  Input,
  Select,
  Textarea,
  useConfirm,
  useAlert,
} from '@/components/common';
import {
  getLiquidacion,
  getCierreCheck,
  seedConceptos,
  upsertConcepto,
  deleteConcepto,
  registrarPago,
  revertirPago,
  reabrirRendicion,
  getEgresosVinculables,
  linkearPagoExistente,
  fmtMoneda,
  RENDICION_ESTADO_BADGE,
  RENDICION_ESTADO_LABEL,
  type CierreCheck,
  type LiquidacionData,
  type RendicionConcepto,
  type RendicionPago,
  type ConceptoTipo,
  type FlujoPago,
  type RendicionEstado,
  type EgresoVinculable,
  type PartnerRendicionRow,
  type PartnerRow,
} from '@/services/api/partners';
import { getCajasConSaldo, type CajaConSaldoRow } from '@/services/api/finanzas';
import { humanizeError } from '@/lib/errors';

interface Props {
  rendicion: PartnerRendicionRow;
  partner: PartnerRow | null;
  onChanged: () => void;
}

const TIPO_LABEL: Record<ConceptoTipo, string> = {
  utilidad_partner: 'Utilidad · partner',
  utilidad_gg: 'Utilidad · GG',
  reintegro_gg: 'Reembolso a GG',
  otro: 'Otro',
};

const FLUJO_LABEL: Record<FlujoPago, string> = {
  egreso_tercero: 'Pago a tercero',
  transferencia_entre_cuentas: 'Transferencia',
};

function fmtDia(iso: string | null): string {
  if (!iso) return '—';
  try {
    return parseLocalDate(iso.slice(0, 10)).toLocaleDateString('es-AR', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
    });
  } catch {
    return iso;
  }
}

function hoyIso(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// DGG-295 F2B · Panel de liquidación: conceptos editables + pagos reales + estado.
export function RendicionLiquidacion({ rendicion, partner, onChanged }: Props) {
  const confirm = useConfirm();
  const alert = useAlert();
  const [liq, setLiq] = useState<LiquidacionData | null>(null);
  const [cierre, setCierre] = useState<CierreCheck | null>(null);
  const [cajas, setCajas] = useState<CajaConSaldoRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);

  const [editConcepto, setEditConcepto] = useState<RendicionConcepto | 'nuevo' | null>(null);
  const [pagoConcepto, setPagoConcepto] = useState<RendicionConcepto | null>(null);
  const [vinculables, setVinculables] = useState<EgresoVinculable[]>([]);
  const [showVincular, setShowVincular] = useState(false);

  const estado = rendicion.estado as RendicionEstado;
  const cajaPartner = useMemo(
    () => cajas.find((c) => c.caja_id === partner?.caja_id) ?? null,
    [cajas, partner?.caja_id],
  );

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [resLiq, resCajas, resVinc, resChk] = await Promise.all([
        getLiquidacion(rendicion.id),
        getCajasConSaldo(),
        getEgresosVinculables(rendicion.id),
        getCierreCheck(rendicion.id),
      ]);
      if (resLiq.ok) {
        setLiq(resLiq.data);
        setLoadError(false);
      } else {
        setLoadError(true);
        toast.error(`No se pudo cargar la liquidación: ${humanizeError(resLiq.error)}`);
      }
      if (resCajas.ok) setCajas(resCajas.data);
      setVinculables(resVinc.ok ? resVinc.data : []);
      setCierre(resChk.ok ? resChk.data : null);
    } catch {
      // Rechazo a nivel fetch (red/timeout): no dejar el spinner colgado (C#4b).
      setLoadError(true);
      toast.error('No se pudo cargar la liquidación. Reintentá en unos segundos.');
    } finally {
      setLoading(false);
    }
  }, [rendicion.id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Pagado por concepto (sólo pagos activos).
  const pagadoPorConcepto = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of liq?.pagos ?? []) {
      if (p.estado !== 'activo' || !p.concepto_id) continue;
      m.set(p.concepto_id, (m.get(p.concepto_id) ?? 0) + p.monto);
    }
    return m;
  }, [liq]);

  const totalConceptos = liq?.total_conceptos ?? 0;
  const totalPagado = liq?.total_pagado ?? 0;
  const pendiente = Math.max(totalConceptos - totalPagado, 0);
  const conceptos = liq?.conceptos ?? [];
  const pagos = liq?.pagos ?? [];
  const vinculablesTotal = useMemo(
    () => vinculables.reduce((a, e) => a + e.monto, 0),
    [vinculables],
  );
  // Guardrail anti doble-pago (E-GG-381): hay egresos reales en la caja sin vincular
  // y todavía queda pendiente → la liquidación pudo pagarse por fuera. Avisar.
  const mostrarGuardrail =
    conceptos.length > 0 &&
    pendiente > 0.005 &&
    vinculables.length > 0 &&
    estado !== 'cancelada' &&
    estado !== 'borrador';

  async function doChanged() {
    await reload();
    onChanged();
  }

  async function onSeed() {
    setBusy(true);
    const res = await seedConceptos(rendicion.id);
    setBusy(false);
    if (!res.ok) {
      toast.error(humanizeError(res.error));
      return;
    }
    toast.success('Conceptos sugeridos generados');
    void doChanged();
  }

  async function onDeleteConcepto(c: RendicionConcepto) {
    const ok = await confirm({
      title: 'Borrar concepto',
      message: `¿Borrar "${c.descripcion}"? Esta acción no se puede deshacer.`,
      confirmLabel: 'Borrar',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const res = await deleteConcepto(c.id);
    setBusy(false);
    if (!res.ok) {
      toast.error(humanizeError(res.error));
      return;
    }
    toast.success('Concepto borrado');
    void doChanged();
  }

  async function onRevertir(p: RendicionPago) {
    // Un pago VINCULADO sólo se desvincula (el egreso real queda intacto en la caja).
    const ok = await confirm({
      title: p.es_vinculado ? 'Desvincular egreso' : 'Revertir pago',
      message: p.es_vinculado
        ? `¿Desvincular el egreso de ${fmtMoneda(
            p.monto,
          )}? El movimiento real queda en la caja; sólo se quita de esta liquidación.`
        : `¿Revertir el pago de ${fmtMoneda(
            p.monto,
          )}? Se anulará el movimiento en la caja y el saldo se recompone.`,
      confirmLabel: p.es_vinculado ? 'Desvincular' : 'Revertir',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const res = await revertirPago(p.id, 'Reversión manual de liquidación');
    setBusy(false);
    if (!res.ok) {
      toast.error(humanizeError(res.error));
      return;
    }
    toast.success(p.es_vinculado ? 'Egreso desvinculado' : 'Pago revertido');
    void doChanged();
  }

  async function onReabrir() {
    const activos = pagos.filter((p) => p.estado === 'activo');
    setBusy(true);
    const res = await reabrirRendicion(rendicion.id);
    setBusy(false);
    if (!res.ok) {
      toast.error(humanizeError(res.error));
      return;
    }
    if (res.data === true) {
      toast.success('Rendición reabierta (vuelve a borrador)');
      void doChanged();
      return;
    }
    // Bloqueada por pagos activos → ofrecer revertirlos y reabrir.
    const ok = await confirm({
      title: 'Hay pagos asentados',
      message: `Esta rendición tiene ${activos.length} pago(s) asentado(s) por ${fmtMoneda(
        activos.reduce((a, p) => a + p.monto, 0),
      )}. Para reabrirla hay que revertirlos. ¿Revertir todos y reabrir?`,
      confirmLabel: 'Revertir todos y reabrir',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    for (const p of activos) {
      const rev = await revertirPago(p.id, 'Reversión para reapertura');
      if (!rev.ok) {
        setBusy(false);
        toast.error(`No se pudo revertir un pago: ${humanizeError(rev.error)}`);
        void doChanged();
        return;
      }
    }
    const res2 = await reabrirRendicion(rendicion.id);
    setBusy(false);
    if (!res2.ok || res2.data !== true) {
      toast.error('No se pudo reabrir tras revertir');
      void doChanged();
      return;
    }
    toast.success('Pagos revertidos y rendición reabierta');
    void doChanged();
  }

  const sinCaja = !partner?.caja_id;

  return (
    <section className="card-premium overflow-hidden p-0">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div>
          <p className="kicker inline-flex items-center gap-2 text-brand-cyan">
            <Wallet size={14} /> Liquidación
          </p>
          <p className="mt-0.5 text-sm text-brand-muted">
            Conceptos a liquidar y pagos reales desde la caja del partner.
          </p>
          <p className="mt-1 max-w-xl text-[11px] leading-snug text-brand-muted">
            El 50/50 se reparte sobre la <b>utilidad</b> (ganancia), es decir{' '}
            <b>después</b> de devolverle a GG los costos que financió. El{' '}
            <b>reembolso</b> no es ganancia: es capital de GG que vuelve a GG.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              'inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold',
              RENDICION_ESTADO_BADGE[estado],
            )}
          >
            {RENDICION_ESTADO_LABEL[estado]}
          </span>
          {estado !== 'cancelada' && estado !== 'borrador' && (
            <Button variant="ghost" onClick={() => void onReabrir()} disabled={busy}>
              <RotateCcw size={14} /> Reabrir
            </Button>
          )}
        </div>
      </header>

      {/* Totales */}
      <div className="grid grid-cols-1 gap-px bg-slate-100 sm:grid-cols-3">
        <TotalCell label="Total a liquidar" value={totalConceptos} />
        <TotalCell label="Pagado" value={totalPagado} tone="emerald" />
        <TotalCell label="Pendiente" value={pendiente} tone={pendiente > 0 ? 'rose' : 'muted'} />
      </div>

      {/* Invariante de cierre: la caja del partner debería terminar en $0 (CHECK, no candado). */}
      {cierre && !cierre.sin_caja && cierre.caja_viva != null && conceptos.length > 0 && (
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 border-t px-5 py-3 text-xs',
            cierre.ok_cierre
              ? 'border-emerald-100 bg-emerald-50/60 text-emerald-900'
              : 'border-amber-100 bg-amber-50/70 text-amber-900',
          )}
        >
          <div className="flex items-start gap-2">
            {cierre.ok_cierre ? (
              <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600" />
            ) : (
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-600" />
            )}
            <span>
              Caja del partner{' '}
              <b className="tabular">{fmtMoneda(cierre.caja_viva ?? 0)}</b> → al terminar de
              liquidar:{' '}
              <b className="tabular">{fmtMoneda(cierre.caja_proyectada_post ?? 0)}</b>{' '}
              {cierre.ok_cierre
                ? '· queda en $0 ✓'
                : '· debería quedar en $0 (revisá conceptos vs. saldo)'}
            </span>
          </div>
          {cierre.pendiente_gg > 0.005 && (
            <span className="font-semibold">
              GG tiene a cobrar de {partner?.nombre_legal ?? 'el partner'}:{' '}
              <span className="tabular">{fmtMoneda(cierre.pendiente_gg)}</span>
            </span>
          )}
        </div>
      )}

      {sinCaja && (
        <div className="flex items-start gap-2 border-t border-amber-100 bg-amber-50/60 px-5 py-3 text-xs text-amber-800">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>
            Este partner no tiene una caja bancaria vinculada. Vinculala desde{' '}
            <span className="font-semibold">Editar partner</span> para poder registrar pagos.
          </span>
        </div>
      )}

      {mostrarGuardrail && (
        <div className="flex flex-wrap items-start gap-3 border-t border-amber-200 bg-amber-50 px-5 py-3 text-xs text-amber-900">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">
              Hay {vinculables.length} egreso{vinculables.length > 1 ? 's' : ''} en la caja del
              partner sin vincular ({fmtMoneda(vinculablesTotal)}).
            </p>
            <p className="mt-0.5 text-amber-800">
              Si esta liquidación ya se pagó por fuera, <b>vinculá</b> esos egresos en vez de
              registrar un pago nuevo — así no duplicás la salida de caja.
            </p>
          </div>
          <Button
            variant="ghost"
            className="!border-amber-300 !text-amber-900"
            onClick={() => setShowVincular(true)}
            disabled={busy}
          >
            <Link2 size={14} /> Ver y vincular
          </Button>
        </div>
      )}

      {loading ? (
        <div className="grid place-items-center py-10 text-brand-muted">
          <Loader2 size={18} className="animate-spin" />
        </div>
      ) : loadError && !liq ? (
        <div className="px-5 py-8 text-center">
          <AlertTriangle size={20} className="mx-auto mb-2 text-amber-500" />
          <p className="text-sm text-brand-muted">
            No se pudo cargar la liquidación. Puede ser una interrupción momentánea de la conexión.
          </p>
          <div className="mt-4 flex justify-center">
            <Button variant="ghost" onClick={() => void reload()}>
              <RotateCcw size={14} /> Reintentar
            </Button>
          </div>
        </div>
      ) : conceptos.length === 0 ? (
        <div className="px-5 py-8 text-center">
          <p className="text-sm text-brand-muted">
            Todavía no hay conceptos. Generá los sugeridos (utilidad 50% partner, utilidad 50% GG y
            reembolso de costos financiados por GG) a partir de los totales de la rendición y el
            saldo de la caja, o agregalos a mano.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Button onClick={() => void onSeed()} disabled={busy || estado === 'cancelada'}>
              <Sparkles size={14} /> Generar conceptos sugeridos
            </Button>
            <Button variant="ghost" onClick={() => setEditConcepto('nuevo')} disabled={estado === 'cancelada'}>
              <Plus size={14} /> Agregar concepto
            </Button>
          </div>
        </div>
      ) : (
        <>
          {/* Conceptos */}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-brand-zebra text-left text-[11px] uppercase tracking-wider text-brand-muted">
                <tr>
                  <th className="px-5 py-2">Concepto</th>
                  <th className="px-4 py-2">Flujo</th>
                  <th className="px-4 py-2 text-right">Monto</th>
                  <th className="px-4 py-2 text-right">Pagado</th>
                  <th className="px-4 py-2 text-right">Pendiente</th>
                  <th className="px-4 py-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {conceptos.map((c) => {
                  const pagado = pagadoPorConcepto.get(c.id) ?? 0;
                  const pend = Math.max(c.monto - pagado, 0);
                  const cajaDest = cajas.find((x) => x.caja_id === c.caja_destino_id);
                  return (
                    <tr key={c.id} className="border-t border-slate-100 align-top">
                      <td className="px-5 py-3">
                        <span className="font-medium text-brand-ink">{c.descripcion}</span>
                        <span className="ml-2 inline-flex items-center rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                          {TIPO_LABEL[c.tipo]}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center gap-1 text-xs text-brand-muted">
                          {c.flujo === 'transferencia_entre_cuentas' ? (
                            <ArrowLeftRight size={13} />
                          ) : (
                            <Banknote size={13} />
                          )}
                          {FLUJO_LABEL[c.flujo]}
                        </span>
                        {c.flujo === 'transferencia_entre_cuentas' && (
                          <span className="block text-[10px] text-brand-muted">
                            → {cajaDest?.nombre ?? 'elegir caja'}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular font-medium text-brand-ink">
                        {fmtMoneda(c.monto)}
                      </td>
                      <td className="px-4 py-3 text-right tabular text-emerald-700">
                        {pagado > 0 ? fmtMoneda(pagado) : '—'}
                      </td>
                      <td
                        className={cn(
                          'px-4 py-3 text-right tabular font-semibold',
                          pend > 0 ? 'text-rose-700' : 'text-brand-muted',
                        )}
                      >
                        {fmtMoneda(pend)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1">
                          {(estado === 'cerrada' || estado === 'pagada_parcial') &&
                            pend > 0.005 &&
                            !sinCaja && (
                              <Button
                                variant="ghost"
                                className="!px-2 !py-1 text-xs"
                                onClick={() => setPagoConcepto(c)}
                                disabled={busy}
                              >
                                <Banknote size={13} /> Pagar
                              </Button>
                            )}
                          {estado !== 'cancelada' && (
                            <>
                              <button
                                className="rounded-md p-1.5 text-brand-muted transition hover:bg-slate-100 hover:text-brand-ink"
                                onClick={() => setEditConcepto(c)}
                                title="Editar"
                              >
                                <Pencil size={14} />
                              </button>
                              <button
                                className="rounded-md p-1.5 text-brand-muted transition hover:bg-rose-50 hover:text-rose-600"
                                onClick={() => void onDeleteConcepto(c)}
                                title="Borrar"
                              >
                                <Trash2 size={14} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {estado !== 'cancelada' && (
            <div className="border-t border-slate-100 px-5 py-3">
              <Button variant="ghost" className="text-xs" onClick={() => setEditConcepto('nuevo')}>
                <Plus size={14} /> Agregar concepto
              </Button>
            </div>
          )}
        </>
      )}

      {/* Pagos asentados */}
      {pagos.length > 0 && (
        <div className="border-t border-slate-100">
          <p className="px-5 pt-4 text-[11px] font-semibold uppercase tracking-wider text-brand-muted">
            Pagos asentados
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <tbody>
                {pagos.map((p) => {
                  const revertido = p.estado === 'revertido';
                  return (
                    <tr
                      key={p.id}
                      className={cn('border-t border-slate-100', revertido && 'opacity-55')}
                    >
                      <td className="px-5 py-2.5 text-xs text-brand-muted tabular whitespace-nowrap">
                        {fmtDia(p.fecha)}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="inline-flex items-center gap-1 text-xs text-brand-muted">
                          {p.es_vinculado ? (
                            <Link2 size={12} />
                          ) : p.flujo === 'transferencia_entre_cuentas' ? (
                            <ArrowLeftRight size={12} />
                          ) : (
                            <Banknote size={12} />
                          )}
                          {p.es_vinculado ? 'Egreso vinculado' : FLUJO_LABEL[p.flujo]}
                        </span>
                      </td>
                      <td
                        className={cn(
                          'px-4 py-2.5 text-right tabular font-semibold',
                          revertido ? 'text-brand-muted line-through' : 'text-brand-ink',
                        )}
                      >
                        {fmtMoneda(p.monto)}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        {revertido ? (
                          <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
                            Revertido
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                            Activo
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="flex items-center justify-end gap-2">
                          {p.movimiento_id && (
                            <Link
                              to="/gerencia/finanzas"
                              className="inline-flex items-center gap-0.5 text-[11px] text-brand-cyan hover:underline"
                              title="Ver en Movimientos"
                            >
                              <ExternalLink size={12} /> Caja
                            </Link>
                          )}
                          {!revertido && estado !== 'cancelada' && (
                            <button
                              className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-1 text-[11px] text-rose-600 transition hover:bg-rose-50"
                              onClick={() => void onRevertir(p)}
                              disabled={busy}
                            >
                              <Undo2 size={12} /> {p.es_vinculado ? 'Desvincular' : 'Revertir'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modales */}
      {editConcepto && (
        <ConceptoEditor
          rendicionId={rendicion.id}
          concepto={editConcepto === 'nuevo' ? null : editConcepto}
          cajas={cajas}
          onClose={() => setEditConcepto(null)}
          onSaved={() => {
            setEditConcepto(null);
            void doChanged();
          }}
        />
      )}
      {pagoConcepto && cajaPartner && (
        <PagoModal
          rendicion={rendicion}
          concepto={pagoConcepto}
          cajaPartner={cajaPartner}
          pagadoPrevio={pagadoPorConcepto.get(pagoConcepto.id) ?? 0}
          cajas={cajas}
          onClose={() => setPagoConcepto(null)}
          onSaved={() => {
            setPagoConcepto(null);
            void doChanged();
          }}
          onAlert={(m) => void alert({ title: 'No se pudo registrar', message: m })}
        />
      )}
      {showVincular && (
        <VincularModal
          rendicionId={rendicion.id}
          vinculables={vinculables}
          conceptos={conceptos}
          pagadoPorConcepto={pagadoPorConcepto}
          onClose={() => setShowVincular(false)}
          onChanged={() => void doChanged()}
          onAlert={(m) => void alert({ title: 'No se pudo vincular', message: m })}
        />
      )}
    </section>
  );
}

function TotalCell({
  label,
  value,
  tone = 'ink',
}: {
  label: string;
  value: number;
  tone?: 'ink' | 'emerald' | 'rose' | 'muted';
}) {
  const color =
    tone === 'emerald'
      ? 'text-emerald-700'
      : tone === 'rose'
        ? 'text-rose-700'
        : tone === 'muted'
          ? 'text-brand-muted'
          : 'text-brand-ink';
  return (
    <div className="bg-white px-5 py-3">
      <p className="kicker text-brand-muted">{label}</p>
      <p className={cn('font-display text-xl font-bold tabular', color)}>{fmtMoneda(value)}</p>
    </div>
  );
}

// ── Editor de concepto ──────────────────────────────────────────────────────
function ConceptoEditor({
  rendicionId,
  concepto,
  cajas,
  onClose,
  onSaved,
}: {
  rendicionId: string;
  concepto: RendicionConcepto | null;
  cajas: CajaConSaldoRow[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [tipo, setTipo] = useState<ConceptoTipo>(concepto?.tipo ?? 'otro');
  const [descripcion, setDescripcion] = useState(concepto?.descripcion ?? '');
  const [monto, setMonto] = useState(concepto ? String(concepto.monto) : '');
  const [flujo, setFlujo] = useState<FlujoPago>(concepto?.flujo ?? 'egreso_tercero');
  const [cajaDestino, setCajaDestino] = useState(concepto?.caja_destino_id ?? '');
  const [saving, setSaving] = useState(false);

  async function onSave() {
    const montoNum = Number(monto);
    if (!descripcion.trim()) {
      toast.error('Indicá una descripción');
      return;
    }
    if (!Number.isFinite(montoNum) || montoNum < 0) {
      toast.error('Monto inválido');
      return;
    }
    if (flujo === 'transferencia_entre_cuentas' && !cajaDestino) {
      toast.error('Elegí la caja de destino de la transferencia');
      return;
    }
    setSaving(true);
    const res = await upsertConcepto({
      rendicionId,
      conceptoId: concepto?.id ?? null,
      tipo,
      descripcion: descripcion.trim(),
      monto: montoNum,
      flujo,
      cajaDestinoId: flujo === 'transferencia_entre_cuentas' ? cajaDestino : null,
      orden: concepto?.orden ?? 99,
    });
    setSaving(false);
    if (!res.ok) {
      toast.error(humanizeError(res.error));
      return;
    }
    toast.success(concepto ? 'Concepto actualizado' : 'Concepto agregado');
    onSaved();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={concepto ? 'Editar concepto' : 'Nuevo concepto'}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={() => void onSave()} disabled={saving}>
            {saving ? 'Guardando…' : 'Guardar'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Tipo">
            <Select value={tipo} onChange={(e) => setTipo(e.target.value as ConceptoTipo)}>
              <option value="utilidad_partner">Utilidad 50% · partner (ganancia)</option>
              <option value="utilidad_gg">Utilidad 50% · GG (ganancia)</option>
              <option value="reintegro_gg">Reembolso de costos a GG (no es ganancia)</option>
              <option value="otro">Otro</option>
            </Select>
          </Field>
          <Field label="Monto">
            <Input
              type="number"
              inputMode="decimal"
              step="0.01"
              value={monto}
              onChange={(e) => setMonto(e.target.value)}
              placeholder="0,00"
            />
          </Field>
        </div>
        <Field label="Descripción">
          <Input
            value={descripcion}
            onChange={(e) => setDescripcion(e.target.value)}
            placeholder="Ej: Retiro de utilidad · FundPlata"
          />
        </Field>
        <Field label="Flujo">
          <Select value={flujo} onChange={(e) => setFlujo(e.target.value as FlujoPago)}>
            <option value="egreso_tercero">Pago a tercero (egreso de la caja)</option>
            <option value="transferencia_entre_cuentas">Transferencia entre cuentas</option>
          </Select>
        </Field>
        {flujo === 'transferencia_entre_cuentas' && (
          <Field label="Caja de destino">
            <Select value={cajaDestino} onChange={(e) => setCajaDestino(e.target.value)}>
              <option value="">— Elegí la caja —</option>
              {cajas
                .filter((c) => c.activo)
                .map((c) => (
                  <option key={c.caja_id} value={c.caja_id}>
                    {c.nombre}
                  </option>
                ))}
            </Select>
          </Field>
        )}
      </div>
    </Modal>
  );
}

// ── Modal de registrar pago ─────────────────────────────────────────────────
function PagoModal({
  rendicion,
  concepto,
  cajaPartner,
  pagadoPrevio,
  cajas,
  onClose,
  onSaved,
  onAlert,
}: {
  rendicion: PartnerRendicionRow;
  concepto: RendicionConcepto;
  cajaPartner: CajaConSaldoRow;
  pagadoPrevio: number;
  cajas: CajaConSaldoRow[];
  onClose: () => void;
  onSaved: () => void;
  onAlert: (m: string) => void;
}) {
  const pendiente = Math.max(concepto.monto - pagadoPrevio, 0);
  const [monto, setMonto] = useState(String(pendiente));
  const [flujo, setFlujo] = useState<FlujoPago>(concepto.flujo);
  const [cajaDestino, setCajaDestino] = useState(concepto.caja_destino_id ?? '');
  const [fecha, setFecha] = useState(hoyIso());
  const [sufijo, setSufijo] = useState('');
  const [saving, setSaving] = useState(false);

  const montoNum = Number(monto);
  const esTransfer = flujo === 'transferencia_entre_cuentas';
  const cajaDest = cajas.find((c) => c.caja_id === cajaDestino);
  const saldoDespues = cajaPartner.saldo - (Number.isFinite(montoNum) ? montoNum : 0);

  const excedePendiente = Number.isFinite(montoNum) && montoNum > pendiente + 0.005;
  // Epsilon para no gritar "caja en negativo" por una cola de float al pagar el pendiente exacto
  // (String(pendiente) puede arrastrar ...0001). Sub-centavo = tratado como $0.
  const saldoNegativo = saldoDespues < -0.005;
  const saldoDespuesShow = Math.abs(saldoDespues) < 0.005 ? 0 : saldoDespues;

  async function onConfirm() {
    if (!Number.isFinite(montoNum) || montoNum <= 0) {
      toast.error('Monto inválido');
      return;
    }
    // F2 guardrail (espejo del server): no sobre-pagar el concepto.
    if (excedePendiente) {
      toast.error(
        `El pago supera lo que falta pagar de este concepto (${fmtMoneda(pendiente)}). Subí el monto del concepto o registrá un pago menor.`,
      );
      return;
    }
    if (esTransfer && !cajaDestino) {
      toast.error('Elegí la caja de destino');
      return;
    }
    if (esTransfer && cajaDestino === cajaPartner.caja_id) {
      toast.error('La caja de destino debe ser distinta de la caja del partner');
      return;
    }
    setSaving(true);
    const res = await registrarPago({
      rendicionId: rendicion.id,
      conceptoId: concepto.id,
      monto: montoNum,
      fecha,
      flujo,
      cajaDestinoId: esTransfer ? cajaDestino : null,
      descripcionSufijo: sufijo.trim() || null,
    });
    setSaving(false);
    if (!res.ok) {
      onAlert(humanizeError(res.error));
      return;
    }
    toast.success('Pago registrado');
    onSaved();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Registrar pago"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={() => void onConfirm()} disabled={saving || excedePendiente}>
            {saving ? 'Registrando…' : 'Registrar pago'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="rounded-xl bg-brand-zebra px-4 py-3">
          <p className="text-xs text-brand-muted">Concepto</p>
          <p className="font-medium text-brand-ink">{concepto.descripcion}</p>
          <p className="mt-1 text-[11px] text-brand-muted">
            Monto {fmtMoneda(concepto.monto)} · ya pagado {fmtMoneda(pagadoPrevio)} · pendiente{' '}
            <span className="font-semibold text-rose-700">{fmtMoneda(pendiente)}</span>
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Monto a pagar">
            <Input
              type="number"
              inputMode="decimal"
              step="0.01"
              value={monto}
              onChange={(e) => setMonto(e.target.value)}
            />
          </Field>
          <Field label="Fecha">
            <Input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} />
          </Field>
        </div>

        <Field label="Forma">
          <Select value={flujo} onChange={(e) => setFlujo(e.target.value as FlujoPago)}>
            <option value="egreso_tercero">Pago a tercero (egreso de la caja)</option>
            <option value="transferencia_entre_cuentas">Transferencia entre cuentas</option>
          </Select>
        </Field>

        {esTransfer && (
          <Field label="Caja de destino">
            <Select value={cajaDestino} onChange={(e) => setCajaDestino(e.target.value)}>
              <option value="">— Elegí la caja —</option>
              {cajas
                .filter((c) => c.activo && c.caja_id !== cajaPartner.caja_id)
                .map((c) => (
                  <option key={c.caja_id} value={c.caja_id}>
                    {c.nombre}
                  </option>
                ))}
            </Select>
          </Field>
        )}

        <Field label="Detalle adicional (opcional)">
          <Textarea
            rows={2}
            value={sufijo}
            onChange={(e) => setSufijo(e.target.value)}
            placeholder="Ej: nº de transferencia, observación…"
          />
        </Field>

        {/* Impacto contable */}
        <div className="rounded-xl border border-brand-cyan/20 bg-brand-cyan-pale/20 px-4 py-3 text-xs">
          <p className="kicker mb-1 text-brand-cyan">Impacto</p>
          <div className="flex items-center justify-between">
            <span className="text-brand-muted">Sale de · {cajaPartner.nombre}</span>
            <span className="tabular font-semibold text-rose-700">− {fmtMoneda(montoNum || 0)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-brand-muted">Saldo tras el pago</span>
            <span
              className={cn(
                'tabular font-semibold',
                saldoNegativo ? 'text-rose-700' : 'text-brand-ink',
              )}
            >
              {fmtMoneda(saldoDespuesShow)}
            </span>
          </div>
          {esTransfer && cajaDest && (
            <div className="mt-1 flex items-center justify-between border-t border-brand-cyan/15 pt-1">
              <span className="text-brand-muted">Ingresa a · {cajaDest.nombre}</span>
              <span className="tabular font-semibold text-emerald-700">+ {fmtMoneda(montoNum || 0)}</span>
            </div>
          )}
          {excedePendiente && (
            <p className="mt-1 text-[11px] text-rose-700">
              ⚠ Supera el pendiente del concepto ({fmtMoneda(pendiente)}). Ajustá el monto.
            </p>
          )}
          {saldoNegativo && (
            <p className="mt-1 text-[11px] text-rose-700">
              ⚠ El saldo de la caja queda en negativo.
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ── Modal de vincular egresos YA asentados (anti doble-pago, E-GG-381) ───────
function VincularModal({
  rendicionId,
  vinculables,
  conceptos,
  pagadoPorConcepto,
  onClose,
  onChanged,
  onAlert,
}: {
  rendicionId: string;
  vinculables: EgresoVinculable[];
  conceptos: RendicionConcepto[];
  pagadoPorConcepto: Map<string, number>;
  onClose: () => void;
  onChanged: () => void;
  onAlert: (m: string) => void;
}) {
  const pendienteDe = (c: RendicionConcepto) =>
    Math.max(c.monto - (pagadoPorConcepto.get(c.id) ?? 0), 0);
  const disponibles = conceptos.filter((c) => pendienteDe(c) > 0.005);

  const sugerido = useCallback(
    (e: EgresoVinculable): string => {
      const exacto = disponibles.find((c) => Math.abs(pendienteDe(c) - e.monto) < 0.005);
      return exacto?.id ?? disponibles[0]?.id ?? '';
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [disponibles],
  );

  const [sel, setSel] = useState<Record<string, string>>({});
  const [linkingId, setLinkingId] = useState<string | null>(null);

  // Valor efectivo del select: lo elegido si sigue disponible, si no la sugerencia.
  const valorSel = (e: EgresoVinculable): string => {
    const elegido = sel[e.id];
    if (elegido && disponibles.some((c) => c.id === elegido)) return elegido;
    return sugerido(e);
  };

  async function onVincular(e: EgresoVinculable) {
    const conceptoId = valorSel(e);
    if (!conceptoId) {
      toast.error('Elegí a qué concepto corresponde');
      return;
    }
    setLinkingId(e.id);
    const res = await linkearPagoExistente({ rendicionId, conceptoId, movimientoId: e.id });
    setLinkingId(null);
    if (!res.ok) {
      onAlert(humanizeError(res.error));
      return;
    }
    toast.success('Egreso vinculado');
    onChanged();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Vincular egresos ya asentados"
      footer={
        <div className="flex justify-end">
          <Button variant="ghost" onClick={onClose}>
            Cerrar
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <p className="text-xs text-brand-muted">
          Estos egresos ya salieron de la caja del partner. Vinculalos al concepto que
          corresponde en vez de registrar un pago nuevo — así reflejás la liquidación sin
          duplicar la salida de caja.
        </p>

        {vinculables.length === 0 ? (
          <p className="rounded-xl bg-brand-zebra px-4 py-6 text-center text-sm text-brand-muted">
            No quedan egresos sin vincular.
          </p>
        ) : (
          <div className="space-y-2">
            {vinculables.map((e) => {
              // F2 guardrail (espejo del server): un egreso no puede superar el pendiente del
              // concepto elegido (sobre-imputación). Avisar y bloquear el botón.
              const cSel = disponibles.find((c) => c.id === valorSel(e));
              const excede = cSel ? e.monto > pendienteDe(cSel) + 0.005 : false;
              return (
                <div
                  key={e.id}
                  className="rounded-xl border border-slate-200 px-3 py-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="line-clamp-2 text-sm text-brand-ink">
                        {e.descripcion ?? 'Egreso'}
                      </p>
                      <p className="text-[11px] text-brand-muted tabular">{fmtDia(e.fecha)}</p>
                    </div>
                    <span className="tabular font-semibold text-rose-700 whitespace-nowrap">
                      − {fmtMoneda(e.monto)}
                    </span>
                  </div>
                  <div className="mt-2 flex items-end gap-2">
                    <Field label="Imputar al concepto" className="flex-1">
                      <Select
                        value={valorSel(e)}
                        onChange={(ev) => setSel((s) => ({ ...s, [e.id]: ev.target.value }))}
                        disabled={disponibles.length === 0 || linkingId !== null}
                      >
                        {disponibles.length === 0 && <option value="">— sin conceptos pendientes —</option>}
                        {disponibles.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.descripcion} (pendiente {fmtMoneda(pendienteDe(c))})
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Button
                      className="!px-3"
                      onClick={() => void onVincular(e)}
                      disabled={linkingId !== null || disponibles.length === 0 || excede}
                    >
                      {linkingId === e.id ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Link2 size={14} />
                      )}{' '}
                      Vincular
                    </Button>
                  </div>
                  {excede && (
                    <p className="mt-1.5 text-[11px] text-rose-700">
                      ⚠ Este egreso supera el pendiente del concepto elegido (
                      {fmtMoneda(cSel ? pendienteDe(cSel) : 0)}). Elegí un concepto con pendiente
                      suficiente o ajustá el concepto.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
