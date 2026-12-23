// #1/#2 (reporte JL) · Gerencia: cola de pagos informados por clientes.
// El cliente informa un pago (no mueve saldo); acá el gerente lo CONCILIA
// (→ registrar_cobranza_comprobante, única escritora) o lo RECHAZA.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Wallet, Check, X, Loader2, Inbox, Paperclip } from 'lucide-react';
import { Modal, Field, Input, Select, Button, usePrompt } from '@/components/common';
import { BrandLoader } from '@/components/brand/BrandLoader';
import { toast } from '@/lib/toast';
import { humanizeError } from '@/lib/errors';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { formatDateShort } from '@/lib/dates';
import {
  listPagosReportadosGerencia,
  conciliarPago,
  conciliarPagoLote,
  rechazarPago,
  getComprobantePagoUrl,
  type PagoReportadoGerencia,
} from '@/services/api/pagosReportados';
import { getCajasConSaldo, type CajaConSaldoRow } from '@/services/api/finanzas';
import { listCategoriasIngreso } from '@/services/api/cobranzas';
import { listComprobantes, type ComprobanteListItem } from '@/services/api/comprobantes';
import { listPartnersActivos, type PartnerOpcion } from '@/services/api/partners';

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

// Parseo de importe en formato argentino (mismo criterio que InformarPagoModal):
// "205.000" → 205000, "205.000,50" → 205000.50, "50000" → 50000.
function parseMontoAR(s: string): number {
  const t = (s || '').trim().replace(/\s/g, '');
  if (!t) return NaN;
  if (t.includes(',')) return parseFloat(t.replace(/\./g, '').replace(',', '.'));
  if (/^\d{1,3}(\.\d{3})+$/.test(t)) return parseFloat(t.replace(/\./g, ''));
  return parseFloat(t);
}

