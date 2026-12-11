import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from '@/lib/toast';
import {
  ArrowLeft,
  FileText,
  Trash2,
  AlertCircle,
  Building2,
  CalendarClock,
  Receipt,
  Hash,
  Download,
  Send,
  Wallet,
  CreditCard,
  Plus,
  XCircle,
  PiggyBank,
  FileMinus,
  Undo2,
} from 'lucide-react';
import {
  generateComprobantePdf,
} from '../lib/generateComprobantePdf';
import { EnviarComprobanteModal } from '../components/EnviarComprobanteModal';
import { RegistrarCobranzaDrawer } from '../components/RegistrarCobranzaDrawer';
import { AplicarSaldoAFavorDrawer } from '../components/AplicarSaldoAFavorDrawer';
import { EmitirNotaCreditoDrawer } from '../components/EmitirNotaCreditoDrawer';
import { RevertirCobranzaDialog } from '../components/RevertirCobranzaDialog';
import { getResumenAdministracion } from '@/services/api/ctaCte';
import {
  listCobranzasDeComprobante,
  desimputarCobranza,
  type CobranzaListItem,
} from '@/services/api/cobranzas';
import {
  listSentEmailsDeComprobante,
  type SentEmailRow,
} from '@/services/api/sentEmails';
import {
  formatDateShort,
  formatDateTime,
  formatTimestampDate,
  parseLocalDate,
} from '@/lib/dates';
import {
  Button,
  AnimatedNumber,
  CopyButton,
  useConfirm,
  usePrompt,
} from '@/components/common';
import { BrandLoader } from '@/components/brand/BrandLoader';
import { TrianglesAccent } from '@/components/brand/TrianglesAccent';
import {
  getComprobante,
  anularComprobante,
  anularComprobantePreview,
  transformarComprobanteAFiscal,
  listNotasCreditoDeComprobante,
  getComprobanteMini,
  type ComprobanteRow,
  type ComprobanteItemRow,
  type ComprobanteEstado,
  type CobranzaEstado,
  type NotaCreditoRef,
} from '@/services/api/comprobantes';
import { cn } from '@/lib/cn';
import { FileCheck2 } from 'lucide-react';
import { humanizeError } from '@/lib/errors';

