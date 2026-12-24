// PresupuestoWizardPage · Wizard de Presupuestos (Captación · DGG-282).
// Stepper: Destinatario → Servicios → Condiciones → Revisión (preview WYSIWYG).
// El preview usa el MISMO motor que el PDF (composePages) → nunca divergen.
// Persistencia por RPC (R4/R5); el total lo recalcula el server (R18).
//
// Retoques DGG-282 (8 ítems de Pablo):
//  1) alto fijo del wizard + body scrolleable + footer (Atrás/Siguiente) pinneado.
//  2) stepper con línea conectora que une los nodos (completado=cyan, futuro=gris).
//  3) Destinatario = switch mutuamente excluyente Administración existente ↔ Nuevo.
//  4) "Siguiente" bloqueado hasta tener destinatario (tooltip + aviso).
//  5) Secciones "Quiénes somos" / "Beneficios" editables, con ojito y posición
//     (inicio/final) independiente; se congelan en el snapshot.
//  6) "Qué incluye" editable (bullets) además del ojito.
//  7) ícono lucide por servicio del catálogo.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from '@/lib/toast';
import {
  ArrowLeft, ArrowRight, Plus, Trash2, Check, Download, Mail, Save, Send, X,
  Search, Loader2, Eye, EyeOff, Building2, UserPlus, Info, GripVertical,
  ImagePlus, RotateCcw, ImageOff,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button, Field, Input, Select, Textarea, Tooltip, useConfirm } from '@/components/common';
import { listServiciosActivos, type ServicioListItem } from '@/services/api/servicios';
import {
  quickSearchAdministraciones, getAdministracionContacto, type AdministracionQuickRow,
} from '@/services/api/administraciones';
import {
  crearPresupuesto, actualizarPresupuesto, getPresupuesto, subirPdfYMarcar, enviarPdfPorEmail,
  recalcSnapshot, unidadLabelPorModo, calcSubtotalLinea,
  type PresupuestoLinea, type PresupuestoSnapshot, type PresupuestoInput,
  type DescuentoModo, type PresupuestoEstado, type Presupuesto,
  type PresupuestoSeccion, type SeccionPosicion, type PresupuestoVisibilidad,
} from '@/services/api/presupuestos';
import {
  crearSeccionesDefault, normalizarSecciones, SECCION_MAXLEN,
  crearVisibilidadDefault, normalizarVisibilidad, IMAGEN_DEFAULT,
  type SeccionesCompletas,
} from '../lib/narrativas';
import { seccionTextLength } from '../lib/sanitizeRich';
import { iconForServicio } from '../lib/servicioIconos';
import {
  renderPresupuestoPdfBlob, descargarBlob, fmtMoney, type PresupuestoDocData,
} from '../lib/presupuestoRender';
import { SeccionRichEditor } from '../components/SeccionRichEditor';
import { PresupuestoPreview } from '../components/PresupuestoPreview';

const STEP_LABELS = ['Destinatario', 'Servicios', 'Condiciones', 'Secciones', 'Revisión'];
const REVISION_STEP = STEP_LABELS.length - 1; // 4
const HINT_OPCIONAL = 'Si no se completa, no aparece en el PDF.';