export function PagosInformadosPage() {
  const [pagos, setPagos] = useState<PagoReportadoGerencia[]>([]);
  const [loading, setLoading] = useState(true);
  const [cajas, setCajas] = useState<CajaConSaldoRow[]>([]);
  const [categorias, setCategorias] = useState<{ id: string; nombre: string }[]>([]);
  const [conciliando, setConciliando] = useState<PagoReportadoGerencia | null>(null);
  const prompt = usePrompt();

  const load = useCallback(async () => {
    const res = await listPagosReportadosGerencia('reportado');
    setLoading(false);
    if (res.ok) setPagos(res.data);
  }, []);

  useEffect(() => {
    void load();
    void getCajasConSaldo().then((r) => r.ok && setCajas(r.data));
    void listCategoriasIngreso().then((r) => {
      if (r.ok) setCategorias(r.data.map((c) => ({ id: c.id, nombre: c.nombre })));
    });
  }, [load]);

  useRealtimeRefresh(['pagos_reportados'], load);

  // Doc JL: ver el comprobante de transferencia que adjuntó el cliente
  // (clave para verificar pagos a la cuenta de la Fundación).
  async function verComprobante(p: PagoReportadoGerencia) {
    if (!p.archivo_path) return;
    const res = await getComprobantePagoUrl(p.archivo_path);
    if (!res.ok) {
      toast.error('No pudimos abrir el comprobante', { description: humanizeError(res.error) });
      return;
    }
    window.open(res.data, '_blank', 'noopener,noreferrer');
  }

  async function onRechazar(p: PagoReportadoGerencia) {
    const motivo = await prompt({
      title: 'Rechazar el pago informado',
      message: `${p.administracion_nombre ?? 'El cliente'} informó ${money(p.monto)}. Contale por qué no lo pudimos confirmar (se lo avisamos).`,
      placeholder: 'Ej. no encontramos la transferencia',
      confirmLabel: 'Rechazar',
    });
    if (!motivo || !motivo.trim()) return;
    const res = await rechazarPago(p.id, motivo.trim());
    if (!res.ok) {
      toast.error('No pudimos rechazar', { description: humanizeError(res.error) });
      return;
    }
    toast.success('Pago rechazado. Avisamos al cliente.');
    void load();
  }

  if (loading) {
    return (
      <div className="grid place-items-center p-16">
        <BrandLoader size={56} label="Cargando pagos informados" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <p className="kicker text-brand-cyan">Facturación</p>
        <h1 className="font-display text-3xl font-bold text-brand-ink">Pagos informados</h1>
        <p className="mt-1 text-sm text-brand-muted">
          Pagos que los clientes dijeron haber hecho, esperando conciliación. El
          saldo se mueve recién cuando conciliás (registra la cobranza real).
        </p>
      </header>

      {pagos.length === 0 ? (
        <div className="grid place-items-center gap-3 rounded-2xl border border-dashed border-slate-200 bg-white p-16 text-center">
          <span className="grid h-14 w-14 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
            <Inbox size={26} />
          </span>
          <p className="text-sm font-medium text-brand-ink">No hay pagos pendientes de conciliar.</p>
          <p className="text-xs text-brand-muted">Cuando un cliente informe un pago, aparece acá.</p>
        </div>
      ) : (
        <ul className="space-y-3">
          {pagos.map((p) => (
            <li
              key={p.id}
              className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand-cyan-pale/40 text-brand-cyan">
                    <Wallet size={16} />
                  </span>
                  <span className="font-display text-lg font-bold text-brand-ink">{money(p.monto)}</span>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-brand-muted">
                    {MEDIO_LABEL[p.medio] ?? p.medio}
                  </span>
                </div>
                <p className="mt-1 truncate text-sm text-brand-ink">
                  {p.administracion_nombre ?? 'Cliente'}
                  <span className="text-brand-muted"> · pagó el {formatDateShort(p.fecha_pago)}</span>
                </p>
                <p className="truncate text-xs text-brand-muted">
                  {p.referencia ? `Ref: ${p.referencia}` : 'Sin referencia'}
                  {p.nota ? ` · ${p.nota}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {p.archivo_path && (
                  <Button variant="tonal" onClick={() => void verComprobante(p)}>
                    <Paperclip size={14} /> Ver comprobante
                  </Button>
                )}
                <Button variant="secondary" onClick={() => void onRechazar(p)}>
                  <X size={14} /> Rechazar
                </Button>
                <Button onClick={() => setConciliando(p)}>
                  <Check size={14} /> Conciliar
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {conciliando && (
        <ConciliarModal
          pago={conciliando}
          cajas={cajas}
          categorias={categorias}
          onClose={() => setConciliando(null)}
          onDone={() => {
            setConciliando(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

// ── Modal de conciliación ────────────────────────────────────────────────────
function ConciliarModal({
  pago,
  cajas,
  categorias,
  onClose,
  onDone,
}: {
  pago: PagoReportadoGerencia;
  cajas: CajaConSaldoRow[];
  categorias: { id: string; nombre: string }[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [comprobantes, setComprobantes] = useState<ComprobanteListItem[]>([]);
  const [compId, setCompId] = useState<string>(pago.comprobante_id ?? '');
  const [cajaId, setCajaId] = useState<string>('');
  const [catId, setCatId] = useState<string>('');
  // E-GG-109 (doc JL): monto editable (pago parcial) + atribución al partner,
  // en paridad con el flujo Cta.Cte. Default = lo que informó el cliente.
  const [monto, setMonto] = useState<string>(String(pago.monto));
  const [partners, setPartners] = useState<PartnerOpcion[]>([]);
  const [partnerId, setPartnerId] = useState<string>('');
  const [saving, setSaving] = useState(false);
  // E-GG-128 (pág.4 JL): el cliente informó más que el saldo del comprobante →
  // dejar el excedente como saldo a favor (paridad con el flujo Cobrar, E-GG-113).
  const [permitirExcedente, setPermitirExcedente] = useState(false);
  // DGG-246 obs 2 (doc JL): N° de transferencia editable. Prellenado con lo que
  // informó el cliente (puede venir vacío); gerencia lo completa o corrige. Va al
  // movimiento (referencia) → se muestra como "Transf N°".
  const [referencia, setReferencia] = useState<string>(pago.referencia ?? '');
  // DGG-292 (reporte JL #1): el cliente pidió un comprobante por consorcio pero
  // transfirió el TOTAL de una vez → imputar la cobranza a VARIOS comprobantes en
  // una sola operación. `modo='lote'` = selección múltiple; `loteSel` mapea
  // comprobanteId → monto (string editable); presencia de la clave = tildado.
  const [modo, setModo] = useState<'single' | 'lote'>('single');
  const [loteSel, setLoteSel] = useState<Record<string, string>>({});

  useEffect(() => {
    // Comprobantes del cliente con saldo pendiente, para elegir a cuál imputar.
    void listComprobantes({ administracionId: pago.administracion_id, limit: 100 }).then((r) => {
      if (!r.ok) return;
      const pend = r.data.rows.filter((c) => Number(c.saldo_pendiente ?? 0) > 0);
      setComprobantes(pend);
      if (!pago.comprobante_id && pend.length === 1) setCompId(pend[0]!.id);
    });
    void listPartnersActivos().then((r) => r.ok && setPartners(r.data));
    const def = cajas.find((c) => (c as unknown as { es_default?: boolean }).es_default);
    if (def) setCajaId(def.caja_id);
  }, [pago.administracion_id, pago.comprobante_id, cajas]);

  const compSel = comprobantes.find((c) => c.id === compId);
  const saldoComp = Number(compSel?.saldo_pendiente ?? 0);
  const montoNum = parseMontoAR(monto);
  const montoValido = !Number.isNaN(montoNum) && montoNum > 0;
  const excedeSaldo = montoValido && saldoComp > 0 && montoNum > saldoComp;
  // E-GG-128: sólo bloquea el sobrepago si el gerente NO optó por dejarlo a favor.
  const bloqueaExcedente = excedeSaldo && !permitirExcedente;
  const excedente = excedeSaldo ? montoNum - saldoComp : 0;
  const saldoDespues = saldoComp - (montoValido ? montoNum : 0);

  // ── Modo LOTE (DGG-292) ──────────────────────────────────────────────────
  function toggleCompLote(c: ComprobanteListItem) {
    setLoteSel((prev) => {
      const next = { ...prev };
      if (c.id in next) delete next[c.id];
      else next[c.id] = String(Number(c.saldo_pendiente ?? 0));
      return next;
    });
  }
  function setLoteMonto(id: string, v: string) {
    setLoteSel((prev) => ({ ...prev, [id]: v }));
  }
  const loteAllChecked = comprobantes.length > 0 && comprobantes.every((c) => c.id in loteSel);
  function toggleAllLote() {
    setLoteSel(() => {
      if (loteAllChecked) return {};
      const next: Record<string, string> = {};
      for (const c of comprobantes) next[c.id] = String(Number(c.saldo_pendiente ?? 0));
      return next;
    });
  }
  const loteEntries = comprobantes
    .filter((c) => c.id in loteSel)
    .map((c) => ({ c, raw: loteSel[c.id] ?? '', monto: parseMontoAR(loteSel[c.id] ?? '') }));
  const loteTotal = loteEntries.reduce((s, e) => s + (Number.isNaN(e.monto) ? 0 : e.monto), 0);
  const loteExcede = loteEntries.some(
    (e) => !Number.isNaN(e.monto) && e.monto > Number(e.c.saldo_pendiente ?? 0) + 0.001,
  );
  const loteCadaValido = loteEntries.every(
    (e) => !Number.isNaN(e.monto) && e.monto > 0 && e.monto <= Number(e.c.saldo_pendiente ?? 0) + 0.001,
  );
  const loteValido = loteEntries.length >= 1 && loteCadaValido;
  const infoNum = Number(pago.monto);
  const loteDifiereInformado = loteEntries.length > 0 && Math.abs(loteTotal - infoNum) > 0.01;

  const puede = useMemo(
    () => (modo === 'single'
      // Gateamos en compSel (no compId): si el comprobante preseleccionado ya no
      // tiene saldo (no entra en la lista filtrada), compSel es undefined → botón
      // deshabilitado, en vez de habilitarse con saldoComp=0 (auditoría §6 A#4).
      ? Boolean(compSel && cajaId && catId && montoValido && !bloqueaExcedente && !saving)
      : Boolean(cajaId && catId && loteValido && !saving)),
    [modo, compSel, cajaId, catId, montoValido, bloqueaExcedente, loteValido, saving],
  );

  async function confirmar() {
    if (!puede || modo !== 'single') return;
    setSaving(true);
    const res = await conciliarPago({
      pagoId: pago.id,
      cajaId,
      categoriaId: catId,
      comprobanteId: compId,
      monto: montoNum,
      partnerId: partnerId || null,
      // E-GG-128 (audit §6 #3): gatear a excedeSaldo — si el check quedó tildado
      // pero el monto/comprobante ya no excede, el flag no debe viajar como true.
      permitirExcedente: permitirExcedente && excedeSaldo,
      // DGG-246 obs 2: N° de transferencia (vacío → la RPC cae a lo del cliente).
      referencia: referencia.trim() || null,
    });
    setSaving(false);
    if (!res.ok) {
      toast.error('No pudimos conciliar', { description: humanizeError(res.error) });
      return;
    }
    toast.success(
      permitirExcedente && excedeSaldo
        ? `Pago conciliado: ${money(saldoComp)} imputados + ${money(excedente)} a favor. Cliente avisado.`
        : 'Pago conciliado. Cobranza registrada y cliente avisado.',
    );
    onDone();
  }

  async function confirmarLote() {
    if (!puede || modo !== 'lote') return;
    const items = loteEntries.map((e) => ({ comprobanteId: e.c.id, monto: e.monto }));
    setSaving(true);
    const res = await conciliarPagoLote({
      pagoId: pago.id,
      cajaId,
      categoriaId: catId,
      items,
      partnerId: partnerId || null,
      referencia: referencia.trim() || null,
    });
    setSaving(false);
    if (!res.ok) {
      toast.error('No pudimos conciliar', { description: humanizeError(res.error) });
      return;
    }
    toast.success(
      `Pago conciliado: ${items.length} comprobante${items.length > 1 ? 's' : ''} por ${money(loteTotal)}. Cliente avisado.`,
    );
    onDone();
  }

  return (
    <Modal
      open
      onClose={onClose}
      kicker="Conciliar pago"
      title={`${pago.administracion_nombre ?? 'Cliente'} · ${money(pago.monto)}`}
      icon={<Wallet size={18} />}
      width={520}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={() => void (modo === 'single' ? confirmar() : confirmarLote())} disabled={!puede}>
            {saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
            {modo === 'lote' && loteEntries.length > 1
              ? `Registrar ${loteEntries.length} cobranzas`
              : 'Registrar la cobranza'}
          </Button>
        </>
      }
    >
      {/* DGG-292 (reporte JL #1): elegir entre imputar a 1 comprobante (con excedente)
          o a VARIOS en una sola operación (una transferencia → grupo de comprobantes). */}
      {comprobantes.length >= 2 && (
        <div className="mb-3 inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setModo('single')}
            className={`rounded-md px-3 py-1.5 transition ${modo === 'single' ? 'bg-white text-brand-ink shadow-sm' : 'text-brand-muted hover:text-brand-ink'}`}
          >
            Un comprobante
          </button>
          <button
            type="button"
            onClick={() => setModo('lote')}
            className={`rounded-md px-3 py-1.5 transition ${modo === 'lote' ? 'bg-white text-brand-cyan shadow-sm' : 'text-brand-muted hover:text-brand-ink'}`}
          >
            Varios comprobantes
          </button>
        </div>
      )}

      {modo === 'lote' ? (
        <Field
          label="Comprobantes a imputar"
          required
          hint="Tildá los comprobantes que cubre esta transferencia. El importe de cada uno arranca en su saldo y podés ajustarlo."
        >
          <div className="overflow-hidden rounded-xl border border-slate-200">
            <label className="flex cursor-pointer items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-brand-ink">
              <input type="checkbox" checked={loteAllChecked} onChange={toggleAllLote} className="shrink-0" />
              Seleccionar todos ({comprobantes.length})
            </label>
            <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto">
              {comprobantes.map((c) => {
                const checked = c.id in loteSel;
                const saldo = Number(c.saldo_pendiente ?? 0);
                const raw = loteSel[c.id] ?? '';
                const n = parseMontoAR(raw);
                const supera = checked && !Number.isNaN(n) && n > saldo + 0.001;
                return (
                  <div key={c.id} className={`flex items-center gap-2 px-3 py-2 ${checked ? 'bg-brand-cyan-pale/20' : ''}`}>
                    <input type="checkbox" checked={checked} onChange={() => toggleCompLote(c)} className="shrink-0" />
                    <button
                      type="button"
                      onClick={() => toggleCompLote(c)}
                      className="min-w-0 flex-1 text-left text-xs"
                    >
                      <span className="font-mono font-semibold text-brand-ink">
                        {c.tipo?.toUpperCase() ?? 'COMP'} #{String(c.numero ?? '').padStart(8, '0')}
                      </span>
                      <span className="text-brand-muted"> · saldo {money(saldo)}</span>
                    </button>
                    {checked && (
                      <div className="w-28 shrink-0">
                        <Input
                          inputMode="decimal"
                          value={raw}
                          onChange={(e) => setLoteMonto(c.id, e.target.value)}
                          className={supera ? 'border-rose-300' : ''}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          {loteExcede && (
            <p className="mt-1 text-xs text-rose-700">
              Un importe supera el saldo de su comprobante. Ajustalo: en el lote cada
              comprobante se imputa hasta su saldo (sin excedente).
            </p>
          )}
          <div className="mt-2 flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
            <span className="text-brand-muted">
              {loteEntries.length} comprobante{loteEntries.length === 1 ? '' : 's'} · informó {money(infoNum)}
            </span>
            <span className={`font-display text-sm font-bold tabular ${loteDifiereInformado ? 'text-amber-700' : 'text-brand-ink'}`}>
              Imputás {money(loteTotal)}
            </span>
          </div>
          {loteDifiereInformado && (
            <p className="mt-1 text-xs text-amber-700">
              El total a imputar ({money(loteTotal)}) difiere de lo que informó el cliente
              ({money(infoNum)}). Registramos exactamente lo que imputes acá.
            </p>
          )}
        </Field>
      ) : (
      <Field label="Comprobante a imputar" required>
        {/* E-GG-128 (audit §6 #3): al cambiar de comprobante se resetea el opt-in
            de excedente — cada comprobante exige su consentimiento fresco. */}
        <Select value={compId} onChange={(e) => { setCompId(e.target.value); setPermitirExcedente(false); }}>
          <option value="">— Elegí el comprobante —</option>
          {comprobantes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.tipo?.toUpperCase() ?? 'COMP'} #{String(c.numero ?? '').padStart(8, '0')} · saldo{' '}
              {money(Number(c.saldo_pendiente ?? 0))}
            </option>
          ))}
        </Select>
        {comprobantes.length === 0 && (
          <p className="mt-1 text-xs text-amber-700">
            Este cliente no tiene comprobantes con saldo pendiente. Emití el comprobante primero.
          </p>
        )}
      </Field>
      )}

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Caja / cuenta" required>
          <Select value={cajaId} onChange={(e) => setCajaId(e.target.value)}>
            <option value="">— Elegí —</option>
            {cajas.map((c) => (
              <option key={c.caja_id} value={c.caja_id}>
                {(c as unknown as { nombre?: string }).nombre ?? c.caja_id}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Categoría" required>
          <Select value={catId} onChange={(e) => setCatId(e.target.value)}>
            <option value="">— Elegí —</option>
            {categorias.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nombre}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {/* DGG-246 obs 2 (doc JL): N° de transferencia / comprobante. Prellenado con
          lo que informó el cliente; gerencia lo completa o corrige. Queda en el
          movimiento y se ve como "Transf N°" en Finanzas. */}
      <Field
        label="N° de transferencia / comprobante"
        className="mt-3"
        hint='Lo que informó el cliente (puede venir vacío). Completalo o corregilo: queda en el movimiento como "Transf N°".'
      >
        <Input
          value={referencia}
          onChange={(e) => setReferencia(e.target.value)}
          placeholder="Ej. 183769820930"
        />
      </Field>

      {/* DGG-292: el importe único + excedente + preview son del modo "un comprobante".
          En el lote cada comprobante trae su propio importe (arriba). */}
      {modo === 'single' && (<>
      <Field label="Importe a conciliar" required className="mt-3">
        <Input
          inputMode="decimal"
          value={monto}
          onChange={(e) => setMonto(e.target.value)}
          placeholder="0,00"
        />
        {/* E-GG-128 (pág.4 JL): sobrepago → opt-in "dejar el excedente como saldo
            a favor", en vez de sólo bloquear con "ajustá el monto". */}
        {excedeSaldo && (
          <label className="mt-2 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
            <input
              type="checkbox"
              checked={permitirExcedente}
              onChange={(e) => setPermitirExcedente(e.target.checked)}
              className="mt-0.5 shrink-0"
            />
            <span>
              El importe supera el saldo del comprobante ({money(saldoComp)}).{' '}
              {permitirExcedente ? (
                <>
                  Se imputan {money(saldoComp)} y quedan{' '}
                  <strong>{money(excedente)}</strong> como saldo a favor del cliente.
                </>
              ) : (
                <>
                  Marcá acá para <strong>dejar el excedente como saldo a favor</strong>, o
                  ajustá el monto / elegí otro comprobante.
                </>
              )}
            </span>
          </label>
        )}
        {!excedeSaldo && Number(pago.monto) !== montoNum && montoValido && (
          <p className="mt-1 text-xs text-brand-muted">
            El cliente informó {money(Number(pago.monto))}. Vas a registrar {money(montoNum)}.
          </p>
        )}
      </Field>

      {/* Preview del saldo — misma lectura que el flujo de Cta. Cte. */}
      {compId && (
        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
            <p className="text-[10px] uppercase tracking-wide text-brand-muted">Saldo actual</p>
            <p className="text-sm font-semibold text-brand-ink">{money(saldoComp)}</p>
          </div>
          <div className="rounded-lg border border-brand-cyan/30 bg-brand-cyan-pale/30 p-2">
            <p className="text-[10px] uppercase tracking-wide text-brand-cyan">Este pago</p>
            <p className="text-sm font-semibold text-brand-ink">{money(montoValido ? montoNum : 0)}</p>
          </div>
          <div
            className={`rounded-lg border p-2 ${
              permitirExcedente && excedeSaldo
                ? 'border-violet-200 bg-violet-50'
                : saldoDespues <= 0
                  ? 'border-emerald-200 bg-emerald-50'
                  : 'border-amber-200 bg-amber-50'
            }`}
          >
            <p className="text-[10px] uppercase tracking-wide text-brand-muted">
              {permitirExcedente && excedeSaldo ? 'A favor' : 'Saldo después'}
            </p>
            <p className="text-sm font-semibold text-brand-ink">
              {money(permitirExcedente && excedeSaldo ? excedente : saldoDespues)}
            </p>
          </div>
        </div>
      )}
      </>)}

      {partners.length > 0 && (
        <Field
          label="Participa partner"
          className="mt-3"
          hint="Si lo marcás, este pago entra en la rendición del partner."
        >
          <Select value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
            <option value="">— No participa —</option>
            {partners.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nombre}
              </option>
            ))}
          </Select>
        </Field>
      )}

      <p className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
        {modo === 'lote'
          ? 'Al confirmar imputamos esta transferencia a cada comprobante seleccionado (baja su saldo) con una sola operación, y le avisamos al cliente que confirmamos su pago.'
          : 'Al confirmar registramos la cobranza real contra el comprobante (baja el saldo por el importe indicado) y le avisamos al cliente que confirmamos su pago.'}
      </p>
    </Modal>
  );
}
