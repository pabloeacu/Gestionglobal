// PresupuestoWizardPage · Wizard de Presupuestos (Captación · DGG-282).
// Stepper: Destinatario → Servicios → Condiciones → Revisión (preview WYSIWYG).
// El preview usa el MISMO motor que el PDF (composePages) → nunca divergen.
// Persistencia por RPC (R4/R5); el total lo recalcula el server (R18).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from '@/lib/toast';
import {
  ArrowLeft, ArrowRight, Plus, Trash2, Check, Download, Mail, Save, Send, Link2, X, Search, Loader2,
} from 'lucide-react';
import { Button, Field, Input, Select, Textarea, Stepper, useConfirm, type Step } from '@/components/common';
import { listServiciosActivos, type ServicioListItem } from '@/services/api/servicios';
import {
  quickSearchAdministraciones, getAdministracionContacto, type AdministracionQuickRow,
} from '@/services/api/administraciones';
import {
  crearPresupuesto, actualizarPresupuesto, getPresupuesto, subirPdfYMarcar, enviarPdfPorEmail,
  recalcSnapshot, unidadLabelPorModo, calcSubtotalLinea,
  type PresupuestoLinea, type PresupuestoSnapshot, type PresupuestoInput,
  type DescuentoModo, type PresupuestoEstado, type Presupuesto,
} from '@/services/api/presupuestos';
import {
  renderPresupuestoPdfBlob, descargarBlob, fmtMoney, type PresupuestoDocData,
} from '../lib/presupuestoRender';
import { PresupuestoPreview } from '../components/PresupuestoPreview';

const STEPS: Step[] = [
  { key: 'dest', label: 'Destinatario' },
  { key: 'serv', label: 'Servicios' },
  { key: 'cond', label: 'Condiciones' },
  { key: 'rev', label: 'Revisión' },
];

function lineaFromServicio(s: ServicioListItem): PresupuestoLinea {
  const modo = (s.precio_modo || 'fijo') as PresupuestoLinea['precio_modo'];
  const unidad = unidadLabelPorModo(modo);
  const incluye = Array.isArray(s.incluye) ? (s.incluye as string[]) : [];
  const precio = Number(s.precio_publico ?? 0);
  const cantidad = 1;
  return {
    servicio_id: s.id,
    codigo: s.codigo,
    categoria: s.categoria_nombre ?? '',
    nombre: s.nombre,
    precio_modo: modo,
    precio_unitario: precio,
    cantidad,
    unidad_label: unidad,
    subtotal: calcSubtotalLinea(precio, cantidad),
    resumen: s.resumen_comercial ?? '',
    incluye,
    mostrar_incluye: incluye.length > 0,
  };
}