// Reduce una imagen a data URL (máx 1400px, JPEG) para guardarla inline en el
// snapshot (inmutable, sin bucket ni URLs firmadas). Devuelve null si falla.
async function fileToDataUrl(file: File, maxDim = 1400, quality = 0.82): Promise<string | null> {
  const src = await new Promise<string | null>((resolve) => {
    const fr = new FileReader();
    fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : null);
    fr.onerror = () => resolve(null);
    fr.readAsDataURL(file);
  });
  if (!src) return null;
  return new Promise<string | null>((resolve) => {
    const img = new Image();
    img.onload = () => {
      let w = img.naturalWidth;
      let h = img.naturalHeight;
      if (Math.max(w, h) > maxDim) {
        const r = maxDim / Math.max(w, h);
        w = Math.round(w * r);
        h = Math.round(h * r);
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return resolve(null);
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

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
  const [secciones, setSecciones] = useState<SeccionesCompletas>(() => crearSeccionesDefault());
  // Ojito por campo de condiciones (ronda 2): si un campo está oculto, no va al PDF.
  const [vis, setVis] = useState<PresupuestoVisibilidad>(() => crearVisibilidadDefault());

  // Acciones
  const [guardando, setGuardando] = useState(false);
  const [generando, setGenerando] = useState(false);
  const [enviando, setEnviando] = useState(false);

  // Item 1 · alto fijo robusto: medimos el tope real del wizard respecto al
  // viewport (captura topbar + banner de salud + safe-area iOS, todo lo que hay
  // ARRIBA) y reservamos el footer institucional del layout (abajo). Así el body
  // scrollea internamente y el footer (Atrás/Siguiente) queda a ras, sin doble
  // scroll — a prueba del <footer>/<HealthFlowsBanner> de GerenciaLayout (B#1b).
  const shellRef = useRef<HTMLDivElement>(null);
  const [shellH, setShellH] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (cargando) return;
    const recompute = () => {
      const el = shellRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top;
      const h = window.innerHeight - top - 56; // ~footer institucional + aire
      setShellH(Math.max(520, Math.round(h)));
    };
    recompute();
    window.addEventListener('resize', recompute);
    return () => window.removeEventListener('resize', recompute);
  }, [cargando]);

  // Carga del catálogo + (si edita) del presupuesto existente.
  useEffect(() => {
    let alive = true;
    (async () => {
      const res = await listServiciosActivos();
      // Sólo servicios ofrecidos (publicado). Despublicar (DGG-288 GAP b) saca
      // el servicio del catálogo de presupuestos sin tocar su precio.
      if (alive && res.ok)
        setCatalogo(res.data.filter((s) => s.activo && s.publicado));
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
          setSecciones(normalizarSecciones(p.snapshot.secciones));
          setVis(normalizarVisibilidad(p.snapshot.vis));
        } else if (alive && !r.ok) {
          toast.error('No se pudo cargar el presupuesto');
          navigate('/gerencia/presupuestos');
        }
      }
      if (alive) setCargando(false);
    })();
    return () => { alive = false; };
  }, [id, isEdit, navigate]);

  const patchSeccion = useCallback(
    (key: keyof SeccionesCompletas, p: Partial<PresupuestoSeccion>) =>
      setSecciones((s) => ({ ...s, [key]: { ...s[key], ...p } })),
    [],
  );
  const patchVis = useCallback(
    (p: Partial<PresupuestoVisibilidad>) => setVis((v) => ({ ...v, ...p })),
    [],
  );

  // Snapshot derivado (fuente de verdad del preview; el server lo revalida).
  // `secciones` viajan intactas: recalcSnapshot preserva y el server mergea (||).
  const snapshot: PresupuestoSnapshot = useMemo(
    () =>
      recalcSnapshot({
        lineas,
        subtotal: 0, descuento_modo: descuentoModo, descuento_valor: descuentoValor,
        descuento_calculado: 0, total: 0,
        validez_dias: validezDias, forma_pago: formaPago.trim() || null,
        notas: notas.trim() || null, mensaje: mensaje.trim() || null, moneda: 'ARS',
        secciones, vis,
      }),
    [lineas, descuentoModo, descuentoValor, validezDias, formaPago, notas, mensaje, secciones, vis],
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
    () => [destNombre.trim().length > 0, lineas.length > 0, true, true, true],
    [destNombre, lineas.length],
  );
  const puedeAvanzar = stepValid[step];
  // Motivo del bloqueo (item 4): tooltip + aviso inline en el footer.
  const bloqueoMsg = useMemo(() => {
    if (step === 0 && !stepValid[0]) return 'Cargá al menos el nombre del destinatario para continuar.';
    if (step === 1 && !stepValid[1]) return 'Agregá al menos un servicio para continuar.';
    return null;
  }, [step, stepValid]);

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
    // Item 1 · alto fijo: header + stepper arriba, body scrolleable en el medio,
    // footer (Atrás/Siguiente) SIEMPRE en la misma posición. min-h-0 habilita el
    // scroll interno del body dentro del flex-col.
    <div
      ref={shellRef}
      style={shellH ? { height: `${shellH}px` } : undefined}
      className="mx-auto flex h-[calc(100dvh-10rem)] min-h-[520px] max-w-6xl flex-col"
    >
      {/* Cabecera fija */}
      <div className="flex-none pb-4">
        <div className="mb-4 flex items-center justify-between gap-3">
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
        <WizardSteps current={step} stepValid={stepValid} onJump={(i) => setStep(i)} />
      </div>

      {/* Body scrolleable */}
      <div className="min-h-0 flex-1 overflow-y-auto px-0.5 pb-2">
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
            vis={vis} patchVis={patchVis}
            snapshot={snapshot}
          />
        )}
        {step === 3 && (
          <StepSecciones secciones={secciones} patchSeccion={patchSeccion} />
        )}
        {step === REVISION_STEP && (
          <div className="grid gap-6 lg:grid-cols-[1fr_minmax(0,560px)]">
            <div className="order-2 lg:order-1">
              <PresupuestoPreview doc={docData} />
            </div>
            <div className="order-1 lg:order-2">
              <div className="sticky top-0 space-y-4 rounded-sm border border-slate-200 bg-white p-5">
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
      </div>

      {/* Footer pinneado (Atrás/Siguiente siempre en la misma posición) */}
      <div className="flex-none border-t border-slate-200 bg-white pt-4">
        <div className="flex items-center justify-between gap-3">
          <Button variant="ghost" onClick={() => (step === 0 ? navigate('/gerencia/presupuestos') : setStep(step - 1))}>
            <ArrowLeft size={15} /> {step === 0 ? 'Cancelar' : 'Atrás'}
          </Button>
          {bloqueoMsg && (
            <span className="hidden items-center gap-1.5 text-xs text-amber-600 sm:flex">
              <Info size={14} /> {bloqueoMsg}
            </span>
          )}
          {step < REVISION_STEP ? (
            <Tooltip label={bloqueoMsg ?? ''} enabled={!!bloqueoMsg} side="top">
              <span className="inline-flex">
                <Button variant="primary" onClick={() => puedeAvanzar && setStep(step + 1)} disabled={!puedeAvanzar}>
                  Siguiente <ArrowRight size={15} />
                </Button>
              </span>
            </Tooltip>
          ) : (
            <Button variant="secondary" onClick={onGuardar} loading={guardando}>
              <Save size={15} /> {guardarLabel}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

// =========================================================================
// Stepper premium con línea conectora (item 2)
// =========================================================================
function WizardSteps(props: {
  current: number;
  stepValid: boolean[];
  onJump: (i: number) => void;
}) {
  const { current, stepValid, onJump } = props;
  const last = STEP_LABELS.length - 1;
  return (
    <ol className="flex">
      {STEP_LABELS.map((label, i) => {
        const done = i < current;
        const active = i === current;
        const invalid = i < current && !stepValid[i];
        const clickable = i < current;
        return (
          <li key={label} className="relative flex flex-1 flex-col items-center">
            {/* Línea conectora al siguiente nodo (detrás del círculo). */}
            {i < last && (
              <>
                <span aria-hidden className="absolute left-1/2 top-4 h-0.5 w-full -translate-y-1/2 bg-slate-200" />
                <span
                  aria-hidden
                  className="absolute left-1/2 top-4 h-0.5 -translate-y-1/2 bg-brand-cyan transition-all duration-300"
                  style={{ width: i < current ? '100%' : '0%' }}
                />
              </>
            )}
            <button
              type="button"
              disabled={!clickable}
              onClick={() => clickable && onJump(i)}
              title={label}
              aria-current={active ? 'step' : undefined}
              className={cn(
                'relative z-10 grid h-8 w-8 place-items-center rounded-full text-xs font-semibold ring-1 ring-inset transition',
                invalid
                  ? 'bg-red-50 text-red-600 ring-red-200'
                  : done
                    ? 'bg-emerald-500 text-white ring-emerald-500'
                    : active
                      ? 'bg-brand-cyan text-white ring-brand-cyan shadow-[0_0_0_4px_rgba(0,158,202,0.18)]'
                      : 'bg-white text-brand-muted ring-slate-200',
                clickable ? 'cursor-pointer hover:ring-slate-300' : 'cursor-default',
              )}
            >
              {done && !invalid ? <Check size={14} strokeWidth={3} /> : i + 1}
            </button>
            <span
              className={cn(
                'mt-2 max-w-[5.5rem] text-center text-[10px] font-semibold uppercase leading-tight tracking-wide transition sm:text-[11px]',
                invalid ? 'text-red-600' : active ? 'text-brand-ink' : done ? 'text-emerald-700' : 'text-brand-muted',
              )}
            >
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

// =========================================================================
// Paso 1 · Destinatario (item 3 · switch existente ↔ nuevo)
// =========================================================================
type DestinoModo = 'existente' | 'nuevo';

function StepDestinatario(props: {
  nombre: string; setNombre: (v: string) => void;
  cuit: string; setCuit: (v: string) => void;
  email: string; setEmail: (v: string) => void;
  bloque: string; setBloque: (v: string) => void;
  administracionId: string | null; setAdministracionId: (v: string | null) => void;
}) {
  const [modo, setModo] = useState<DestinoModo>(props.administracionId ? 'existente' : 'nuevo');
  const [query, setQuery] = useState('');
  const [resultados, setResultados] = useState<AdministracionQuickRow[]>([]);
  const [buscando, setBuscando] = useState(false);
  // Chip de la administración vinculada: si ya venía una (edición), usamos el nombre.
  const [vinculada, setVinculada] = useState<string | null>(props.administracionId ? props.nombre || 'Administración vinculada' : null);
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

  // Al cambiar de modo (switch mutuamente excluyente):
  //  · → nuevo: suelto la administración linkeada; los datos quedan como texto
  //    libre editable (útil para "despegar" una admin a destinatario libre).
  //  · → existente: arranca fresco (limpio nombre/cuit/email/bloque) para forzar
  //    buscar la administración — si no, quedarían campos OCULTOS con un nombre
  //    que igual deja avanzar (B#3c).
  const cambiarModo = (m: DestinoModo) => {
    if (m === modo) return;
    setModo(m);
    setQuery('');
    setResultados([]);
    if (m === 'nuevo') {
      props.setAdministracionId(null);
      setVinculada(null);
    } else {
      desvincular();
      props.setNombre('');
      props.setCuit('');
      props.setEmail('');
      props.setBloque('');
    }
  };

  return (
    <div className="max-w-2xl space-y-5">
      {/* Switch de tipo de destinatario (mutuamente excluyente) */}
      <div className="grid grid-cols-2 gap-2 rounded-sm border border-slate-200 bg-slate-50/60 p-1">
        <SwitchTab
          active={modo === 'existente'} onClick={() => cambiarModo('existente')}
          icon={<Building2 size={16} />} label="Administración existente" hint="Buscar un cliente ya cargado"
        />
        <SwitchTab
          active={modo === 'nuevo'} onClick={() => cambiarModo('nuevo')}
          icon={<UserPlus size={16} />} label="Nuevo destinatario" hint="Cargar los datos a mano"
        />
      </div>

      {modo === 'existente' ? (
        <>
          {vinculada ? (
            <div className="flex items-center justify-between rounded-sm border border-brand-cyan/30 bg-brand-cyan/5 px-3 py-2.5">
              <span className="flex items-center gap-2 text-sm font-medium text-brand-ink">
                <Check size={16} className="text-brand-cyan" /> {vinculada}
              </span>
              <button onClick={desvincular} className="text-brand-muted hover:text-brand-ink" title="Desvincular">
                <X size={16} />
              </button>
            </div>
          ) : (
            <div className="relative">
              <div className="relative">
                <Search size={15} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-400" />
                <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar administración por nombre…" className="pl-8" />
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
              <p className="mt-2 text-xs text-brand-muted">Autocompleta nombre, CUIT y email. Podés editarlos igual.</p>
            </div>
          )}

          {/* Datos del destinatario (editables aunque venga de una administración) */}
          {vinculada && (
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Nombre o razón social" required>
                  <Input value={props.nombre} onChange={(e) => props.setNombre(e.target.value)} />
                </Field>
                <Field label="CUIT"><Input value={props.cuit} onChange={(e) => props.setCuit(e.target.value)} placeholder="30-12345678-9" /></Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Email" hint="Necesario para enviar por email"><Input type="email" value={props.email} onChange={(e) => props.setEmail(e.target.value)} placeholder="contacto@…" /></Field>
                <Field label="Organización / cargo / referencia" hint="Opcional — aparece bajo el nombre"><Input value={props.bloque} onChange={(e) => props.setBloque(e.target.value)} placeholder="Administrador · Mat. 1234" /></Field>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="space-y-5">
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
      )}
    </div>
  );
}

function SwitchTab(props: { active: boolean; onClick: () => void; icon: ReactNode; label: string; hint: string }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-pressed={props.active}
      className={cn(
        'flex items-start gap-2.5 rounded-sm px-3 py-2.5 text-left transition',
        props.active ? 'bg-white text-brand-ink ring-1 ring-brand-cyan/40 shadow-sm' : 'text-brand-muted hover:bg-white/60',
      )}
    >
      <span className={cn('mt-0.5 shrink-0', props.active ? 'text-brand-cyan' : 'text-slate-400')}>{props.icon}</span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold">{props.label}</span>
        <span className="block text-xs text-brand-muted">{props.hint}</span>
      </span>
    </button>
  );
}

// =========================================================================
// Paso 2 · Servicios (item 7 · íconos lucide)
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
                  const Icon = iconForServicio(s);
                  return (
                    <button
                      key={s.id}
                      onClick={() => !added && agregar(s)}
                      disabled={added}
                      className={`flex w-full items-center gap-2.5 rounded-sm border px-3 py-2 text-left transition ${added ? 'border-emerald-200 bg-emerald-50/60 cursor-default' : 'border-slate-200 bg-white hover:border-brand-cyan/50 hover:bg-brand-cyan/5'}`}
                    >
                      <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-sm ${added ? 'bg-emerald-100 text-emerald-600' : 'bg-brand-cyan/10 text-brand-cyan'}`}>
                        <Icon size={16} />
                      </span>
                      <div className="min-w-0 flex-1">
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
  const Icon = iconForServicio(l);

  // Item 6 · bullets de "Qué incluye" editables (agregar / editar / quitar).
  const setBullet = (i: number, v: string) => onPatch({ incluye: l.incluye.map((b, j) => (j === i ? v : b)) });
  const addBullet = () => onPatch({ incluye: [...l.incluye, ''], mostrar_incluye: true });
  const delBullet = (i: number) => onPatch({ incluye: l.incluye.filter((_, j) => j !== i) });

  return (
    <div className="rounded-sm border border-slate-200 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-sm bg-brand-cyan/10 text-brand-cyan">
            <Icon size={16} />
          </span>
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-brand-muted">{l.categoria}</div>
            <div className="font-medium text-brand-ink">{l.nombre}</div>
          </div>
        </div>
        <button onClick={onRemove} className="shrink-0 text-slate-400 hover:text-red-500" title="Quitar servicio"><Trash2 size={16} /></button>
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

      {/* Item 6 · "Qué incluye": ojito (mostrar/ocultar) + bullets editables */}
      <div className="mt-3 rounded-sm border border-slate-100 bg-slate-50/50 p-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wide text-brand-muted">Qué incluye</span>
          <Tooltip label={l.mostrar_incluye ? 'Se muestra en el PDF' : 'Oculto en el PDF'} side="left">
            <button
              type="button"
              onClick={() => onPatch({ mostrar_incluye: !l.mostrar_incluye })}
              className={cn('flex items-center gap-1 rounded-sm px-2 py-1 text-xs font-medium transition', l.mostrar_incluye ? 'text-brand-cyan hover:bg-brand-cyan/10' : 'text-slate-400 hover:bg-slate-100')}
            >
              {l.mostrar_incluye ? <Eye size={14} /> : <EyeOff size={14} />}
              {l.mostrar_incluye ? 'Visible' : 'Oculto'}
            </button>
          </Tooltip>
        </div>
        <div className={cn('mt-2 space-y-1.5', !l.mostrar_incluye && 'opacity-50')}>
          {l.incluye.map((b, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="h-1.5 w-1.5 shrink-0 rotate-45 bg-brand-teal" />
              <Input value={b} maxLength={140} onChange={(e) => setBullet(i, e.target.value)} className="py-1.5 text-sm" placeholder="Ítem incluido…" />
              <button type="button" onClick={() => delBullet(i)} className="shrink-0 text-slate-400 hover:text-red-500" title="Quitar ítem"><X size={14} /></button>
            </div>
          ))}
          <button type="button" onClick={addBullet} className="mt-1 flex items-center gap-1 text-xs font-medium text-brand-cyan hover:underline">
            <Plus size={13} /> Agregar ítem
          </button>
        </div>
      </div>
    </div>
  );
}

// =========================================================================
// Paso 3 · Condiciones (+ item 5 · secciones de presentación)
// =========================================================================
function StepCondiciones(props: {
  mensaje: string; setMensaje: (v: string) => void;
  validezDias: number | null; setValidezDias: (v: number | null) => void;
  formaPago: string; setFormaPago: (v: string) => void;
  descuentoModo: DescuentoModo; setDescuentoModo: (v: DescuentoModo) => void;
  descuentoValor: number; setDescuentoValor: (v: number) => void;
  notas: string; setNotas: (v: string) => void;
  vis: PresupuestoVisibilidad;
  patchVis: (p: Partial<PresupuestoVisibilidad>) => void;
  snapshot: PresupuestoSnapshot;
}) {
  const p = props;
  return (
    <div className="space-y-5">
      <p className="flex items-start gap-1.5 text-xs text-brand-muted">
        <Info size={14} className="mt-px shrink-0 text-brand-cyan" />
        El <span className="font-semibold text-brand-ink">ojito</span> de cada campo define si aparece en el PDF. Un campo que dejes vacío tampoco aparece: el documento se reacomoda solo.
      </p>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-5">
          <Field
            label={<LabelConOjito text="Mensaje de portada" visible={p.vis.mensaje} onToggle={() => p.patchVis({ mensaje: !p.vis.mensaje })} />}
            hint={p.vis.mensaje ? HINT_OPCIONAL : 'Oculto: no aparece en el PDF aunque lo completes.'}
          >
            <Textarea value={p.mensaje} maxLength={600} onChange={(e) => p.setMensaje(e.target.value)} rows={4} className={cn(!p.vis.mensaje && 'opacity-60')} placeholder="Estimado/a: a continuación le acercamos nuestra propuesta de servicios…" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={<LabelConOjito text="Validez (días)" visible={p.vis.validez} onToggle={() => p.patchVis({ validez: !p.vis.validez })} />}
              hint={p.vis.validez ? HINT_OPCIONAL : 'Oculto en el PDF.'}
            >
              <Input type="number" min={0} value={p.validezDias ?? ''} onChange={(e) => p.setValidezDias(e.target.value === '' ? null : Math.max(0, Number(e.target.value)))} placeholder="15" className={cn('tabular-nums', !p.vis.validez && 'opacity-60')} />
            </Field>
            <Field
              label={<LabelConOjito text="Forma de pago" visible={p.vis.forma_pago} onToggle={() => p.patchVis({ forma_pago: !p.vis.forma_pago })} />}
              hint={p.vis.forma_pago ? HINT_OPCIONAL : 'Oculto en el PDF.'}
            >
              <Input value={p.formaPago} maxLength={120} onChange={(e) => p.setFormaPago(e.target.value)} placeholder="Transferencia / efectivo" className={cn(!p.vis.forma_pago && 'opacity-60')} />
            </Field>
          </div>
          <Field
            label={<LabelConOjito text="Notas adicionales" visible={p.vis.notas} onToggle={() => p.patchVis({ notas: !p.vis.notas })} />}
            hint={p.vis.notas ? HINT_OPCIONAL : 'Oculto: no aparece en el PDF aunque las completes.'}
          >
            {/* maxLength acota el bloque de totales del PDF (C-H2) para que notas
                largas no derramen la página. */}
            <Textarea value={p.notas} maxLength={800} onChange={(e) => p.setNotas(e.target.value)} rows={3} className={cn(!p.vis.notas && 'opacity-60')} />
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
    </div>
  );
}

// =========================================================================
// Paso 4 · Secciones de presentación (item 8 · paso propio · ronda 2)
// =========================================================================
function StepSecciones(props: {
  secciones: SeccionesCompletas;
  patchSeccion: (key: keyof SeccionesCompletas, p: Partial<PresupuestoSeccion>) => void;
}) {
  const { secciones: s, patchSeccion } = props;
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <h3 className="text-sm font-semibold text-brand-ink">Secciones de presentación</h3>
        <p className="mt-1 text-xs text-brand-muted">
          Texto institucional con formato (negrita, itálica, subrayado, color) y un banner de imagen. El ojito define si
          cada sección va en el PDF; podés ubicarla al principio o al final del documento.
        </p>
      </div>
      <SeccionCard chip="Quiénes somos" seccion={s.quienes_somos} defImagen={IMAGEN_DEFAULT.quienes_somos} onChange={(c) => patchSeccion('quienes_somos', c)} />
      <SeccionCard chip="Beneficios de la plataforma" seccion={s.beneficios} defImagen={IMAGEN_DEFAULT.beneficios} onChange={(c) => patchSeccion('beneficios', c)} />
      <SeccionCard chip="Sección libre" seccion={s.libre} esLibre onChange={(c) => patchSeccion('libre', c)} />
    </div>
  );
}

// Label con ojito inline (para los campos de condiciones).
function LabelConOjito(props: { text: string; visible: boolean; onToggle: () => void }) {
  return (
    <span className="flex items-center justify-between gap-2">
      <span>{props.text}</span>
      <Tooltip label={props.visible ? 'Aparece en el PDF' : 'Oculto en el PDF'} side="left">
        <button
          type="button"
          onClick={props.onToggle}
          aria-pressed={props.visible}
          className={cn(
            'inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[10px] font-semibold normal-case transition',
            props.visible ? 'text-brand-cyan hover:bg-brand-cyan/10' : 'text-slate-400 hover:bg-slate-100',
          )}
        >
          {props.visible ? <Eye size={13} /> : <EyeOff size={13} />}
          {props.visible ? 'Visible' : 'Oculto'}
        </button>
      </Tooltip>
    </span>
  );
}

function SeccionCard(props: {
  chip: string;
  seccion: PresupuestoSeccion;
  onChange: (p: Partial<PresupuestoSeccion>) => void;
  defImagen?: string;
  esLibre?: boolean;
}) {
  const { chip, seccion: s, onChange, defImagen, esLibre } = props;
  const fileRef = useRef<HTMLInputElement>(null);
  const [subiendo, setSubiendo] = useState(false);
  const largo = seccionTextLength(s.texto);
  const sinContenido = largo === 0 && !s.imagen;

  const onPickImage = async (file: File | null) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast.error('El archivo debe ser una imagen'); return; }
    if (file.size > 12 * 1024 * 1024) { toast.error('La imagen es muy pesada (máx 12 MB)'); return; }
    setSubiendo(true);
    try {
      const data = await fileToDataUrl(file);
      if (!data) { toast.error('No se pudo procesar la imagen'); return; }
      onChange({ imagen: data });
    } finally {
      setSubiendo(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const miniBtn = 'inline-flex items-center gap-1 rounded-sm border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-brand-ink transition hover:bg-slate-50 disabled:opacity-50';
  const ghostBtn = 'inline-flex items-center gap-1 rounded-sm px-2 py-1 text-xs font-medium text-brand-muted transition hover:bg-slate-100';

  return (
    <div className={cn('rounded-sm border p-4 transition', s.visible ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50/70')}>
      {/* Chip de la sección + ojito */}
      <div className="flex items-center justify-between gap-2">
        <span className="rounded-sm bg-brand-cyan/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand-cyan">{chip}</span>
        <Tooltip label={s.visible ? 'Se incluye en el PDF' : 'No se incluye en el PDF'} side="left">
          <button
            type="button"
            onClick={() => onChange({ visible: !s.visible })}
            aria-pressed={s.visible}
            className={cn('inline-flex items-center gap-1 rounded-sm px-1.5 py-1 text-xs font-medium transition', s.visible ? 'text-brand-cyan hover:bg-brand-cyan/10' : 'text-slate-400 hover:bg-slate-100')}
          >
            {s.visible ? <Eye size={15} /> : <EyeOff size={15} />}
            {s.visible ? 'Visible' : 'Oculta'}
          </button>
        </Tooltip>
      </div>

      <Field label="Título" className="mt-3" hint={esLibre ? HINT_OPCIONAL : undefined}>
        <Input
          value={s.titulo}
          maxLength={60}
          onChange={(e) => onChange({ titulo: e.target.value })}
          className="font-semibold text-brand-ink"
          placeholder={esLibre ? 'Título de la sección libre' : 'Título de la sección'}
        />
      </Field>

      {/* Banner de imagen (default precargado · reemplazable · quitable) */}
      <div className="mt-3">
        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-brand-muted">Imagen de banner</div>
        <div className="flex items-center gap-3">
          <div className="relative h-16 w-28 shrink-0 overflow-hidden rounded-sm border border-slate-200 bg-slate-50">
            {s.imagen ? (
              <img src={s.imagen} alt="" className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-slate-300"><ImageOff size={18} /></div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => void onPickImage(e.target.files?.[0] ?? null)} />
            <button type="button" className={miniBtn} onClick={() => fileRef.current?.click()} disabled={subiendo}>
              {subiendo ? <Loader2 size={14} className="animate-spin" /> : <ImagePlus size={14} />} {s.imagen ? 'Reemplazar' : 'Agregar imagen'}
            </button>
            {defImagen && s.imagen !== defImagen && (
              <button type="button" className={ghostBtn} onClick={() => onChange({ imagen: defImagen })}>
                <RotateCcw size={14} /> Imagen por defecto
              </button>
            )}
            {s.imagen && (
              <button type="button" className={ghostBtn} onClick={() => onChange({ imagen: null })}>
                <X size={14} /> Quitar
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Posición en el documento */}
      <div className="mt-3 flex items-center gap-1.5">
        <GripVertical size={13} className="text-slate-400" />
        <span className="text-[11px] font-semibold uppercase tracking-wide text-brand-muted">Ubicación</span>
        <div className="ml-auto grid grid-cols-2 gap-1 rounded-sm border border-slate-200 p-0.5">
          {(['inicio', 'final'] as SeccionPosicion[]).map((pos) => (
            <button
              key={pos}
              type="button"
              onClick={() => onChange({ posicion: pos })}
              className={cn('rounded-sm px-2.5 py-1 text-xs font-medium transition', s.posicion === pos ? 'bg-brand-cyan text-white' : 'text-brand-muted hover:bg-slate-100')}
            >
              {pos === 'inicio' ? 'Al principio' : 'Al final'}
            </button>
          ))}
        </div>
      </div>

      {/* Cuerpo enriquecido */}
      <div className={cn('mt-3', !s.visible && 'opacity-60')}>
        <SeccionRichEditor value={s.texto} onChange={(html) => onChange({ texto: html })} placeholder="Texto de la sección…" />
      </div>
      <p className="mt-1.5 text-[11px] text-brand-muted">
        Negrita, itálica, subrayado, viñetas y colores de marca para resaltar palabras clave. {largo}/{SECCION_MAXLEN}
      </p>
      {largo > SECCION_MAXLEN && (
        <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-600"><Info size={12} /> El texto es largo y podría desbordar la página. Recortá un poco.</p>
      )}
      {s.visible && sinContenido && (
        <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-600"><Info size={12} /> Vacía: sin texto ni imagen no aparece en el PDF, aunque esté activada.</p>
      )}
    </div>
  );
}