const ESTADO_BADGES: Record<ComprobanteEstado, { label: string; cls: string }> = {
  borrador:   { label: 'Borrador',   cls: 'bg-slate-100 text-slate-600 border-slate-200' },
  procesando: { label: 'Procesando', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  autorizado: { label: 'Autorizado', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  observado:  { label: 'Observado',  cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  rechazado:  { label: 'Rechazado',  cls: 'bg-red-50 text-red-700 border-red-200' },
  anulado:    { label: 'Anulado',    cls: 'bg-red-50 text-red-700 border-red-200' },
  compensado: { label: 'Compensado', cls: 'bg-violet-50 text-violet-700 border-violet-200' },
  error:      { label: 'Error',      cls: 'bg-red-50 text-red-700 border-red-200' },
};

const COBRANZA_BADGES: Record<CobranzaEstado, { label: string; cls: string }> = {
  pendiente:   { label: 'Pendiente cobro', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  parcial:     { label: 'Cobro parcial',   cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  pagado:      { label: 'Cobrado',         cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  vencido:     { label: 'Vencido',         cls: 'bg-red-50 text-red-700 border-red-200' },
  en_recupero: { label: 'En recupero',     cls: 'bg-orange-50 text-orange-700 border-orange-200' },
  anulado:     { label: 'Anulado',         cls: 'bg-slate-100 text-slate-500 border-slate-200' },
};

export function ComprobanteDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const [comp, setComp] = useState<ComprobanteRow | null>(null);
  const [items, setItems] = useState<ComprobanteItemRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [enviarOpen, setEnviarOpen] = useState(false);
  const [cobranzaOpen, setCobranzaOpen] = useState(false);
  const [saldoFavorOpen, setSaldoFavorOpen] = useState(false);
  const [ncOpen, setNcOpen] = useState(false);
  // DGG-259 · reversión de cobranza (2 casos): guarda la fila a revertir.
  const [revertir, setRevertir] = useState<{ imputacionId: string; movimientoId: string | null; monto: number; label: string } | null>(null);
  // NCs que acreditan a este comprobante (si es positivo); o el original (si es NC).
  const [ncs, setNcs] = useState<NotaCreditoRef[]>([]);
  const [refOriginal, setRefOriginal] = useState<NotaCreditoRef | null>(null);
  const [cobranzas, setCobranzas] = useState<CobranzaListItem[]>([]);
  const [envios, setEnvios] = useState<SentEmailRow[]>([]);
  // Punto 7 (pedido Pablo): saldo a favor disponible del cliente → banner/CTA
  // proactivo para aplicarlo apenas se crea/ve el comprobante.
  const [saldoAFavorCliente, setSaldoAFavorCliente] = useState(0);

  async function load() {
    if (!id) return;
    setLoading(true);
    const [res, cobRes, sentRes] = await Promise.all([
      getComprobante(id),
      listCobranzasDeComprobante(id),
      listSentEmailsDeComprobante(id),
    ]);
    setLoading(false);
    if (!res.ok) {
      toast.error(humanizeError(res.error));
      return;
    }
    setComp(res.data.comprobante);
    setItems(res.data.items);
    if (cobRes.ok) setCobranzas(cobRes.data);
    if (sentRes.ok) setEnvios(sentRes.data);

    // DGG-259 · NCs del comprobante (si es positivo) o el original (si es NC).
    const c = res.data.comprobante;
    if (c.tipo.startsWith('NC_')) {
      setNcs([]);
      if (c.comprobante_referencia_id) {
        const refRes = await getComprobanteMini(c.comprobante_referencia_id);
        setRefOriginal(refRes.ok ? refRes.data : null);
      } else {
        setRefOriginal(null);
      }
    } else {
      setRefOriginal(null);
      const ncRes = await listNotasCreditoDeComprobante(c.id);
      setNcs(ncRes.ok ? ncRes.data : []);
    }

    // Crédito disponible del cliente (para ofrecer aplicarlo — punto 7 JL).
    const adminId = res.data.comprobante.administracion_id;
    if (adminId) {
      const rr = await getResumenAdministracion(adminId, '2000-01-01', '2100-12-31');
      if (rr.ok) setSaldoAFavorCliente(rr.data.saldo_a_favor);
    }
  }

  async function onDesimputar(imputacion_id: string, esCredito = false) {
    const ok = await confirm({
      title: esCredito ? 'Quitar saldo a favor' : 'Desimputar cobranza',
      message: esCredito
        ? 'Vas a quitar este saldo a favor del comprobante. El saldo del comprobante vuelve a subir y el crédito queda otra vez disponible para aplicarlo a otra deuda.'
        : 'Vas a anular este pago del comprobante. El movimiento de caja se borra si solo estaba imputado acá. El saldo del comprobante vuelve a subir.',
      confirmLabel: esCredito ? 'Quitar' : 'Desimputar',
      cancelLabel: 'Volver',
      danger: true,
    });
    if (!ok) return;
    const res = await desimputarCobranza(imputacion_id);
    if (!res.ok) {
      toast.error(humanizeError(res.error));
      return;
    }
    toast.success('Cobranza desimputada');
    void load();
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function onDescargarPdf() {
    if (!comp) return;
    try {
      const doc = await generateComprobantePdf({ comprobante: comp, items });
      const numStr = comp.numero
        ? `${String(comp.punto_venta).padStart(5, '0')}-${String(comp.numero).padStart(8, '0')}`
        : 'sin-numero';
      doc.save(`comprobante-${comp.tipo}-${numStr}.pdf`);
    } catch (e) {
      toast.error('No pudimos generar el PDF', {
        description: humanizeError(e),
      });
    }
  }

  async function onAnular() {
    if (!comp) return;
    // DGG-259 · Si es una NC, "anular" = revertir la nota de crédito: el saldo del
    // comprobante original vuelve a subir. Copy dedicado (no el de anulación de factura).
    if (comp.tipo.startsWith('NC_')) {
      const okNc = await confirm({
        title: '¿Revertir esta nota de crédito?',
        message: 'La nota de crédito queda anulada y el saldo del comprobante original vuelve a subir por el mismo importe. La numeración no se reutiliza.',
        confirmLabel: 'Sí, revertir',
        cancelLabel: 'Volver',
        danger: true,
      });
      if (!okNc) return;
      const resNc = await anularComprobante(comp.id, 'Reversión de nota de crédito');
      if (!resNc.ok) { toast.error(humanizeError(resNc.error)); return; }
      toast.success('Nota de crédito revertida');
      void load();
      return;
    }
    // E-GG-86: si el comprobante ya tiene un pago, anularlo NO borra la plata:
    // el pago queda como saldo a favor del cliente. Se lo advertimos explícitamente
    // a la gerencia antes de confirmar (pedido de Pablo).
    const cobrado = Math.max(
      0,
      Number(comp.total ?? 0) - Number(comp.saldo_pendiente ?? 0),
    );
    const tienePago = cobrado > 0.001;
    const motivo = await prompt({
      title: 'Anular comprobante',
      message: `Vas a anular ${comp.tipo} #${String(comp.numero ?? 0).padStart(8, '0')}. La numeración no se reutiliza. Si es un comprobante con CAE, no se podrá anular: en su lugar emití una nota de crédito.`,
      label: 'Motivo de la anulación',
      placeholder: 'Ej: error de tipeo en la razón social',
      confirmLabel: 'Anular',
    });
    if (motivo === null) return;

    // Paquete de blindaje contable (decisión Pablo): traemos el impacto de la
    // anulación y lo OFRECEMOS en el modal antes de confirmar. El RPC auto-corrige
    // ARCA + recupero; partner se informa (borrador se regenera, pagada = ajuste).
    const prev = await anularComprobantePreview(comp.id);
    const p = prev.ok ? prev.data : null;
    const lineas: string[] = [];
    if (tienePago) {
      lineas.push(
        `• El pago de ${formatMoney(cobrado)} NO se pierde: queda como saldo a favor del cliente (aplicable a otra deuda o devolución). El dinero sigue en la caja.`,
      );
    }
    if (p && p.arca_pendientes > 0) {
      lineas.push(`• Se cancela ${p.arca_pendientes} emisión ARCA pendiente (no se le estampa CAE a un anulado).`);
    }
    if (p && p.recupero_pendientes > 0) {
      lineas.push(`• Se cancela ${p.recupero_pendientes} aviso de recupero pendiente (no se intima por este comprobante).`);
    }
    if (p && p.partner_borrador && p.partner_borrador.count > 0) {
      lineas.push(`• ${p.partner_borrador.count} atribución a partner en rendición borrador (${formatMoney(p.partner_borrador.monto)}): se excluye al regenerar esa rendición.`);
    }
    const hayPagada = !!(p && p.partner_pagada && p.partner_pagada.count > 0);
    if (hayPagada) {
      lineas.push(`⚠️ ${p!.partner_pagada.count} atribución a partner en rendición YA PAGADA (${formatMoney(p!.partner_pagada.monto)}): el partner ya cobró — registrá el ajuste en su próxima rendición.`);
    }
    const paquete = lineas.length > 0 ? '\n\nAl anular:\n' + lineas.join('\n') : '';

    const ok = await confirm({
      title: (tienePago || hayPagada)
        ? 'Revisá el impacto antes de anular'
        : '¿Confirmás la anulación?',
      message: 'Esta acción no se puede deshacer.' + paquete,
      confirmLabel: 'Sí, anular',
      cancelLabel: 'Volver',
      danger: true,
    });
    if (!ok) return;
    const res = await anularComprobante(comp.id, motivo ?? '');
    if (!res.ok) {
      toast.error(humanizeError(res.error));
      return;
    }
    toast.success('Comprobante anulado');
    void load();
  }

  // #150 · Transformar comprobante simple (X) a fiscal (A/B/C)
  async function onTransformar() {
    if (!comp) return;
    const tipo = await prompt({
      title: 'Transformar a factura fiscal',
      message: 'Vas a convertir este comprobante simple en una factura fiscal. Se asignará nueva numeración del tipo elegido y quedará en borrador, lista para enviar a ARCA.\n\nElegí el tipo: A (consumidor RI), B (RI o exento), C (consumidor monotributo).',
      label: 'Tipo destino',
      placeholder: 'A · B · C',
      confirmLabel: 'Transformar',
    });
    if (!tipo) return;
    const tipoUp = tipo.trim().toUpperCase();
    if (!['A', 'B', 'C'].includes(tipoUp)) {
      toast.error('Tipo inválido', { description: 'Elegí A, B o C.' });
      return;
    }
    const okConfirm = await confirm({
      title: `¿Transformar a factura ${tipoUp}?`,
      message: `Se asignará nuevo número del tipo ${tipoUp} y el comprobante queda listo para enviar a ARCA. La cobranza registrada se mantiene.`,
      confirmLabel: 'Sí, transformar',
      cancelLabel: 'Volver',
    });
    if (!okConfirm) return;
    const res = await transformarComprobanteAFiscal(comp.id, tipoUp as 'A' | 'B' | 'C');
    if (!res.ok) {
      toast.error('No se pudo transformar', { description: humanizeError(res.error) });
      return;
    }
    toast.success(`Transformado a factura ${tipoUp}`, {
      description: 'Quedó en borrador listo para enviar a ARCA.',
    });
    void load();
  }

  if (loading && !comp) {
    return (
      <div className="grid place-items-center p-16">
        <BrandLoader size={56} label="Abriendo comprobante" />
      </div>
    );
  }
  if (!comp) {
    return (
      <div className="mx-auto max-w-md space-y-3 p-12 text-center">
        <AlertCircle className="mx-auto text-brand-muted" />
        <p className="text-sm text-brand-muted">No encontramos este comprobante.</p>
        <Button variant="secondary" onClick={() => navigate('/gerencia/facturacion')}>
          <ArrowLeft size={15} /> Volver al listado
        </Button>
      </div>
    );
  }

  const estado = ESTADO_BADGES[comp.estado as ComprobanteEstado];
  const cobranza = COBRANZA_BADGES[comp.estado_cobranza as CobranzaEstado];
  // DGG-259 · banderas NC
  const esNC = comp.tipo.startsWith('NC_');
  const saldoComp = Number(comp.saldo_pendiente ?? 0);
  const ncsActivas = ncs.filter((n) => n.estado !== 'anulado' && n.estado !== 'borrador');
  const tieneNCActivas = ncsActivas.length > 0;
  const puedeEmitirNC = !esNC && comp.tipo === 'X' && comp.estado === 'autorizado' && saldoComp > 0;
  // E-GG-136/142: "cobrable" = saldo pendiente y estado cobrable (no anulado/rechazado/error/borrador/compensado).
  const cobrable = saldoComp > 0 && !esNC && !['anulado', 'rechazado', 'error', 'borrador', 'compensado'].includes(comp.estado);
  const numeroStr = comp.numero
    ? `${String(comp.punto_venta).padStart(5, '0')}-${String(comp.numero).padStart(8, '0')}`
    : '—';
  const venceEnDias = comp.vencimiento
    ? Math.ceil(
        (parseLocalDate(comp.vencimiento).getTime() - new Date().getTime()) /
          (1000 * 60 * 60 * 24),
      )
    : null;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <Link
        to="/gerencia/facturacion"
        className="inline-flex items-center gap-1.5 text-sm text-brand-muted transition hover:text-brand-ink"
      >
        <ArrowLeft size={14} /> Facturación
      </Link>

      {/* Cover header */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm motion-safe:animate-fade-up">
        <div className="relative h-28 bg-gradient-to-br from-brand-cyan via-brand-cyan to-brand-teal sm:h-32">
          <TrianglesAccent
            position="top-right"
            size={220}
            tone="cyan"
            density="rich"
            className="opacity-60"
          />
          <TrianglesAccent
            position="bottom-left"
            size={160}
            tone="teal"
            density="soft"
            className="opacity-40"
          />
          <span
            aria-hidden
            className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,rgba(255,255,255,0.35),transparent_55%)]"
          />
        </div>
        <div className="relative px-6 pb-5 pt-0 sm:px-8">
          <div className="-mt-10 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex items-end gap-4">
              <span className="grid h-20 w-20 shrink-0 place-items-center rounded-2xl border-4 border-white bg-gradient-to-br from-brand-cyan to-brand-teal text-white shadow-lg sm:h-24 sm:w-24">
                <FileText size={32} />
              </span>
              <div className="min-w-0 pb-1">
                <p className="kicker text-brand-cyan">Comprobante</p>
                <h1 className="break-words font-display text-2xl font-bold leading-tight text-brand-ink sm:text-3xl">
                  <span className="rounded-lg bg-slate-100 px-2 py-0.5 font-mono text-base uppercase tracking-wider">
                    {comp.tipo}
                  </span>{' '}
                  <span className="tabular">{numeroStr}</span>
                </h1>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`inline-block rounded-full border px-2.5 py-0.5 font-semibold ${estado.cls}`}
                  >
                    {estado.label}
                  </span>
                  {/* Cuando el comprobante está anulado, el chip de cobranza
                      diría también "Anulado" — redundante. Solo lo mostramos
                      si aporta información distinta al estado. */}
                  {comp.estado !== 'anulado' && (
                    <span
                      className={`inline-block rounded-full border px-2.5 py-0.5 font-semibold ${cobranza.cls}`}
                    >
                      {cobranza.label}
                    </span>
                  )}
                  {comp.cae && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">
                      CAE <span className="tabular">{comp.cae}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => void onDescargarPdf()}>
                <Download size={14} /> PDF
              </Button>
              {comp.estado !== 'anulado' && (
                <Button onClick={() => setEnviarOpen(true)}>
                  <Send size={14} /> Enviar
                </Button>
              )}
              {/* DGG-259 · Emitir nota de crédito (acredita contra el saldo pendiente). */}
              {puedeEmitirNC && (
                <Button variant="secondary" onClick={() => setNcOpen(true)}>
                  <FileMinus size={14} /> Emitir NC
                </Button>
              )}
              {/* #150 · Solo comprobantes simples (X) AUTORIZADOS sin envío a ARCA pueden transformarse
                  (un 'compensado' ya fue acreditado → no se transforma). */}
              {comp.tipo === 'X' && comp.estado === 'autorizado' && !comp.emitido_arca && (
                <Button variant="secondary" onClick={() => void onTransformar()}>
                  <FileCheck2 size={14} /> Transformar a factura
                </Button>
              )}
              {/* Anular: para una NC = "Revertir NC". Para un comprobante positivo con NCs vivas,
                  se oculta (hay que revertir las NC primero — el backend lo bloquea). */}
              {comp.estado !== 'anulado' && !comp.cae && (esNC || !tieneNCActivas) && (
                <Button variant="ghost" onClick={() => void onAnular()}>
                  <Trash2 size={14} /> {esNC ? 'Revertir NC' : 'Anular'}
                </Button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* #150 · Banner informativo cuando el comprobante es simple (sólo autorizado, no compensado/NC) */}
      {comp.tipo === 'X' && comp.estado === 'autorizado' && (
        <section className="flex items-start gap-3 rounded-2xl border border-cyan-200 bg-cyan-50/60 p-4 text-sm text-cyan-900 shadow-sm">
          <FileCheck2 className="mt-0.5 shrink-0 text-cyan-600" size={18} />
          <div className="min-w-0">
            <p className="font-semibold">Comprobante simple · sin emisión fiscal</p>
            <p className="mt-0.5 text-xs text-cyan-800/90">
              Podés cobrarlo y editarlo sin restricciones. Cuando quieras facturar formalmente,
              tocá <strong>Transformar a factura</strong> para emitirlo ante ARCA (A/B/C).
            </p>
          </div>
        </section>
      )}

      {/* DGG-259 · Si es una NOTA DE CRÉDITO: referencia al comprobante original + motivo. */}
      {esNC && (
        <section className="flex items-start gap-3 rounded-2xl border border-violet-200 bg-violet-50/60 p-4 text-sm text-violet-900 shadow-sm">
          <FileMinus className="mt-0.5 shrink-0 text-violet-600" size={18} />
          <div className="min-w-0">
            <p className="font-semibold">Nota de crédito{refOriginal ? <> de{' '}
              <Link to={`/gerencia/facturacion/${refOriginal.id}`} className="underline decoration-violet-400 underline-offset-2 hover:text-violet-700">
                {refOriginal.tipo} {String(refOriginal.punto_venta).padStart(5, '0')}-{String(refOriginal.numero ?? 0).padStart(8, '0')}
              </Link></> : ''}</p>
            <p className="mt-0.5 text-xs text-violet-800/90">
              {comp.estado === 'anulado'
                ? <>Esta nota de crédito fue <strong>revertida</strong>: ya no acredita el comprobante original (su saldo volvió a subir).</>
                : <>Acredita (compensa) el comprobante original por {formatMoney(Number(comp.total ?? 0))}.</>}
              {comp.motivo_nc ? <> Motivo: <strong>{comp.motivo_nc}</strong>.</> : ''}
            </p>
          </div>
        </section>
      )}

      {/* DGG-259 · Si el comprobante TIENE notas de crédito: listarlas con link + motivo. */}
      {!esNC && ncs.length > 0 && (
        <section className="rounded-2xl border border-violet-200 bg-white p-4 shadow-sm">
          <div className="flex items-center gap-2">
            <FileMinus className="shrink-0 text-violet-600" size={16} />
            <p className="kicker text-violet-700">Notas de crédito</p>
          </div>
          <ul className="mt-2 divide-y divide-slate-100">
            {ncs.map((n) => {
              const anulada = n.estado === 'anulado';
              return (
                <li key={n.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <Link to={`/gerencia/facturacion/${n.id}`} className="min-w-0 truncate font-medium text-brand-ink hover:text-brand-cyan">
                    {n.tipo} {String(n.punto_venta).padStart(5, '0')}-{String(n.numero ?? 0).padStart(8, '0')}
                    {n.motivo_nc ? <span className="ml-2 text-xs text-brand-muted">· {n.motivo_nc}</span> : ''}
                    {anulada ? <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-500">anulada</span> : ''}
                  </Link>
                  <span className={cn('tabular font-semibold', anulada ? 'text-brand-muted line-through' : 'text-violet-700')}>
                    −{formatMoney(Number(n.total ?? 0))}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* KPI strip */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi
          icon={Receipt}
          label="Total"
          value={
            <span className="tabular">
              $<AnimatedNumber value={Math.round(Number(comp.total ?? 0))} />
            </span>
          }
          hint={comp.moneda}
          tone="cyan"
          delay={0}
        />
        <Kpi
          icon={Hash}
          label="Saldo pendiente"
          value={
            <span className="tabular">
              $
              <AnimatedNumber
                value={Math.round(Number(comp.saldo_pendiente ?? 0))}
              />
            </span>
          }
          hint={
            comp.estado === 'compensado'
              ? 'compensado'
              : Number(comp.saldo_pendiente) === 0
                ? 'cobrado'
                : Number(comp.saldo_pendiente) < Number(comp.total)
                  ? 'parcial'
                  : 'sin pagos'
          }
          tone={Number(comp.saldo_pendiente) === 0 ? 'teal' : 'amber'}
          delay={60}
        />
        <Kpi
          icon={CalendarClock}
          label="Vencimiento"
          value={
            venceEnDias === null ? (
              <span className="text-brand-muted">—</span>
            ) : venceEnDias < 0 ? (
              <span className="text-red-600">vencido</span>
            ) : (
              <span>
                <AnimatedNumber value={venceEnDias} /> d
              </span>
            )
          }
          hint={comp.vencimiento ?? '—'}
          tone={
            venceEnDias !== null && venceEnDias < 0
              ? 'amber'
              : 'teal'
          }
          delay={120}
        />
        <Kpi
          icon={Building2}
          label="IVA total"
          value={
            <span className="tabular">
              $<AnimatedNumber value={Math.round(Number(comp.total_iva ?? 0))} />
            </span>
          }
          hint="neto + iva"
          tone="cyan"
          delay={180}
        />
      </section>

      {/* Receptor + meta */}
      <section className="grid gap-4 lg:grid-cols-3">
        <div className="card-premium relative overflow-hidden p-5 lg:col-span-2">
          <TrianglesAccent
            position="top-right"
            size={140}
            tone="cyan"
            density="soft"
            className="opacity-25"
          />
          <div className="relative">
            <p className="kicker text-brand-cyan">Receptor (snapshot)</p>
            <h2 className="mt-1 font-display text-xl font-bold text-brand-ink">
              {comp.receptor_razon_social}
            </h2>
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              <Row
                label={comp.receptor_tipo_documento.toUpperCase()}
                value={
                  <CopyButton
                    value={comp.receptor_numero_documento}
                    label={comp.receptor_tipo_documento}
                    tabular
                  />
                }
              />
              <Row
                label="Condición IVA"
                value={comp.receptor_condicion_iva.replaceAll('_', ' ')}
              />
              {comp.receptor_domicilio && (
                <Row label="Domicilio" value={comp.receptor_domicilio} />
              )}
              <Row label="Concepto" value={comp.concepto.replaceAll('_', ' y ')} />
            </dl>
          </div>
        </div>

        <div className="card-premium relative overflow-hidden p-5">
          <TrianglesAccent
            position="bottom-left"
            size={120}
            tone="teal"
            density="soft"
            className="opacity-25"
          />
          <div className="relative space-y-2 text-sm">
            <p className="kicker text-brand-cyan">Emisión</p>
            <Row label="Fecha" value={comp.fecha} />
            <Row label="Periodo" value={comp.periodo} />
            <Row label="Vencimiento" value={comp.vencimiento ?? '—'} />
            <Row
              label="Origen"
              value={
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-mono uppercase tracking-wider text-brand-muted">
                  {comp.origen}
                </span>
              }
            />
          </div>
        </div>
      </section>

      {/* Items */}
      <section className="card-premium relative overflow-hidden">
        <TrianglesAccent
          position="top-right"
          size={150}
          tone="cyan"
          density="soft"
          className="opacity-25"
        />
        <div className="relative">
          <div className="border-b border-slate-100 px-5 py-4">
            <p className="kicker text-brand-cyan">Detalle</p>
            <h3 className="mt-0.5 font-display text-lg font-bold text-brand-ink">
              {items.length} {items.length === 1 ? 'línea' : 'líneas'}
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-brand-zebra/40 text-left text-[11px] font-semibold uppercase tracking-wider text-brand-muted">
                  <th className="px-4 py-2.5 w-12">#</th>
                  <th className="px-4 py-2.5">Descripción</th>
                  <th className="px-4 py-2.5 text-right">Cant.</th>
                  <th className="px-4 py-2.5 text-right">P. unit.</th>
                  <th className="px-4 py-2.5 text-right">Bonif.</th>
                  <th className="px-4 py-2.5 text-right">IVA</th>
                  <th className="px-4 py-2.5 text-right">Subtotal</th>
                  <th className="px-4 py-2.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, idx) => (
                  <tr
                    key={it.id}
                    className="border-b border-slate-100 motion-safe:animate-fade-up"
                    style={{ animationDelay: `${Math.min(idx, 8) * 30}ms` }}
                  >
                    <td className="px-4 py-3 tabular text-brand-muted">{it.orden}</td>
                    <td className="px-4 py-3 text-brand-ink">{it.descripcion}</td>
                    <td className="px-4 py-3 text-right tabular">{it.cantidad}</td>
                    <td className="px-4 py-3 text-right tabular">
                      {formatMoney(Number(it.precio_unitario))}
                    </td>
                    <td className="px-4 py-3 text-right tabular text-brand-muted">
                      {Number(it.bonificacion_porc) > 0
                        ? `${it.bonificacion_porc}%`
                        : '—'}
                    </td>
                    <td className="px-4 py-3 text-right tabular text-brand-muted">
                      {['A', 'B'].includes(comp.tipo) ? it.alicuota_iva : '—'}
                    </td>
                    <td className="px-4 py-3 text-right tabular">
                      {formatMoney(Number(it.subtotal))}
                    </td>
                    <td className="px-4 py-3 text-right tabular font-medium text-brand-ink">
                      {formatMoney(Number(it.total))}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-brand-zebra/40 text-sm">
                <tr>
                  <td colSpan={6} className="px-4 py-2.5"></td>
                  <td className="px-4 py-2.5 text-right text-brand-muted">Neto</td>
                  <td className="px-4 py-2.5 text-right tabular">
                    {formatMoney(Number(comp.neto ?? 0))}
                  </td>
                </tr>
                <tr>
                  <td colSpan={6} className="px-4 py-1"></td>
                  <td className="px-4 py-1 text-right text-brand-muted">IVA</td>
                  <td className="px-4 py-1 text-right tabular">
                    {formatMoney(Number(comp.total_iva ?? 0))}
                  </td>
                </tr>
                <tr>
                  <td colSpan={6} className="px-4 py-2.5"></td>
                  <td className="px-4 py-2.5 text-right font-display font-bold uppercase tracking-wider text-brand-ink">
                    Total
                  </td>
                  <td className="px-4 py-2.5 text-right tabular font-display text-base font-bold text-brand-cyan">
                    {formatMoney(Number(comp.total ?? 0))}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </section>

      {/* Cobranzas */}
      <section className="card-premium relative overflow-hidden">
        <TrianglesAccent
          position="top-right" size={140} tone="teal" density="soft"
          className="opacity-25"
        />
        <div className="relative">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand-cyan-pale/40 text-brand-cyan">
                <Wallet size={18} />
              </span>
              <div>
                <p className="kicker text-brand-cyan">Cobranzas</p>
                <h3 className="font-display text-lg font-bold text-brand-ink">
                  {cobranzas.length === 0
                    ? 'Sin pagos registrados'
                    : `${cobranzas.length} ${cobranzas.length === 1 ? 'pago registrado' : 'pagos registrados'}`}
                </h3>
              </div>
            </div>
            {saldoAFavorCliente > 0 && cobrable && (
                <div className="mb-3 flex flex-col gap-2 rounded-xl border border-emerald-300/60 bg-emerald-50 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-emerald-900">
                    <PiggyBank size={14} className="mr-1 inline" />
                    Este cliente tiene{' '}
                    <strong>${Math.round(saldoAFavorCliente).toLocaleString('es-AR')}</strong>{' '}
                    a favor. ¿Aplicarlo a este comprobante?
                  </p>
                  <Button variant="secondary" onClick={() => setSaldoFavorOpen(true)}>
                    <PiggyBank size={15} /> Aplicar ahora
                  </Button>
                </div>
              )}
            {cobrable && (
                <div className="flex flex-wrap items-center gap-2">
                  {puedeEmitirNC && (
                    <Button variant="secondary" onClick={() => setNcOpen(true)}>
                      <FileMinus size={15} /> Emitir NC
                    </Button>
                  )}
                  <Button variant="secondary" onClick={() => setSaldoFavorOpen(true)}>
                    <PiggyBank size={15} /> Aplicar saldo a favor
                  </Button>
                  <Button onClick={() => setCobranzaOpen(true)}>
                    <Plus size={15} /> Registrar pago
                  </Button>
                </div>
              )}
          </div>
          {cobranzas.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-5 py-10 text-center">
              <span className="grid h-12 w-12 place-items-center rounded-xl bg-brand-cyan-pale/40 text-brand-cyan">
                <CreditCard size={20} />
              </span>
              <p className="text-sm text-brand-muted">
                Aún no se registró ningún pago para este comprobante.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 bg-brand-zebra/40 text-left text-[11px] font-semibold uppercase tracking-wider text-brand-muted">
                    <th className="px-4 py-2.5">Fecha</th>
                    <th className="px-4 py-2.5">Caja</th>
                    <th className="px-4 py-2.5">Categoría</th>
                    <th className="px-4 py-2.5">Referencia</th>
                    <th className="px-4 py-2.5 text-right">Monto</th>
                    <th className="px-4 py-2.5 w-10"></th>
                  </tr>
                </thead>
                <tbody>
                  {cobranzas.map((c, idx) => {
                    // C-3 (§6): fila de "saldo a favor aplicado" — mostrar la fecha
                    // de aplicación (imputación) y un badge, en vez de la caja/fecha
                    // del pago original (que confunde).
                    const esCredito = (c.nota ?? '').startsWith('Saldo a favor aplicado');
                    return (
                    <tr
                      key={c.id}
                      className="border-b border-slate-100 motion-safe:animate-fade-up"
                      style={{ animationDelay: `${Math.min(idx, 6) * 30}ms` }}
                    >
                      <td className="px-4 py-3 tabular text-brand-muted">
                        {/* crédito: created_at es timestamptz (instante) → TZ-aware AR,
                            no formatDateShort/date-only que retrocedería de noche (E-GG-194 §6/B#1).
                            movimiento.fecha es date-only → formatDateShort. */}
                        {esCredito
                          ? formatTimestampDate(c.created_at)
                          : formatDateShort(c.movimiento.fecha)}
                      </td>
                      <td className="px-4 py-3 text-brand-ink">
                        {esCredito ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700">
                            <PiggyBank size={11} /> Saldo a favor
                          </span>
                        ) : (
                          c.movimiento.caja_nombre ?? '—'
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-brand-muted">
                        {esCredito
                          ? 'Crédito aplicado'
                          : c.movimiento.categoria_nombre ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {c.movimiento.referencia ? (
                          <CopyButton value={c.movimiento.referencia} label="Referencia" />
                        ) : (
                          <span className="text-brand-muted">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular font-medium text-emerald-700">
                        {formatMoney(Number(c.monto_imputado))}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {comp.estado !== 'anulado' && (
                          esCredito ? (
                            <button
                              onClick={() => void onDesimputar(c.id, true)}
                              className="rounded-md p-1.5 text-brand-muted hover:bg-red-50 hover:text-red-600"
                              title="Quitar el saldo a favor (vuelve a quedar disponible)"
                            >
                              <XCircle size={14} />
                            </button>
                          ) : (
                            <button
                              onClick={() => setRevertir({
                                imputacionId: c.id,
                                movimientoId: c.movimiento.id,
                                monto: Number(c.monto_imputado),
                                label: `Cobranza · ${formatMoney(Number(c.monto_imputado))}`,
                              })}
                              className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-brand-muted hover:bg-amber-50 hover:text-amber-700"
                              title="Revertir la cobranza (anular el pago o dejarlo a cuenta)"
                            >
                              <Undo2 size={13} /> Revertir
                            </button>
                          )
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Histórico de envíos */}
      <section className="card-premium relative overflow-hidden">
        <TrianglesAccent
          position="top-right" size={140} tone="cyan" density="soft"
          className="opacity-20"
        />
        <div className="relative">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand-cyan-pale/40 text-brand-cyan">
                <Send size={18} />
              </span>
              <div>
                <p className="kicker text-brand-cyan">Histórico de envíos</p>
                <h3 className="font-display text-lg font-bold text-brand-ink">
                  {envios.length === 0
                    ? 'Sin envíos por email'
                    : `${envios.length} ${envios.length === 1 ? 'envío' : 'envíos'}`}
                </h3>
              </div>
            </div>
            {comp.estado !== 'anulado' && (
              <Button variant="secondary" onClick={() => setEnviarOpen(true)}>
                <Send size={14} /> Reenviar
              </Button>
            )}
          </div>
          {envios.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-5 py-10 text-center">
              <p className="text-sm text-brand-muted">
                Este comprobante todavía no se envió por email.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 bg-brand-zebra/40 text-left text-[11px] font-semibold uppercase tracking-wider text-brand-muted">
                    <th className="px-4 py-2.5">Fecha</th>
                    <th className="px-4 py-2.5">Destinatario</th>
                    <th className="px-4 py-2.5">Asunto</th>
                    <th className="px-4 py-2.5">Plantilla</th>
                    <th className="px-4 py-2.5">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {envios.map((e, idx) => (
                    <tr
                      key={e.id}
                      className="border-b border-slate-100 motion-safe:animate-fade-up"
                      style={{ animationDelay: `${Math.min(idx, 6) * 30}ms` }}
                    >
                      <td className="px-4 py-3 tabular text-xs text-brand-muted">
                        {formatDateTime(e.enviado_at)}
                      </td>
                      <td className="px-4 py-3 text-brand-ink">
                        {e.to_email}
                        {e.cc && (
                          <span className="block text-[11px] text-brand-muted">
                            cc: {e.cc}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-brand-ink">
                        {e.asunto}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {e.plantilla ? (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-mono uppercase tracking-wider text-brand-muted">
                            {e.plantilla}
                          </span>
                        ) : '—'}
                      </td>
                      <td className="px-4 py-3">
                        <ResendEstadoBadge estado={e.estado} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {comp.observaciones && (
        <section className="card-premium p-5">
          <p className="kicker text-brand-cyan">Observaciones internas</p>
          <p className="mt-1 whitespace-pre-wrap text-sm text-brand-ink">
            {comp.observaciones}
          </p>
        </section>
      )}

      <EnviarComprobanteModal
        open={enviarOpen}
        onClose={() => setEnviarOpen(false)}
        comprobante={comp}
        items={items}
        onSent={() => void load()}
      />
      <RegistrarCobranzaDrawer
        open={cobranzaOpen}
        onClose={() => setCobranzaOpen(false)}
        comprobante={comp}
        onSaved={() => void load()}
      />
      <AplicarSaldoAFavorDrawer
        open={saldoFavorOpen}
        onClose={() => setSaldoFavorOpen(false)}
        comprobante={comp}
        onSaved={() => void load()}
      />
      <EmitirNotaCreditoDrawer
        open={ncOpen}
        onClose={() => setNcOpen(false)}
        comprobante={comp}
        onSaved={() => void load()}
      />
      <RevertirCobranzaDialog
        open={!!revertir}
        onClose={() => setRevertir(null)}
        imputacionId={revertir?.imputacionId ?? ''}
        movimientoId={revertir?.movimientoId ?? null}
        montoCobranza={revertir?.monto ?? 0}
        label={revertir?.label}
        onDone={() => void load()}
      />
    </div>
  );
}

const RESEND_BADGES: Record<string, { label: string; cls: string }> = {
  sent:              { label: 'Enviado',      cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  delivered:         { label: 'Entregado',    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  opened:            { label: 'Abierto',      cls: 'bg-violet-50 text-violet-700 border-violet-200' },
  clicked:           { label: 'Click',        cls: 'bg-violet-50 text-violet-700 border-violet-200' },
  bounced:           { label: 'Rebotó',       cls: 'bg-red-50 text-red-700 border-red-200' },
  complained:        { label: 'Spam',         cls: 'bg-red-50 text-red-700 border-red-200' },
  delivery_delayed:  { label: 'Demorado',     cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  failed:            { label: 'Falló',        cls: 'bg-red-50 text-red-700 border-red-200' },
};

function ResendEstadoBadge({ estado }: { estado: string }) {
  const b = RESEND_BADGES[estado];
  return (
    <span
      className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-semibold ${b?.cls ?? 'bg-slate-100 text-slate-600 border-slate-200'}`}
    >
      {b?.label ?? estado}
    </span>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="kicker">{label}</dt>
      <dd className="text-sm text-brand-ink">{value}</dd>
    </div>
  );
}

function Kpi({
  icon: Icon,
  label,
  value,
  hint,
  tone,
  delay = 0,
}: {
  icon: typeof Receipt;
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone: 'cyan' | 'teal' | 'amber';
  delay?: number;
}) {
  const ring =
    tone === 'cyan'
      ? 'border-brand-cyan/30 hover:border-brand-cyan/60'
      : tone === 'teal'
        ? 'border-brand-teal/30 hover:border-brand-teal/60'
        : 'border-amber-300/50 hover:border-amber-400/70';
  const iconCls =
    tone === 'cyan'
      ? 'bg-brand-cyan-pale/50 text-brand-cyan'
      : tone === 'teal'
        ? 'bg-brand-teal/10 text-brand-teal'
        : 'bg-amber-100 text-amber-700';
  return (
    <div
      className={cn(
        'group relative overflow-hidden rounded-2xl border bg-white p-4 transition motion-safe:animate-fade-up hover:-translate-y-0.5',
        ring,
      )}
      style={{ animationDelay: `${delay}ms` }}
    >
      <TrianglesAccent
        position="top-right"
        size={110}
        tone={tone === 'amber' ? 'cyan' : tone}
        density="soft"
        className="opacity-35"
      />
      <div className="relative flex items-start gap-3">
        <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-xl', iconCls)}>
          <Icon size={16} />
        </span>
        <div className="min-w-0">
          <p className="kicker text-brand-muted">{label}</p>
          <p className="mt-0.5 font-display text-xl font-bold leading-none text-brand-ink">
            {value}
          </p>
          {hint && <p className="mt-1 text-xs text-brand-muted">{hint}</p>}
        </div>
      </div>
    </div>
  );
}

function formatMoney(n: number): string {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}