export function PresupuestoWizardPage() {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const confirm = useConfirm();
  const isEdit = !!id && id !== 'nuevo';

  const [step, setStep] = useState(0);
  const [catalogo, setCatalogo] = useState<ServicioListItem[]>([]);
  const [cargando, setCargando] = useState(isEdit);

  // Estado del presupuesto guardado (si existe): número + id reales.
  const [guardado, setGuardado] = useState<Presupuesto | null>(null);

  // Campos del formulario
  const [destNombre, setDestNombre] = useState('');
  const [destCuit, setDestCuit] = useState('');
  const [destEmail, setDestEmail] = useState('');
  const [destBloque, setDestBloque] = useState('');
  const [administracionId, setAdministracionId] = useState<string | null>(null);
  const [prospectoId] = useState<string | null>(null);
  const [lineas, setLineas] = useState<PresupuestoLinea[]>([]);
  const [mensaje, setMensaje] = useState('');
  const [validezDias, setValidezDias] = useState<number | null>(15);
  const [formaPago, setFormaPago] = useState('');
  const [descuentoModo, setDescuentoModo] = useState<DescuentoModo>('none');
  const [descuentoValor, setDescuentoValor] = useState<number>(0);
  const [notas, setNotas] = useState('');

  // Acciones
  const [guardando, setGuardando] = useState(false);
  const [generando, setGenerando] = useState(false);
  const [enviando, setEnviando] = useState(false);

  // Carga del catálogo + (si edita) del presupuesto existente.
  useEffect(() => {
    let alive = true;
    (async () => {
      const res = await listServiciosActivos();
      if (alive && res.ok) setCatalogo(res.data.filter((s) => s.activo));
      if (isEdit && id) {
        const r = await getPresupuesto(id);
        if (alive && r.ok) {
          const p = r.data;
          setGuardado(p);
          setDestNombre(p.dest_nombre);
          setDestCuit(p.dest_cuit ?? '');
          setDestEmail(p.dest_email ?? '');
          setDestBloque(p.dest_bloque ?? '');
          setAdministracionId(p.administracion_id);
          setLineas(p.snapshot.lineas ?? []);
          setMensaje(p.snapshot.mensaje ?? '');
          setValidezDias(p.validez_dias);
          setFormaPago(p.forma_pago ?? '');
          setDescuentoModo(p.descuento_modo);
          setDescuentoValor(Number(p.descuento_valor ?? 0));
          setNotas(p.notas ?? '');
        } else if (alive && !r.ok) {
          toast.error('No se pudo cargar el presupuesto');
          navigate('/gerencia/presupuestos');
        }
      }
      if (alive) setCargando(false);
    })();
    return () => { alive = false; };
  }, [id, isEdit, navigate]);

  // Snapshot derivado (fuente de verdad del preview; el server lo revalida).
  const snapshot: PresupuestoSnapshot = useMemo(
    () =>
      recalcSnapshot({
        lineas,
        subtotal: 0, descuento_modo: descuentoModo, descuento_valor: descuentoValor,
        descuento_calculado: 0, total: 0,
        validez_dias: validezDias, forma_pago: formaPago.trim() || null,
        notas: notas.trim() || null, mensaje: mensaje.trim() || null, moneda: 'ARS',
      }),
    [lineas, descuentoModo, descuentoValor, validezDias, formaPago, notas, mensaje],
  );

  const docData: PresupuestoDocData = useMemo(
    () => ({
      numero: guardado?.numero ?? 'BORRADOR',
      fecha: guardado?.created_at ? new Date(guardado.created_at) : new Date(),
      dest_nombre: destNombre.trim() || 'Destinatario',
      dest_cuit: destCuit.trim() || null,
      dest_email: destEmail.trim() || null,
      dest_bloque: destBloque.trim() || null,
      snapshot,
    }),
    [guardado, destNombre, destCuit, destEmail, destBloque, snapshot],
  );

  const stepValid = useMemo(
    () => [destNombre.trim().length > 0, lineas.length > 0, true, true],
    [destNombre, lineas.length],
  );
  const puedeAvanzar = stepValid[step];

  const buildInput = useCallback(
    (estado: PresupuestoEstado): PresupuestoInput => ({
      estado,
      dest_nombre: destNombre.trim(),
      dest_cuit: destCuit.trim() || null,
      dest_email: destEmail.trim() || null,
      dest_bloque: destBloque.trim() || null,
      prospecto_id: prospectoId,
      administracion_id: administracionId,
      mensaje: mensaje.trim() || null,
      validez_dias: validezDias,
      forma_pago: formaPago.trim() || null,
      descuento_modo: descuentoModo,
      descuento_valor: descuentoValor,
      notas: notas.trim() || null,
      snapshot,
    }),
    [destNombre, destCuit, destEmail, destBloque, prospectoId, administracionId, mensaje, validezDias, formaPago, descuentoModo, descuentoValor, notas, snapshot],
  );

  // Guarda (crea o actualiza) y devuelve la fila. Fuente de verdad del número.
  const persistir = useCallback(
    async (estado: PresupuestoEstado): Promise<Presupuesto | null> => {
      const input = buildInput(estado);
      const res = guardado
        ? await actualizarPresupuesto(guardado.id, input)
        : await crearPresupuesto(input);
      if (!res.ok) {
        toast.error(res.error.message || 'No se pudo guardar el presupuesto');
        return null;
      }
      setGuardado(res.data);
      return res.data;
    },
    [buildInput, guardado],
  );

  // Guardar PRESERVANDO el estado: editar un emitido + Guardar NO lo degrada a
  // borrador (A#1/C#3 · coherencia estado↔envío). Sólo un alta nueva nace borrador.
  const onGuardar = async () => {
    setGuardando(true);
    try {
      const destino: PresupuestoEstado = guardado?.estado === 'emitido' ? 'emitido' : 'borrador';
      const p = await persistir(destino);
      if (p) toast.success(p.estado === 'emitido' ? `Cambios guardados · ${p.numero}` : `Borrador guardado · ${p.numero}`);
    } finally {
      setGuardando(false);
    }
  };
  const guardarLabel = guardado?.estado === 'emitido' ? 'Guardar cambios' : 'Guardar borrador';

  // Genera el PDF, lo sube a Storage (para email) y lo descarga.
  const onDescargarPdf = async () => {
    if (lineas.length === 0) { toast.error('Agregá al menos un servicio'); setStep(1); return; }
    setGenerando(true);
    try {
      const p = await persistir(guardado?.estado === 'emitido' ? 'emitido' : 'borrador');
      if (!p) return;
      const blob = await renderPresupuestoPdfBlob({
        numero: p.numero,
        fecha: p.created_at ? new Date(p.created_at) : new Date(),
        dest_nombre: p.dest_nombre,
        dest_cuit: p.dest_cuit,
        dest_email: p.dest_email,
        dest_bloque: p.dest_bloque,
        snapshot: p.snapshot,
      });
      const up = await subirPdfYMarcar(p.id, blob);
      if (up.ok) setGuardado((g) => (g ? { ...g, pdf_storage_path: up.data.storage_path } : g));
      descargarBlob(blob, `${p.numero}.pdf`);
      toast.success('PDF generado');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se pudo generar el PDF');
    } finally {
      setGenerando(false);
    }
  };

  const onEmitirYEnviar = async () => {
    if (lineas.length === 0) { toast.error('Agregá al menos un servicio'); setStep(1); return; }
    if (!destEmail.trim()) {
      toast.error('Cargá un email en el paso Destinatario para enviar');
      setStep(0);
      return;
    }
    const ok = await confirm({
      title: 'Emitir y enviar presupuesto',
      message: `Se emitirá el presupuesto y se enviará por email a ${destEmail.trim()}. ¿Confirmás?`,
      confirmLabel: 'Emitir y enviar',
    });
    if (!ok) return;
    setEnviando(true);
    try {
      const p = await persistir('emitido');
      if (!p) return;
      const blob = await renderPresupuestoPdfBlob({
        numero: p.numero, fecha: p.created_at ? new Date(p.created_at) : new Date(),
        dest_nombre: p.dest_nombre, dest_cuit: p.dest_cuit, dest_email: p.dest_email,
        dest_bloque: p.dest_bloque, snapshot: p.snapshot,
      });
      const up = await subirPdfYMarcar(p.id, blob);
      if (!up.ok) { toast.error('No se pudo subir el PDF'); return; }
      const sent = await enviarPdfPorEmail(p.id);
      if (!sent.ok) { toast.error(sent.error.message || 'No se pudo enviar'); return; }
      setGuardado((g) => (g ? { ...g, estado: 'emitido', pdf_storage_path: up.data.storage_path, last_emailed_to: p.dest_email } : g));
      toast.success(`Presupuesto ${p.numero} enviado a ${p.dest_email}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al emitir');
    } finally {
      setEnviando(false);
    }
  };

  if (cargando) {
    return (
      <div className="flex items-center justify-center py-24 text-brand-muted">
        <Loader2 className="animate-spin" size={20} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <div className="mb-5 flex items-center justify-between gap-3">
        <div>
          <button onClick={() => navigate('/gerencia/presupuestos')} className="mb-1 flex items-center gap-1.5 text-sm text-brand-muted hover:text-brand-ink">
            <ArrowLeft size={15} /> Presupuestos
          </button>
          <h1 className="font-display text-2xl font-bold uppercase tracking-wide text-brand-ink">
            {guardado ? guardado.numero : 'Nuevo presupuesto'}
          </h1>
        </div>
        {guardado && (
          <span className={`rounded-sm px-2.5 py-1 text-xs font-semibold uppercase tracking-wide ${guardado.estado === 'emitido' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
            {guardado.estado === 'emitido' ? 'Emitido' : 'Borrador'}
          </span>
        )}
      </div>

      <div className="mb-6">
        <Stepper steps={STEPS.map((s, i) => ({ ...s, invalid: i < step && !stepValid[i] }))} current={step} onJump={(i) => setStep(i)} />
      </div>

      {step === 0 && (
        <StepDestinatario
          nombre={destNombre} setNombre={setDestNombre}
          cuit={destCuit} setCuit={setDestCuit}
          email={destEmail} setEmail={setDestEmail}
          bloque={destBloque} setBloque={setDestBloque}
          administracionId={administracionId} setAdministracionId={setAdministracionId}
        />
      )}
      {step === 1 && (
        <StepServicios catalogo={catalogo} lineas={lineas} setLineas={setLineas} />
      )}
      {step === 2 && (
        <StepCondiciones
          mensaje={mensaje} setMensaje={setMensaje}
          validezDias={validezDias} setValidezDias={setValidezDias}
          formaPago={formaPago} setFormaPago={setFormaPago}
          descuentoModo={descuentoModo} setDescuentoModo={setDescuentoModo}
          descuentoValor={descuentoValor} setDescuentoValor={setDescuentoValor}
          notas={notas} setNotas={setNotas}
          snapshot={snapshot}
        />
      )}
      {step === 3 && (
        <div className="grid gap-6 lg:grid-cols-[1fr_minmax(0,560px)]">
          <div className="order-2 lg:order-1">
            <PresupuestoPreview doc={docData} />
          </div>
          <div className="order-1 lg:order-2">
            <div className="sticky top-4 space-y-4 rounded-sm border border-slate-200 bg-white p-5">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wide text-brand-muted">Total de la propuesta</div>
                <div className="mt-1 font-display text-3xl font-bold tabular-nums text-brand-ink">{fmtMoney(snapshot.total)}</div>
                <div className="mt-1 text-xs text-brand-muted">
                  {snapshot.lineas.length} {snapshot.lineas.length === 1 ? 'servicio' : 'servicios'}
                  {snapshot.descuento_calculado > 0 && ` · descuento ${fmtMoney(snapshot.descuento_calculado)}`}
                </div>
              </div>
              <div className="space-y-2 border-t border-slate-100 pt-4">
                <Button variant="secondary" onClick={onGuardar} loading={guardando} className="w-full justify-center">
                  <Save size={15} /> {guardarLabel}
                </Button>
                <Button variant="secondary" onClick={onDescargarPdf} loading={generando} className="w-full justify-center">
                  <Download size={15} /> Descargar PDF
                </Button>
                <Button variant="primary" onClick={onEmitirYEnviar} loading={enviando} className="w-full justify-center" disabled={!destEmail.trim()}>
                  <Send size={15} /> Emitir y enviar por email
                </Button>
                {!destEmail.trim() && (
                  <p className="text-center text-xs text-brand-muted">Cargá un email para habilitar el envío</p>
                )}
                {guardado?.last_emailed_to && (
                  <p className="flex items-center justify-center gap-1 text-center text-xs text-emerald-600">
                    <Mail size={12} /> Enviado a {guardado.last_emailed_to}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Navegación del stepper */}
      <div className="mt-8 flex items-center justify-between border-t border-slate-200 pt-5">
        <Button variant="ghost" onClick={() => (step === 0 ? navigate('/gerencia/presupuestos') : setStep(step - 1))}>
          <ArrowLeft size={15} /> {step === 0 ? 'Cancelar' : 'Atrás'}
        </Button>
        {step < 3 ? (
          <Button variant="primary" onClick={() => setStep(step + 1)} disabled={!puedeAvanzar}>
            Siguiente <ArrowRight size={15} />
          </Button>
        ) : (
          <Button variant="secondary" onClick={onGuardar} loading={guardando}>
            <Save size={15} /> {guardarLabel}
          </Button>
        )}
      </div>
    </div>
  );
}

// =========================================================================
// Paso 1 · Destinatario
// =========================================================================
function StepDestinatario(props: {
  nombre: string; setNombre: (v: string) => void;
  cuit: string; setCuit: (v: string) => void;
  email: string; setEmail: (v: string) => void;
  bloque: string; setBloque: (v: string) => void;
  administracionId: string | null; setAdministracionId: (v: string | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [resultados, setResultados] = useState<AdministracionQuickRow[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [vinculada, setVinculada] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (query.trim().length < 2) { setResultados([]); return; }
    timer.current = setTimeout(async () => {
      setBuscando(true);
      const res = await quickSearchAdministraciones(query, 8);
      if (res.ok) setResultados(res.data);
      setBuscando(false);
    }, 250);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [query]);

  const vincular = async (a: AdministracionQuickRow) => {
    props.setAdministracionId(a.id);
    props.setNombre(a.nombre);
    props.setCuit(a.cuit ?? '');
    setVinculada(a.nombre);
    setQuery('');
    setResultados([]);
    const c = await getAdministracionContacto(a.id);
    if (c.ok && c.data.email) props.setEmail(c.data.email);
  };
  const desvincular = () => { props.setAdministracionId(null); setVinculada(null); };

  return (
    <div className="max-w-2xl space-y-5">
      {/* Vínculo opcional a una administración existente */}
      <div className="rounded-sm border border-slate-200 bg-slate-50/60 p-4">
        <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-brand-muted">
          <Link2 size={14} /> Vincular administración (opcional)
        </div>
        {vinculada ? (
          <div className="flex items-center justify-between rounded-sm border border-brand-cyan/30 bg-brand-cyan/5 px-3 py-2">
            <span className="flex items-center gap-2 text-sm text-brand-ink"><Check size={15} className="text-brand-cyan" /> {vinculada}</span>
            <button onClick={desvincular} className="text-brand-muted hover:text-brand-ink"><X size={16} /></button>
          </div>
        ) : (
          <div className="relative">
            <div className="relative">
              <Search size={15} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-400" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar por nombre…" className="pl-8" />
            </div>
            {(resultados.length > 0 || buscando) && (
              <div className="absolute z-10 mt-1 w-full overflow-hidden rounded-sm border border-slate-200 bg-white shadow-lg">
                {buscando && <div className="px-3 py-2 text-sm text-brand-muted">Buscando…</div>}
                {resultados.map((a) => (
                  <button key={a.id} onClick={() => vincular(a)} className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-slate-50">
                    <span className="text-brand-ink">{a.nombre}</span>
                    {a.cuit && <span className="text-xs text-brand-muted">{a.cuit}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <p className="mt-2 text-xs text-brand-muted">Completa nombre, CUIT y email automáticamente. Podés editarlos igual.</p>
      </div>

      <Field label="Nombre o razón social" required>
        <Input value={props.nombre} onChange={(e) => props.setNombre(e.target.value)} placeholder="Ej. Administración San Martín" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="CUIT"><Input value={props.cuit} onChange={(e) => props.setCuit(e.target.value)} placeholder="30-12345678-9" /></Field>
        <Field label="Email" hint="Necesario para enviar por email"><Input type="email" value={props.email} onChange={(e) => props.setEmail(e.target.value)} placeholder="contacto@…" /></Field>
      </div>
      <Field label="Organización / cargo / referencia" hint="Opcional — aparece bajo el nombre en la portada">
        <Input value={props.bloque} onChange={(e) => props.setBloque(e.target.value)} placeholder="Ej. Administrador de consorcios · Mat. 1234" />
      </Field>
    </div>
  );
}

// =========================================================================
// Paso 2 · Servicios
// =========================================================================
function StepServicios(props: {
  catalogo: ServicioListItem[];
  lineas: PresupuestoLinea[];
  setLineas: (f: (prev: PresupuestoLinea[]) => PresupuestoLinea[]) => void;
}) {
  const { catalogo, lineas, setLineas } = props;
  const agregados = useMemo(() => new Set(lineas.map((l) => l.servicio_id)), [lineas]);

  const grupos = useMemo(() => {
    const map = new Map<string, ServicioListItem[]>();
    for (const s of catalogo) {
      const k = s.categoria_nombre ?? 'Otros';
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(s);
    }
    return Array.from(map.entries());
  }, [catalogo]);

  const agregar = (s: ServicioListItem) => setLineas((prev) => [...prev, lineaFromServicio(s)]);
  const quitar = (idx: number) => setLineas((prev) => prev.filter((_, i) => i !== idx));
  const patch = (idx: number, p: Partial<PresupuestoLinea>) =>
    setLineas((prev) =>
      prev.map((l, i) => {
        if (i !== idx) return l;
        const next = { ...l, ...p };
        next.subtotal = calcSubtotalLinea(next.precio_unitario, next.cantidad);
        return next;
      }),
    );

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,380px)_1fr]">
      {/* Catálogo */}
      <div>
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-brand-muted">Catálogo de servicios</h3>
        <div className="space-y-4">
          {grupos.map(([cat, items]) => (
            <div key={cat}>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-brand-cyan">{cat}</div>
              <div className="space-y-1.5">
                {items.map((s) => {
                  const added = agregados.has(s.id);
                  return (
                    <button
                      key={s.id}
                      onClick={() => !added && agregar(s)}
                      disabled={added}
                      className={`flex w-full items-center justify-between gap-2 rounded-sm border px-3 py-2 text-left transition ${added ? 'border-emerald-200 bg-emerald-50/60 cursor-default' : 'border-slate-200 bg-white hover:border-brand-cyan/50 hover:bg-brand-cyan/5'}`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-brand-ink">{s.nombre}</div>
                        <div className="text-xs tabular-nums text-brand-muted">{fmtMoney(Number(s.precio_publico ?? 0))}</div>
                      </div>
                      {added ? <Check size={16} className="shrink-0 text-emerald-600" /> : <Plus size={16} className="shrink-0 text-brand-cyan" />}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Líneas seleccionadas */}
      <div>
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-brand-muted">
          Servicios presupuestados {lineas.length > 0 && `(${lineas.length})`}
        </h3>
        {lineas.length === 0 ? (
          <div className="rounded-sm border border-dashed border-slate-300 py-16 text-center text-sm text-brand-muted">
            Agregá servicios desde el catálogo de la izquierda.
          </div>
        ) : (
          <div className="space-y-3">
            {lineas.map((l, idx) => (
              <LineaEditor key={`${l.servicio_id ?? 'x'}-${idx}`} linea={l} onPatch={(p) => patch(idx, p)} onRemove={() => quitar(idx)} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function LineaEditor(props: { linea: PresupuestoLinea; onPatch: (p: Partial<PresupuestoLinea>) => void; onRemove: () => void }) {
  const { linea: l, onPatch, onRemove } = props;
  return (
    <div className="rounded-sm border border-slate-200 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-brand-muted">{l.categoria}</div>
          <div className="font-medium text-brand-ink">{l.nombre}</div>
        </div>
        <button onClick={onRemove} className="shrink-0 text-slate-400 hover:text-red-500"><Trash2 size={16} /></button>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3">
        <Field label="Precio unitario">
          <Input type="number" min={0} value={l.precio_unitario} onChange={(e) => onPatch({ precio_unitario: Number(e.target.value) })} className="tabular-nums" />
        </Field>
        {l.unidad_label ? (
          <Field label={`Cantidad (${l.unidad_label})`}>
            <Input type="number" min={1} value={l.cantidad} onChange={(e) => onPatch({ cantidad: Math.max(1, Number(e.target.value) || 1) })} className="tabular-nums" />
          </Field>
        ) : (
          <div className="flex flex-col justify-end pb-1 text-right">
            <div className="text-[11px] uppercase tracking-wide text-brand-muted">Subtotal</div>
            <div className="font-display text-lg font-bold tabular-nums text-brand-ink">{fmtMoney(l.subtotal)}</div>
          </div>
        )}
      </div>
      {l.unidad_label && (
        <div className="mt-1 text-right text-sm text-brand-muted">
          Subtotal: <span className="font-semibold tabular-nums text-brand-ink">{fmtMoney(l.subtotal)}</span>
        </div>
      )}

      <Field label="Descripción comercial" className="mt-3" hint={`${l.resumen.length}/500`}>
        <Textarea value={l.resumen} maxLength={500} onChange={(e) => onPatch({ resumen: e.target.value })} rows={2} placeholder="Texto de venta de este servicio…" />
      </Field>

      {l.incluye.length > 0 && (
        <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-brand-ink">
          <input type="checkbox" checked={l.mostrar_incluye} onChange={(e) => onPatch({ mostrar_incluye: e.target.checked })} className="accent-brand-cyan" />
          Mostrar "Qué incluye" ({l.incluye.length} ítems)
        </label>
      )}
    </div>
  );
}

// =========================================================================
// Paso 3 · Condiciones
// =========================================================================
function StepCondiciones(props: {
  mensaje: string; setMensaje: (v: string) => void;
  validezDias: number | null; setValidezDias: (v: number | null) => void;
  formaPago: string; setFormaPago: (v: string) => void;
  descuentoModo: DescuentoModo; setDescuentoModo: (v: DescuentoModo) => void;
  descuentoValor: number; setDescuentoValor: (v: number) => void;
  notas: string; setNotas: (v: string) => void;
  snapshot: PresupuestoSnapshot;
}) {
  const p = props;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="space-y-5">
        <Field label="Mensaje de portada" hint="Breve presentación — aparece en la portada del PDF">
          <Textarea value={p.mensaje} maxLength={600} onChange={(e) => p.setMensaje(e.target.value)} rows={4} placeholder="Estimado/a: a continuación le acercamos nuestra propuesta de servicios…" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Validez (días)">
            <Input type="number" min={0} value={p.validezDias ?? ''} onChange={(e) => p.setValidezDias(e.target.value === '' ? null : Math.max(0, Number(e.target.value)))} placeholder="15" className="tabular-nums" />
          </Field>
          <Field label="Forma de pago">
            <Input value={p.formaPago} onChange={(e) => p.setFormaPago(e.target.value)} placeholder="Transferencia / efectivo" />
          </Field>
        </div>
        <Field label="Notas adicionales" hint="Opcional — aparece en el resumen">
          <Textarea value={p.notas} onChange={(e) => p.setNotas(e.target.value)} rows={3} />
        </Field>
      </div>

      <div className="space-y-5">
        <div className="rounded-sm border border-slate-200 bg-white p-4">
          <Field label="Descuento">
            <Select value={p.descuentoModo} onChange={(e) => p.setDescuentoModo(e.target.value as DescuentoModo)}>
              <option value="none">Sin descuento</option>
              <option value="porcentaje">Porcentaje (%)</option>
              <option value="monto">Monto fijo ($)</option>
            </Select>
          </Field>
          {p.descuentoModo !== 'none' && (
            <Field label={p.descuentoModo === 'porcentaje' ? 'Porcentaje' : 'Monto'} className="mt-3">
              <Input
                type="number"
                min={0}
                max={p.descuentoModo === 'porcentaje' ? 100 : undefined}
                value={p.descuentoValor}
                onChange={(e) => {
                  const n = Math.max(0, Number(e.target.value) || 0);
                  p.setDescuentoValor(p.descuentoModo === 'porcentaje' ? Math.min(100, n) : n);
                }}
                className="tabular-nums"
              />
            </Field>
          )}
        </div>

        <div className="rounded-sm border border-slate-200 bg-slate-50/60 p-4">
          <div className="space-y-1.5 text-sm">
            <div className="flex justify-between text-brand-ink"><span>Subtotal</span><span className="tabular-nums">{fmtMoney(p.snapshot.subtotal)}</span></div>
            {p.snapshot.descuento_calculado > 0 && (
              <div className="flex justify-between text-brand-teal"><span>Descuento</span><span className="tabular-nums">− {fmtMoney(p.snapshot.descuento_calculado)}</span></div>
            )}
            <div className="flex justify-between border-t border-slate-200 pt-2 font-display text-lg font-bold text-brand-ink">
              <span className="uppercase tracking-wide">Total</span><span className="tabular-nums">{fmtMoney(p.snapshot.total)}</span>
            </div>
          </div>
          <p className="mt-3 text-xs text-brand-muted">Valores netos. Comprobante simple (tipo X) · no discrimina IVA.</p>
        </div>
      </div>
    </div>
  );
}
