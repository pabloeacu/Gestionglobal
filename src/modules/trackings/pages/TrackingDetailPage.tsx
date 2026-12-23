// ============================================================================
// TrackingDetailPage · Subsistema de Tracking (puntos 9-17 Flujo Maestro)
//
// Vive sobre la ruta `/gerencia/trackings/:id`. La ruta legacy
// `/gerencia/tramites/:id` redirige acá (ver App.tsx · TramiteLegacyRedirect,
// fix 7.A / E-GG-01). El detalle viejo `TramiteDetailPage` quedó archivado
// en src/modules/tramites/ pero ya no se renderiza desde el router.
//
// Premium UX: TrianglesAccent header + AnimatedNumber KPIs + tabs sticky +
// timeline categorizada + drawer "agregar línea" + cierre con doc final +
// recurrencia (trackings hermanos) + configuración custom de estados/categorías.
// Regla 13: useConfirm en lugar de window.confirm.
// ============================================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useParams } from 'react-router-dom';
import { useDropZone } from '@/lib/useDropZone';
import {
  ArrowLeft,
  Briefcase,
  CalendarClock,
  CalendarRange,
  Ban,
  Award,
  KeyRound,
  CheckCircle2,
  GraduationCap,
  X,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  FileText,
  GitBranch,
  History,
  Landmark,
  Layers,
  Link2,
  List,
  ListChecks,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  Receipt,
  RotateCcw,
  Send,
  Settings,
  Share2,
  Sparkles,
  ShieldCheck,
  Timer,
} from 'lucide-react';
import { toast } from '@/lib/toast';
import {
  AnimatedNumber,
  Button,
  Field,
  Input,
  Modal,
  Select,
  Tabs,
  Tooltip,
  useConfirm,
  type TabItem,
} from '@/components/common';
import {
  DIAS_VALIDEZ_ENLACE_EXTERNO,
  compartirAccesoTramite,
  listAccesosDeRecurso,
  type AccesoConAperturas,
} from '@/services/api/accesos';
import { TrianglesAccent } from '@/components/brand/TrianglesAccent';
import { BrandLoader } from '@/components/brand/BrandLoader';
import { useAuth } from '@/contexts/AuthContext';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
// DGG-142 E6 · consulta TRAMIX desde el trámite (mismo modal del portal; la
// edge ya tiene rama staff — el gerente no cae en SIN_ADMIN).
import { TramixConsultaModal } from '@/modules/portal/components/TramixConsultaModal';
import { PremiumBanner, premiumCtaClass } from '@/modules/portal/components/premiumBanner';
import { formatDateShort, formatDateTime, hoyISO } from '@/lib/dates';
import { cn } from '@/lib/cn';
import { formatCuit } from '@/lib/cuit';
import {
  getTracking,
  colorBadge,
  agregarLinea,
  subirAdjuntoTracking,
  listDocsClienteDeTramite,
  type DocClienteTramite,
  getDerivacionGestoria,
  type TrackingDetail,
  type TrackingLineaRow,
  type TrackingVencimientoLigado,
  type ModeracionPendiente,
  type DerivacionGestoria,
  type OtorgamientoFicha,
} from '@/services/api/trackings';
import { ModeracionCard } from './ModeracionPage';
import { LineaTrackingCard } from '../components/LineaTrackingCard';
import { LineasTimeline } from '../components/LineasTimeline';
import { AgregarLineaDrawer } from '../components/AgregarLineaDrawer';
import { InsistirClienteModal } from '../components/InsistirClienteModal';
import { AvisarGestoriaModal } from '../components/AvisarGestoriaModal';
import { EmailPreviewModal } from '@/components/common/EmailPreviewModal';
import { getUltimoEnvioClienteId } from '@/services/api/trackings';
import { esServicioRpacMatricula } from '@/services/api/tramites';
import { TrackingMetadataDrawer } from '../components/TrackingMetadataDrawer';
import { generateReportPdf } from '@/lib/reportPdf';
import { RecurrenciaList } from '../components/RecurrenciaList';
import { EstadosConfigManager } from '../components/EstadosConfigManager';
import { CategoriasConfigManager } from '../components/CategoriasConfigManager';
import { ProgramarVencimientoModal } from '../components/ProgramarVencimientoModal';
import { ProgramarVencimientosRpacModal } from '../components/ProgramarVencimientosRpacModal';
import { CargarOtorgamientoModal } from '../components/CargarOtorgamientoModal';
import { CargarCredencialDdjjModal } from '../components/CargarCredencialDdjjModal';
import { CerrarTramiteDialog } from '../components/CerrarTramiteDialog';
import { useCancelarTramite } from '@/modules/tramites/lib/useAvanzarTramite';
import { ReabrirTramiteDialog } from '../components/ReabrirTramiteDialog';
import { GenerarComprobanteTramiteModal } from '../components/GenerarComprobanteTramiteModal';
import { WizardCierreDdjj } from '../components/WizardCierreDdjj';
import { comunicarPresentacionDdjj, fetchDdjjEstado, type DdjjEstado } from '@/services/api/ddjjExterna';
import { getConfigGlobal } from '@/services/api/configGlobal';
import { ClientePanoramaCard } from '../components/ClientePanoramaCard';
import { abrirArchivoProtegido } from '@/lib/storageUrls';
import {
  getSolicitudVinculadaTramite,
  type SolicitudVinculadaTramite,
} from '@/services/api/solicitudes';
// DGG-142 · chip "Matrícula vinculada" (paridad R14 del vínculo matrícula↔trámite)
// + E2: asistente de cierre cuando el alumno completó + desvincular.
import {
  desvincularMatriculaDeTramite,
  fetchMatriculaDeTramite,
  MATRICULA_ESTADO_LABEL,
  tramiteCertExternoPendiente,
  type CertExternoPendiente,
  type MatriculaDeTramite,
} from '@/services/api/campus';
import { CertificadoExternoButton } from '@/modules/campus/components/CertificadoExternoButton';
import { PedidosDocPanel } from '@/components/common/PedidosDocPanel';
// DGG-41 (2026-06-02 · José Luis): la tab Documentación debe mostrar
// también los archivos del flujo PedidoDoc (cliente sube docs por bucket
// privado pedidos-doc-cliente). Antes solo leía archivos_urls de líneas.
import {
  listAdjuntosPedidosDocDeTramite,
  type PedidoDocAdjunto,
} from '@/services/api/tramitePedidosDoc';
import {
  OnboardingTour,
  STEPS_TRAMITES,
  shouldShowTramitesTour,
  shouldShowGerenciaTour,
  markTramitesTourSeen,
} from '@/components/onboarding/OnboardingTour';
import { humanizeError } from '@/lib/errors';

type TabKey = 'resumen' | 'lineas' | 'documentacion' | 'recurrencia' | 'config';

export function TrackingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const confirm = useConfirm();
  // DGG-95 · Cancelar el trámite desde el detalle vivo usa el MISMO diálogo/cascada
  // que el kanban (anula el comprobante no-fiscal → saldo a favor). Antes sólo se
  // podía "cancelar" seteando el estado desde una línea (bypass silencioso de la cascada).
  const cancelarTramite = useCancelarTramite();

  const isStaff = user?.role === 'gerente' || user?.role === 'operador';

  const [data, setData] = useState<TrackingDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<TabKey>('resumen');
  const [filtroCategoria, setFiltroCategoria] = useState<string>('');
  // 2.A · vista del tab Líneas: lista clásica o timeline visual. Persistimos
  // la preferencia para que el gerente no la elija cada vez.
  const [vistaLineas, setVistaLineas] = useState<'lista' | 'timeline'>(() => {
    try {
      const v = localStorage.getItem('gg.tracking.vistaLineas');
      return v === 'timeline' ? 'timeline' : 'lista';
    } catch { return 'lista'; }
  });
  // 2.C · estado de generación del PDF (para deshabilitar el botón mientras corre)
  const [pdfBusy, setPdfBusy] = useState(false);
  // DGG-142 · matrícula de campus vinculada a este trámite (chip en el header).
  const [matVinculada, setMatVinculada] = useState<MatriculaDeTramite | null>(null);
  // DGG-279 · ¿este trámite de curso admite registrar un certificado externo (GESTAR)?
  const [certExtPend, setCertExtPend] = useState<CertExternoPendiente | null>(null);
  useEffect(() => {
    if (!id || !isStaff) { setMatVinculada(null); setCertExtPend(null); return; }
    let cancel = false;
    void fetchMatriculaDeTramite(id).then((r) => {
      if (!cancel) setMatVinculada(r.ok ? r.data : null);
    });
    void tramiteCertExternoPendiente(id).then((r) => {
      if (!cancel) setCertExtPend(r.ok ? r.data : null);
    });
    return () => { cancel = true; };
  }, [id, isStaff]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // JL 2 · obs 1 · atajo "Generar comprobante" del trámite (cuando comprobante_pendiente).
  const [genCompOpen, setGenCompOpen] = useState(false);
  const [ddjjWizardOpen, setDdjjWizardOpen] = useState(false);
  const [programarOpen, setProgramarOpen] = useState(false);
  // DGG-159 · asistente de vencimientos RPAC (renovación + DDJJ + curso) para
  // inscripción/renovación; el genérico (programarOpen) queda para el resto.
  const [programarRpacOpen, setProgramarRpacOpen] = useState(false);
  // DGG-161 · carga manual del otorgamiento + pre-fill del asistente de vencimientos.
  const [cargarOtorgOpen, setCargarOtorgOpen] = useState(false);
  const [cargarCredDdjjOpen, setCargarCredDdjjOpen] = useState(false);
  // F5 · flag maestro de avisos DDJJ al cliente (gatea el botón "Comunicar al cliente").
  const [avisosDdjjOn, setAvisosDdjjOn] = useState(false);
  const [comunicandoDdjj, setComunicandoDdjj] = useState(false);
  const comunicandoRef = useRef(false); // guard anti doble envío (cubre la ventana del confirm)
  // DGG-290 · estado de la secuencia DDJJ (acuse → facturado → comunicado) para el
  // banner-guía que orienta a gerencia en el orden del procedimiento + refresh manual.
  const [ddjjEstado, setDdjjEstado] = useState<DdjjEstado | null>(null);
  const [ddjjRefresh, setDdjjRefresh] = useState(0);
  const [otorgPrefill, setOtorgPrefill] = useState<{ matriculacion: string; vencimiento: string } | null>(null);
  // DGG-163 · C: el aviso abre el editor pre-cargado (JL edita). El "cerrar +
  // programar" se encadena tras cerrar el editor (flag), no antes.
  const [avisoSugerido, setAvisoSugerido] = useState<string | null>(null);
  const [pendingCerrarProgram, setPendingCerrarProgram] = useState(false);
  // DGG-38 · Modal de cierre con tabs "Subir archivo" / "Pegar URL".
  // Reemplaza el `usePrompt()` simple que sólo aceptaba URL.
  const [cerrarOpen, setCerrarOpen] = useState(false);
  // DGG-42 · Modal de reapertura cuando el trámite está cerrado y se quiere
  // revertir el cierre (error de gerencia, documentación tardía del cliente,
  // etc.). Pide motivo + opt-in para notificar al cliente.
  const [reabrirOpen, setReabrirOpen] = useState(false);
  // DEEP-1 · drawer para editar metadata del trámite post-alta. Antes los
  // campos titulo/categoria/prioridad/vence_at/admin/consorcio/solicitante
  // sólo se podían setear durante el alta.
  const [editMetaOpen, setEditMetaOpen] = useState(false);
  // 2.G · cuando true, el modal de programar abre en modo edición del
  // vencimiento ligado (precarga fecha + offsets + notificar).
  const [editandoCronograma, setEditandoCronograma] = useState(false);
  // 2.B · estado del modal "Compartir externo"
  const [compartirOpen, setCompartirOpen] = useState(false);
  // DGG-142 E6 · modal TRAMIX (Mesa de Entradas PBA) con legajo de la ficha.
  const [tramixOpen, setTramixOpen] = useState(false);
  // 5.C · accesos externos del tracking + sus aperturas.
  const [accesos, setAccesos] = useState<AccesoConAperturas[]>([]);
  // DGG-90 (JL #2) · derivación a gestoría del trámite (para el botón "Avisar a la gestoría")
  const [derivacion, setDerivacion] = useState<DerivacionGestoria | null>(null);
  // JL-W8-1 · solicitud que generó este trámite (para advertir si el atajo
  // "Generar comprobante" se usa sin que el wizard haya corrido, y para espejar
  // el vínculo del comprobante en la solicitud al emitir).
  const [solicitudVinculada, setSolicitudVinculada] =
    useState<SolicitudVinculadaTramite | null>(null);
  // Error in-place (no redirigir al listado: enmascara fallos — E-GG-04 bonus).
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // J1 · Tour secundario Trámites — primer visit a un tracking, sólo si el
  // tour principal de gerencia ya fue completado y el user es staff.
  const [tramitesTourOpen, setTramitesTourOpen] = useState(false);
  useEffect(() => {
    if (shouldShowGerenciaTour()) return;
    if (!isStaff) return;
    if (shouldShowTramitesTour()) {
      const t = setTimeout(() => setTramitesTourOpen(true), 1100);
      return () => clearTimeout(t);
    }
  }, [isStaff]);

  // 2.F · Drag&drop sobre el detalle. Cuando soltás archivos, los sube al
  // bucket `gestor-uploads` y crea una línea "Documentación adjunta"
  // automáticamente. IMPORTANTE: este hook tiene que ir ANTES del early
  // return de loading/!data para no violar Rules of Hooks (React #310).
  const handleFilesDrop = useCallback(async (files: File[]) => {
    const tid = data?.id;
    if (!tid || files.length === 0) return;
    toast.info(`Subiendo ${files.length} archivo${files.length === 1 ? '' : 's'}…`);
    const urls: string[] = [];
    for (const f of files) {
      const r = await subirAdjuntoTracking(tid, f);
      if (!r.ok) {
        toast.error(`No se pudo subir ${f.name}`, { description: humanizeError(r.error) });
        continue;
      }
      urls.push(r.data);
    }
    if (urls.length === 0) return;
    const res = await agregarLinea(tid, {
      categoria: 'documentacion',
      descripcion: `Documentación adjunta (${urls.length} archivo${urls.length === 1 ? '' : 's'} via drag&drop)`,
      archivos_urls: urls,
      visible_cliente: false,
    });
    if (!res.ok) {
      toast.error('Archivos subidos pero no pudimos crear la línea', {
        description: humanizeError(res.error),
      });
      return;
    }
    toast.success(`${urls.length} archivo${urls.length === 1 ? '' : 's'} agregado${urls.length === 1 ? '' : 's'} al tracking`);
    void load();
  }, [data?.id]);
  const { isDragOver, dropProps } = useDropZone({
    onDrop: handleFilesDrop,
    disabled: !isStaff || !data,
  });

  async function load() {
    if (!id) return;
    setLoading(true);
    setErrorMsg(null);
    const res = await getTracking(id);
    setLoading(false);
    if (!res.ok) {
      setErrorMsg(humanizeError(res.error));
      return;
    }
    setData(res.data);
    // 5.C · accesos externos generados para este tracking + aperturas.
    const acc = await listAccesosDeRecurso('tramite', id);
    if (acc.ok) setAccesos(acc.data);
    // DGG-90 · ¿el trámite fue derivado a una gestoría? (para el botón de aviso)
    const der = await getDerivacionGestoria(id);
    if (der.ok) setDerivacion(der.data);
    // JL-W8-1 · solicitud de origen (best-effort: si falla, sin advertencia).
    const sol = await getSolicitudVinculadaTramite(id);
    if (sol.ok) setSolicitudVinculada(sol.data);
  }

  // JL-W8-1 · advertencia (sin bloquear) al usar el atajo "Generar comprobante"
  // cuando el circuito normal (wizard de activación) no corrió para este trámite.
  async function handleGenerarComprobanteClick() {
    // DGG-275 F3 · DDJJ factura por el wizard de cierre (único a la admin o uno por
    // consorcio con grilla editable), no por el atajo lump-sum. Predicado canónico
    // (espeja el gate server/portal): servicio rpac_ddjj O categoría 'dj'.
    if (data?.servicio?.codigo === 'rpac_ddjj' || data?.categoria === 'dj') {
      setDdjjWizardOpen(true);
      return;
    }
    const solSinActivar =
      solicitudVinculada &&
      !['activada', 'derivada'].includes(solicitudVinculada.estado);
    const tramiteManual = !solicitudVinculada && !data?.formulario_submission_id;
    if (solSinActivar || tramiteManual) {
      const okConfirm = await confirm({
        title: 'Este trámite no pasó por el wizard de activación',
        message: (
          <div className="space-y-2 text-sm">
            <p>
              {solSinActivar
                ? 'La solicitud vinculada está sin activar: el wizard da de alta el cliente y registra la cobranza con el precio y las bonificaciones del catálogo.'
                : 'El trámite fue creado a mano (sin solicitud de origen), así que no hay precio ni bonificación del catálogo precargados.'}
            </p>
            <p>Verificá el importe y el receptor antes de emitir.</p>
          </div>
        ),
        confirmLabel: 'Emitir igual',
        cancelLabel: 'Volver',
      });
      if (!okConfirm) return;
    }
    setGenCompOpen(true);
  }

  // F5 · botón "Comunicar al cliente" (mail presentación realizada). Leemos el
  // flag maestro sólo cuando el trámite es DDJJ, para gatear el botón.
  const esDdjjTramite = data?.servicio?.codigo === 'rpac_ddjj' || data?.categoria === 'dj';
  // DGG-290 (F2) · no se puede comunicar sin un acuse visible al cliente (el mail
  // promete que el acuse está en su portal). Deshabilita el botón + guía al gerente,
  // evitando el error del backend. Sólo cuando ya se cargó el estado (evita falso bloqueo).
  // DGG-291 (E-GG-361): el gate usa `tiene_acuse` (acuse REAL, categoría
  // 'ddjj_presentacion') — misma definición que el guard del backend — y NO
  // `docs_visibles` (que también cuenta 'documentacion_recibida'), para no habilitar
  // el botón cuando el backend lo va a rechazar.
  const ddjjFaltaAcuse = ddjjEstado != null && !ddjjEstado.tiene_acuse;
  useEffect(() => {
    if (!isStaff || !esDdjjTramite) return;
    let cancel = false;
    void getConfigGlobal().then((r) => {
      if (!cancel && r.ok) setAvisosDdjjOn(!!r.data.ddjj_avisos_habilitados);
    });
    return () => { cancel = true; };
  }, [isStaff, esDdjjTramite]);

  // DGG-290 · estado de la secuencia DDJJ para el banner-guía. Se re-pide cuando
  // cambia el comprobante (facturar), el estado del trámite, o tras comunicar
  // (ddjjRefresh) para reflejar "Comunicado el DD/MM" sin recargar la página.
  useEffect(() => {
    if (!isStaff || !esDdjjTramite || !data?.id) { setDdjjEstado(null); return; }
    let cancel = false;
    void fetchDdjjEstado(data.id).then((r) => {
      if (!cancel) setDdjjEstado(r.ok && r.data.es_ddjj ? r.data : null);
    });
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStaff, esDdjjTramite, data?.id, data?.comprobante_id, data?.estado, ddjjRefresh]);

  async function handleComunicarDdjj(forzar = false) {
    if (!data || comunicandoRef.current) return; // guard antes del confirm (cubre doble-click)
    const ok = await confirm({
      title: forzar ? 'Reenviar la comunicación al cliente' : 'Comunicar la presentación al cliente',
      message: forzar ? (
        <div className="space-y-2 text-sm">
          <p>Ya le comunicaste la presentación a este cliente. Si reenviás, le llega de nuevo el aviso por los tres canales.</p>
        </div>
      ) : (
        <div className="space-y-2 text-sm">
          <p>Le vamos a avisar al cliente que su declaración jurada fue presentada ante el RPAC. El aviso le llega por:</p>
          <ul className="ml-4 list-disc space-y-0.5 text-slate-600">
            <li><strong>Email</strong> con el detalle de los comprobantes y un enlace directo a su presentación.</li>
            <li><strong>Campanita</strong> del portal (le queda el aviso de novedad).</li>
            <li><strong>Notificación push</strong>, si tiene las notificaciones activadas.</li>
          </ul>
          <p>El acuse que adjuntaste queda descargable para el cliente desde su portal.</p>
        </div>
      ),
      confirmLabel: forzar ? 'Reenviar aviso' : 'Enviar aviso',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;
    comunicandoRef.current = true;
    setComunicandoDdjj(true);
    const res = await comunicarPresentacionDdjj(data.id, forzar);
    comunicandoRef.current = false;
    setComunicandoDdjj(false);
    if (res.ok && res.data.enviado) {
      toast.success(`Aviso enviado a ${res.data.email}`, {
        description: `${res.data.cantidad} comprobante(s) · ${res.data.importe_total_fmt} · email + campanita + push`,
      });
      setDdjjRefresh((n) => n + 1);
      void load();
      return;
    }
    // Idempotencia (retorno estructurado, no error) → ofrecer reenvío explícito.
    if (res.ok && res.data.ya_comunicado && !forzar) {
      void handleComunicarDdjj(true);
      return;
    }
    if (!res.ok) toast.error('No se pudo comunicar', { description: humanizeError(res.error) });
  }

  // DGG-90 (JL #2) · reavisa a la gestoría externa que hay info nueva.
  // DGG-133: mensaje propio opcional. DGG-135: ahora es un modal con adjuntos
  // opcionales que viajan como archivos reales en el email. SIEMPRE
  // comunicación interna: la línea que crea la RPC es visible_cliente=false.
  const [avisarGestoriaOpen, setAvisarGestoriaOpen] = useState(false);
  function handleAvisarGestoria() {
    if (!id || !derivacion) return;
    setAvisarGestoriaOpen(true);
  }

  // DGG-133 · poder de insistencia (cliente): modal de recordatorio + ojito.
  const [insistirOpen, setInsistirOpen] = useState(false);
  const [previewEnvioId, setPreviewEnvioId] = useState<string | null>(null);
  const [buscandoMail, setBuscandoMail] = useState(false);

  async function handleVerUltimoMail() {
    if (!id) return;
    setBuscandoMail(true);
    const res = await getUltimoEnvioClienteId(id);
    setBuscandoMail(false);
    if (!res.ok) {
      toast.error('No pudimos buscar el último mail', { description: humanizeError(res.error) });
      return;
    }
    if (!res.data) {
      toast.info('Este trámite todavía no tiene mails enviados al cliente.');
      return;
    }
    setPreviewEnvioId(res.data);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // §6 C#8 (DGG-142 E5): administraciones alimenta "En la ficha hoy" del diff
  // de otorgamiento en la moderación inline — refrescar si la ficha cambia.
  // A2 (§6 del reporte JL): sumamos `tramite_pedidos_doc_items` para que al subir/aprobar/rechazar
  // un ítem se re-fetcheen los adjuntos (vía adjuntosNonce) y el cartel "avisá a la gestoría"
  // aparezca/se limpie EN LA MISMA SESIÓN, no sólo tras recargar (el estado 'subido' quedaba stale).
  const [adjuntosNonce, setAdjuntosNonce] = useState(0);
  useRealtimeRefresh(
    ['tramites', 'tracking_lineas', 'administraciones', 'tramite_pedidos_doc_items'],
    () => { void load(); setAdjuntosNonce((n) => n + 1); },
  );

  const categoriaConfigMap = useMemo(() => {
    const m = new Map<string, TrackingDetail['categorias_disponibles'][number]>();
    if (data) for (const c of data.categorias_disponibles) m.set(c.slug, c);
    return m;
  }, [data]);

  const estadoConfigActual = useMemo(() => {
    if (!data) return null;
    return data.estados_disponibles.find((e) => e.slug === data.estado) ?? null;
  }, [data]);

  // F4 (DGG-66): los aportes del gestor PENDIENTES van a la sección de
  // moderación (no al timeline); los descartados se ocultan. El resto
  // (publicados, internos, líneas normales) se muestran en el timeline.
  // Líneas que SÍ van al timeline (excluye pendientes de moderación y
  // descartados). Base para contadores/chips/export → coherente con lo listado.
  const lineasVisibles = useMemo<TrackingLineaRow[]>(
    () => (data?.lineas ?? []).filter(
      (l) => l.moderacion_estado !== 'pendiente' && l.moderacion_estado !== 'descartado',
    ),
    [data],
  );
  const lineasFiltradas = useMemo<TrackingLineaRow[]>(() => {
    if (!filtroCategoria) return lineasVisibles;
    return lineasVisibles.filter((l) => l.categoria === filtroCategoria);
  }, [lineasVisibles, filtroCategoria]);

  // F4 · aportes del gestor pendientes de moderación en ESTE trámite.
  const pendientesModeracion = useMemo<ModeracionPendiente[]>(() => {
    if (!data) return [];
    return data.lineas
      .filter((l) => l.categoria === 'gestor_avance' && l.moderacion_estado === 'pendiente')
      .map((l) => ({
        linea_id: l.id,
        tramite_id: data.id,
        tramite_codigo: data.codigo ?? '',
        // DGG-163 · B (mig 0468): categoría real del trámite, mismo shape que
        // la RPC de la cola. Acá igual el callback la ignora (reusa data.categoria).
        tramite_categoria: data.categoria,
        servicio_nombre: data.servicio?.nombre ?? data.titulo ?? null,
        // §6 A#13: mismo fallback que la RPC de la cola (solicitante cuando
        // el trámite no tiene administración vinculada).
        cliente_nombre: data.administracion?.nombre ?? data.solicitante_nombre ?? null,
        gestor_label: l.gestor_label,
        descripcion: l.descripcion,
        archivos_urls: l.archivos_urls ?? [],
        administracion_id: data.administracion_id ?? null,
        servicio_vigencia_meses: data.servicio?.vigencia_meses ?? null,
        // DGG-142 E5 (mig 0448) · diff Propuesto|Ficha del otorgamiento RPAC
        // en la moderación inline (mismo shape que la RPC de la cola).
        servicio_codigo: data.servicio?.codigo ?? null,
        otorgamiento: (l.otorgamiento ?? null) as ModeracionPendiente['otorgamiento'],
        ficha_matricula_rpac: data.administracion?.matricula_rpac ?? null,
        ficha_legajo_rpac: data.administracion?.legajo_rpac ?? null,
        ficha_matricula_rpac_fecha: data.administracion?.matricula_rpac_fecha ?? null,
        ficha_matricula_rpac_vencimiento:
          data.administracion?.matricula_rpac_vencimiento ?? null,
        created_at: l.created_at,
      }));
  }, [data]);

  // DGG-41: además de archivos_urls de líneas, traer los items del flujo
  // PedidoDoc (cliente sube docs vía bucket privado). Se cargan paralelamente
  // al detalle, con signed URLs ya resueltas.
  const [adjuntosPedidoDoc, setAdjuntosPedidoDoc] = useState<PedidoDocAdjunto[]>([]);
  const [docsCliente, setDocsCliente] = useState<DocClienteTramite[]>([]);
  useEffect(() => {
    if (!data?.id) {
      setAdjuntosPedidoDoc([]);
      setDocsCliente([]);
      return;
    }
    let cancel = false;
    void listAdjuntosPedidosDocDeTramite(data.id).then((r) => {
      if (!cancel && r.ok) setAdjuntosPedidoDoc(r.data);
    });
    // E-GG-90 · docs del cliente + de derivación (antes sólo visibles en la solicitud).
    void listDocsClienteDeTramite(data.id).then((r) => {
      if (!cancel && r.ok) setDocsCliente(r.data);
    });
    return () => { cancel = true; };
    // adjuntosNonce: refetch ante cambios de ítems (realtime) → cartel A2 no queda stale.
  }, [data?.id, adjuntosNonce]);

  interface AdjuntoUnif {
    url: string;
    nombre: string;
    fecha: string;
    categoria: string;
    origen: 'linea' | 'pedido_doc' | 'cliente' | 'derivacion';
    estado?: string;        // solo para pedido_doc: aprobado / subido / etc
    visibleCliente?: boolean; // DGG-290: sólo para origen 'linea' — ¿el cliente lo ve?
  }
  const adjuntosTodos = useMemo<AdjuntoUnif[]>(() => {
    if (!data) return [];
    const out: AdjuntoUnif[] = [];
    // (a) Archivos en archivos_urls de cada línea (drag&drop, cerrar trámite, etc).
    for (const l of data.lineas) {
      for (const u of l.archivos_urls ?? []) {
        const nombre = decodeURIComponent(u.split('/').pop() ?? 'archivo')
          .replace(/^\d+-[a-z0-9]+-/, '');
        out.push({
          url: u,
          nombre,
          fecha: l.created_at,
          categoria: l.categoria,
          origen: 'linea',
          visibleCliente: l.visible_cliente === true,
        });
      }
    }
    // (b) Archivos subidos por el cliente vía PedidoDoc (DGG-41).
    for (const a of adjuntosPedidoDoc) {
      out.push({
        url: a.url,
        nombre: a.archivoNombre,
        fecha: a.subidoAt ?? data.created_at,
        categoria: `Pedido: ${a.descripcion}`,
        origen: 'pedido_doc',
        estado: a.estado,
      });
    }
    // (c) E-GG-90 · Documentos del cliente (form-adjuntos) + reenviados a la
    // gestoría al derivar (gestoria-adjuntos). Antes no se veían en el trámite.
    for (const d of docsCliente) {
      out.push({
        url: d.url,
        nombre: d.nombre,
        fecha: data.created_at,
        categoria: d.origen === 'derivacion' ? 'Enviado a gestoría' : 'Documento del cliente',
        origen: d.origen,
      });
    }
    // Ordenar más recientes primero
    out.sort((x, y) => +new Date(y.fecha) - +new Date(x.fecha));
    return out;
  }, [data, adjuntosPedidoDoc, docsCliente]);

  const lineasPendientes = useMemo(
    () => (data?.lineas ?? []).filter((l) => l.alerta_en && new Date(l.alerta_en).getTime() > Date.now()).length,
    [data],
  );

  // 2.A · cambia de vista y persiste la preferencia.
  function toggleVistaLineas(next: 'lista' | 'timeline') {
    setVistaLineas(next);
    try { localStorage.setItem('gg.tracking.vistaLineas', next); } catch {/* noop */}
  }

  // 2.C · Exportar tracking como PDF resumen premium (DGG-31).
  //
  // Reutiliza el sistema de DGG-26 (`generateReportPdf`): cada línea es una
  // fila de la "tabla" del reporte. Los datos del tracking (cliente,
  // servicio, estado, fechas, KPIs) van como header/subtitle + filtros chips
  // + KPI strip. Header con logo + footer "Generado por Gestión Global".
  async function handleExportPdf() {
    if (!data) return;
    setPdfBusy(true);
    try {
      const filename = `tracking-${data.codigo ?? data.id.slice(0, 8)}-${hoyISO()}.pdf`;
      const diasAbiertos = Math.max(
        0,
        Math.floor(
          (Date.now() - new Date(data.created_at).getTime()) /
            (1000 * 60 * 60 * 24),
        ),
      );
      // Categoría → label (para que la columna se vea humana, no slug).
      const catLabel = (slug: string) =>
        categoriaConfigMap.get(slug)?.label ?? slug;
      // Estado label
      const estadoLabel =
        data.estados_disponibles.find((e) => e.slug === data.estado)?.label ??
        data.estado;
      await generateReportPdf({
        filename,
        titulo: data.servicio?.nombre ?? data.titulo,
        subtitulo: `${data.codigo} · ${data.administracion?.nombre ?? '—'}`,
        filtros: [
          { label: 'Estado', value: estadoLabel },
          ...(data.periodo ? [{ label: 'Período', value: data.periodo }] : []),
          {
            label: 'Inicio',
            value: data.fecha_inicio
              ? formatDateShort(data.fecha_inicio)
              : '—',
          },
          ...(data.consorcio
            ? [{ label: 'Consorcio', value: data.consorcio.nombre }]
            : []),
          ...(data.solicitante_nombre
            ? [{ label: 'Solicitante', value: data.solicitante_nombre }]
            : []),
        ],
        kpis: [
          { label: 'Líneas', value: String(lineasVisibles.length), tone: 'cyan' },
          { label: 'Adjuntos', value: String(adjuntosTodos.length), tone: 'amber' },
          { label: 'Pendientes', value: String(lineasPendientes), tone: 'rose' },
          { label: 'Días abiertos', value: String(diasAbiertos), tone: 'ink' },
        ],
        columns: [
          {
            key: 'fecha',
            label: 'Fecha',
            width: '18%',
            format: (l: TrackingLineaRow) => formatDateTime(l.created_at),
          },
          {
            key: 'categoria',
            label: 'Categoría',
            width: '22%',
            format: (l: TrackingLineaRow) => catLabel(l.categoria),
          },
          {
            key: 'estado',
            label: 'Estado→',
            width: '14%',
            format: (l: TrackingLineaRow) => l.estado_asociado ?? '—',
          },
          {
            key: 'descripcion',
            label: 'Nota / detalle',
            format: (l: TrackingLineaRow) => l.descripcion ?? '—',
          },
          {
            key: 'adjuntos',
            label: 'Adj',
            align: 'right',
            width: '8%',
            format: (l: TrackingLineaRow) =>
              String(l.archivos_urls?.length ?? 0),
          },
        ],
        rows: [...lineasVisibles].sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
        ),
      });
      toast.success('PDF generado', {
        description: `Descargá ${filename}`,
      });
    } catch (err) {
      toast.error('No pudimos generar el PDF', {
        description: humanizeError(err),
      });
    } finally {
      setPdfBusy(false);
    }
  }

  // FIX-V4 · Unificación: si el servicio tiene vigencia_meses != null, al cerrar
  // el trámite encadenamos al ProgramarVencimientoModal para que el gerente
  // setee la próxima fecha en el mismo flujo. Si vigencia_meses == null,
  // sólo cierra el trámite.
  // Abre `CerrarTramiteDialog` (motivo + observaciones). DGG-158: el cierre NO
  // adjunta archivo (el certificado de curso lo emite la plataforma; las
  // constancias RPAC las manda el Estado directo al cliente).
  async function handleCerrar() {
    if (!data) return;
    // ('aprobado' no es un slug del pipeline — la condición real es "no resuelto")
    if (data.estado !== 'resuelto') {
      const cont = await confirm({
        title: data.administracion_id && servicioRenueva()
          ? 'Cerrar trámite y programar próximo vencimiento'
          : 'Cerrar trámite',
        message: `El estado actual es "${data.estado}". ¿Cerrarlo igualmente?`,
        confirmLabel: 'Continuar',
        danger: true,
      });
      if (!cont) return;
    }
    setCerrarOpen(true);
  }

  // Callback del CerrarTramiteDialog tras un cierre exitoso.
  // DGG-142 E3 · TODO cierre encadena al ProgramarVencimientoModal
  // (antes sólo servicios con vigencia_meses); la vigencia sólo pre-llena la
  // fecha sugerida. Trámites sin administración no pueden programar
  // (tracking_cerrar_ciclo la exige) → cierre simple.
  // DGG-159 · para inscripción/renovación RPAC abre el asistente de vencimientos
  // RPAC (renovación + DDJJ + curso desde la fecha de matriculación); para el
  // resto, el programador genérico de un único próximo vencimiento.
  // DGG-160 · un servicio "renueva" (tiene próximo vencimiento) si es matrícula
  // RPAC (asistente de 3 fechas) o define vigencia_meses (programador genérico).
  // Los que no renuevan (formación inicial, plataforma de gestión, capacitaciones
  // gratuitas) no ofrecen programar.
  // DGG-161 · un trámite de categoría matrícula/renovación ES un flujo RPAC de
  // matrícula aunque su servicio no tenga código rpac_* (p. ej. creado a mano sin
  // servicio_id): renueva y abre el asistente RPAC de 3 fechas (con el pre-fill del
  // otorgamiento). Así el botón (gateado por categoría) y la cadena quedan alineados.
  function esFlujoRpacMatricula(): boolean {
    return (
      esServicioRpacMatricula(data?.servicio?.codigo) ||
      data?.categoria === 'matricula' ||
      data?.categoria === 'renovacion'
    );
  }

  function servicioRenueva(): boolean {
    return esFlujoRpacMatricula() || data?.servicio?.vigencia_meses != null;
  }

  async function abrirProgramadorVencimiento() {
    // 2B · si el trámite YA tiene un vencimiento vigente programado, avisar que
    // reprogramar reemplaza esa fecha ya dispuesta (no se bloquea, sólo se
    // advierte). El path "Editar" (panel "Próximas alarmas") abre el modal
    // directo sin pasar por acá, así que la edición explícita no dispara el aviso.
    // R13: useConfirm, nunca window.confirm.
    const vencActual = data?.vencimiento_ligado;
    if (vencActual) {
      const seguir = await confirm({
        title: 'Este trámite ya tiene un vencimiento programado',
        message: `Ya hay un vencimiento el ${formatDateShort(vencActual.fecha_vencimiento)}. Reprogramar reemplaza esa fecha por una nueva. ¿Querés continuar?`,
        confirmLabel: 'Sí, reprogramar',
        cancelLabel: 'Cancelar',
      });
      if (!seguir) return;
    }
    if (esFlujoRpacMatricula()) {
      setProgramarRpacOpen(true);
    } else {
      setProgramarOpen(true);
    }
  }

  function handleCerradoOk(info: { satisfactorio: boolean; motivo: string }) {
    void load();
    // DGG-160 · la 2ª emergente (programar próximo vencimiento) sólo se abre si
    // el cierre fue SATISFACTORIO y el servicio renueva. Un cierre frustrado
    // (rechazo/abandono/desaprobado) o un servicio sin vencimiento cierran sin
    // programar → no se crean vencimientos ni se toca la matrícula por error.
    if (data?.administracion_id && info.satisfactorio && servicioRenueva()) {
      toast.success('Trámite cerrado · programá el próximo vencimiento');
      void abrirProgramadorVencimiento();
    } else {
      // §6 A·G2: cierre no-satisfactorio o servicio que no renueva → no se abre el
      // asistente RPAC. Limpiar el pre-fill del otorgamiento para no arrastrar
      // fechas rancias si luego se abre el asistente por el botón "programar".
      setOtorgPrefill(null);
      toast.success('Trámite cerrado');
    }
  }

  // DGG-161 · tras cargar el otorgamiento manual: refresca la ficha y ofrece
  // (3) avisar al cliente con un avance visible, y (4) cerrar + programar los
  // próximos vencimientos con estas fechas (pre-fill del asistente RPAC).
  async function handleOtorgamientoCargado(
    ficha: OtorgamientoFicha,
    fechas: { emision: string; vencimiento: string },
  ) {
    if (!data) return;
    void load();
    setOtorgPrefill({ matriculacion: fechas.emision || '', vencimiento: fechas.vencimiento });

    // (3) Ofrecer avisar al cliente ABRIENDO EL EDITOR pre-cargado (DGG-163 · C:
    // JL edita el texto sugerido). El cierre + programación se encadena DESPUÉS de
    // cerrar el editor (pendingCerrarProgram); si no avisa, se ofrece directo.
    const avisar = await confirm({
      title: 'Avisar al cliente',
      message:
        'Abrir el editor para publicar un avance visible en el portal (con email y push). Trae el texto sugerido, editable.',
      confirmLabel: 'Abrir aviso',
      cancelLabel: 'No avisar',
    });
    if (avisar) {
      setAvisoSugerido(textoAvisoOtorgamiento(ficha));
      setPendingCerrarProgram(true);
      setDrawerOpen(true);
      return;
    }
    await ofrecerCerrarYProgramar();
  }

  // Texto sugerido del aviso de otorgamiento (editable por JL en el editor).
  function textoAvisoOtorgamiento(ficha: OtorgamientoFicha): string {
    const partes = [
      ficha.matriculaRpac ? `N° ${ficha.matriculaRpac}` : null,
      ficha.legajoRpac ? `legajo ${ficha.legajoRpac}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    const venc = ficha.matriculaRpacVencimiento
      ? ` Vigente hasta el ${formatDateShort(ficha.matriculaRpacVencimiento)}.`
      : '';
    return `Matrícula RPAC otorgada${partes ? ` (${partes})` : ''}.${venc}`;
  }

  // (4) Ofrecer cerrar + programar. El cierre pasa por el diálogo de motivo
  // (elegí "otorgada") → el asistente RPAC abre pre-llenado con estas fechas.
  async function ofrecerCerrarYProgramar() {
    const cerrar = await confirm({
      title: 'Cerrar y programar',
      message:
        'Cerrar el trámite como otorgado y programar los próximos vencimientos (renovación, DDJJ y curso) con estas fechas.',
      confirmLabel: 'Cerrar y programar',
      cancelLabel: 'Ahora no',
    });
    if (cerrar) setCerrarOpen(true);
    else setOtorgPrefill(null);
  }

  if (!loading && errorMsg && !data) {
    return (
      <div className="grid min-h-[60vh] place-items-center px-6 text-center">
        <div className="max-w-sm space-y-3">
          <p className="font-display text-xl font-bold text-brand-ink">
            No pudimos cargar este tracking.
          </p>
          <p className="text-sm text-brand-muted">{errorMsg}</p>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              onClick={() => void load()}
              className="rounded-lg bg-brand-cyan px-3 py-1.5 text-sm font-medium text-white transition hover:opacity-90"
            >
              Reintentar
            </button>
            <Link
              to="/gerencia/tramites"
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-brand-ink transition hover:bg-slate-50"
            >
              Volver al listado
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (loading || !data) {
    return (
      <div className="grid min-h-[60vh] place-items-center">
        <BrandLoader />
      </div>
    );
  }

  const tabs: TabItem[] = [
    { key: 'resumen', label: 'Resumen', icon: <Sparkles className="h-4 w-4" /> },
    {
      key: 'lineas',
      label: 'Líneas de avance',
      icon: <ListChecks className="h-4 w-4" />,
      badge: lineasVisibles.length,
    },
    {
      key: 'documentacion',
      label: 'Documentación',
      icon: <Paperclip className="h-4 w-4" />,
      badge: adjuntosTodos.length,
    },
    {
      key: 'recurrencia',
      label: 'Recurrencia',
      icon: <History className="h-4 w-4" />,
      hidden: !data.administracion || !data.servicio,
    },
    {
      key: 'config',
      label: 'Configuración',
      icon: <Settings className="h-4 w-4" />,
      hidden: !isStaff,
    },
  ];

  return (
    <div
      className={cn(
        'relative space-y-6 motion-safe:animate-fade-up',
        isDragOver && 'rounded-3xl outline outline-4 outline-brand-cyan/40',
      )}
      {...dropProps}
    >
      {/* 2.F · overlay de drop visible cuando arrastrás archivos sobre el detalle. */}
      {isDragOver && createPortal(
        <div data-gg="overlay" className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-brand-cyan/10 backdrop-blur-[1px]">
          <div className="rounded-2xl border-2 border-dashed border-brand-cyan bg-white/90 px-6 py-5 text-center shadow-2xl">
            <Paperclip size={28} className="mx-auto mb-2 text-brand-cyan" />
            <p className="font-display text-base font-semibold text-brand-ink">
              Soltá para adjuntar al tracking
            </p>
            <p className="mt-1 text-xs text-brand-muted">
              Se crea una línea "Documentación adjunta" automáticamente
            </p>
          </div>
        </div>,
        document.body,
      )}
      {/* DGG-142 E2 · asistente: el alumno completó el curso → cerrar el ciclo
          en una operación (cerrar trámite → programar próximo vencimiento).
          §6: el salto del confirm genérico de handleCerrar es DELIBERADO — el
          CerrarTramiteDialog (motivo + constancia obligatorios) garantiza el
          cierre consciente igual.
          DGG-147: el asistente NO aparece durante el plazo de gracia — aparece
          cuando la gracia TERMINÓ ('vencida', que el cron setea al expirar
          vigencia_hasta) o cuando NO hay ventana de gracia ('completada' sin
          vigencia_hasta: curso sin repaso o matrícula grandfather; el cron
          nunca las pasa a 'vencida', así que sin este caso perderían el
          asistente).
          DGG-235 (decisión de Pablo): este gate ES a propósito MÁS PERMISIVO
          que el banner/agente/aviso (que esperan cert+30d — `curso_cert_mas30`).
          El cierre MANUAL se permite apenas el alumno egresa, a criterio del
          gerente; los +30d son para el AUTO-cierre (darle tiempo al alumno a
          tener el certificado). Por eso este atajo puede verse antes de que el
          banner liste la fila — no es una inconsistencia, son conceptos distintos
          (permiso manual vs readiness de auto-cierre). */}
      {isStaff && matVinculada
        && (matVinculada.estado === 'vencida'
            || (matVinculada.estado === 'completada' && !matVinculada.vigencia_hasta))
        && data.estado !== 'cerrado' && data.estado !== 'cancelado' && (
        <PremiumBanner
          tone="logro"
          icon={<GraduationCap size={20} />}
          ariaLabel="El alumno completó el curso"
          title={<>El alumno completó «{matVinculada.curso_titulo}»</>}
          actions={
            <button
              type="button"
              onClick={() => setCerrarOpen(true)}
              className={premiumCtaClass('logro')}
            >
              <CheckCircle2 size={14} />{' '}
              {servicioRenueva() ? 'Cerrar y programar próximo vencimiento' : 'Cerrar trámite'}
            </button>
          }
        >
          {matVinculada.estado === 'vencida'
            ? 'Su plazo de gracia ya finalizó. '
            : ''}
          {servicioRenueva()
            ? 'Cerrá el trámite y programá el próximo vencimiento en un solo paso.'
            : 'Cerrá el trámite cuando quieras.'}
        </PremiumBanner>
      )}
      {/* F4 (DGG-66) · aportes del gestor PENDIENTES de revisión (inline) */}
      {pendientesModeracion.length > 0 && (
        <section>
          <PremiumBanner
            tone="alto"
            icon={<ShieldCheck size={20} />}
            ariaLabel="Aportes de gestoría pendientes de revisión"
            title={
              <>
                <span className="tabular-nums">{pendientesModeracion.length}</span>{' '}
                aporte{pendientesModeracion.length === 1 ? '' : 's'} de gestoría
                {' '}pendiente{pendientesModeracion.length === 1 ? '' : 's'} de revisión
              </>
            }
          />
          <ul className="mt-3 space-y-3">
            {pendientesModeracion.map((p) => (
              <li key={p.linea_id}>
                <ModeracionCard
                  item={p}
                  onResuelto={() => void load()}
                  // DGG-142 E3 (V7) · publicar cerrando el trámite ofrece
                  // programar el próximo vencimiento (modal ya montado acá).
                  // La card ya suprime trámites sin administración; doble
                  // cinturón por si el host se reusa.
                  onCerradoTramite={() => {
                    // DGG-160 · publicar→cerrado es vía de otorgamiento; sólo
                    // programar si el servicio renueva.
                    if (data?.administracion_id && servicioRenueva()) void abrirProgramadorVencimiento();
                  }}
                  // DGG-163 · B: la gestoría NUNCA cierra. Cuando el gerente
                  // publica el otorgamiento (que sólo asienta la ficha), acá
                  // reusamos la MISMA cadena del detalle: sembrar el pre-fill de
                  // las 3 fechas RPAC y ofrecer "cerrar + programar" por el
                  // diálogo de motivo (idéntico al alta manual DGG-161).
                  onOtorgamientoParaCerrar={(t) => {
                    setOtorgPrefill({
                      matriculacion: t.fechaEmision ?? '',
                      vencimiento: t.fechaVencimiento ?? '',
                    });
                    void ofrecerCerrarYProgramar();
                  }}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Header premium */}
      <header className="relative overflow-hidden rounded-3xl border border-slate-200 bg-gradient-to-br from-white via-cyan-50/40 to-white p-6">
        <TrianglesAccent position="top-right" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          {/* E-GG-175: min-w acá es lo que obliga a la toolbar a bajar de línea
              en anchos intermedios (zoom/ventana angosta). Sin él, flex-1
              (basis 0) + min-w-0 dejaban aplastar el título a ~165px mientras
              la toolbar de botones nowrap no cedía ni envolvía jamás. */}
          <div className="min-w-[min(260px,100%)] flex-1">
            <Link
              to="/gerencia/tramites"
              className="inline-flex items-center gap-1 text-sm text-brand-muted hover:text-brand-ink"
            >
              <ArrowLeft className="h-4 w-4" /> Volver
            </Link>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold text-brand-ink">
                {data.servicio?.nombre ?? data.titulo}
              </h1>
              {data.periodo && (
                <span className="rounded-full bg-cyan-100 px-3 py-1 text-sm font-semibold text-cyan-700 ring-1 ring-cyan-200">
                  {data.periodo}
                </span>
              )}
              <span
                className={cn(
                  'inline-flex items-center rounded-full px-3 py-1 text-xs font-medium ring-1',
                  colorBadge(estadoConfigActual?.color ?? 'slate'),
                )}
              >
                <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                {estadoConfigActual?.label ?? data.estado}
              </span>
              {/* DGG-133 · badge derivado (sin columna): cuántas veces se le
                  insistió al cliente (líneas visibles categoría 'recordatorio'). */}
              {(() => {
                const insistencias = (data.lineas ?? []).filter(
                  (l) => l.categoria === 'recordatorio' && l.visible_cliente,
                ).length;
                return insistencias > 0 ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800 ring-1 ring-amber-200"
                    title="Recordatorios enviados al cliente (visibles en su tracking)">
                    <Send className="h-3 w-3" /> Insistido {insistencias}x
                  </span>
                ) : null;
              })()}
              {/* DGG-142 · matrícula de campus que satisface este trámite (link al curso)
                  + E2: ✕ para desvincular (única vía a NULL — cierre del GAP R14 de E1). */}
              {matVinculada && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-brand-cyan/10 pl-2.5 pr-1 py-1 text-xs font-medium text-brand-cyan ring-1 ring-brand-cyan/20">
                  <Link
                    to={`/gerencia/campus/${matVinculada.curso_id}`}
                    title={`Matrícula vinculada · ${matVinculada.curso_titulo}`}
                    className="inline-flex items-center gap-1 transition hover:opacity-70"
                  >
                    <GraduationCap className="h-3.5 w-3.5" />
                    Matrícula · {MATRICULA_ESTADO_LABEL[matVinculada.estado]}
                  </Link>
                  <button
                    type="button"
                    title="Desvincular la matrícula de este trámite"
                    aria-label="Desvincular matrícula"
                    onClick={() => {
                      void (async () => {
                        const okConfirm = await confirm({
                          title: 'Desvincular matrícula',
                          message: `¿Desvinculás la matrícula de «${matVinculada.curso_titulo}» de este trámite? La matrícula y el trámite se conservan; sólo se quita la relación.`,
                          confirmLabel: 'Desvincular',
                          danger: true,
                        });
                        if (!okConfirm) return;
                        const r = await desvincularMatriculaDeTramite(matVinculada.id);
                        if (!r.ok) { toast.error(humanizeError(r.error)); return; }
                        toast.success('Matrícula desvinculada');
                        // §6 E2: refetch (no set null seco) — si N matrículas
                        // compartieran el trámite, el chip muestra la restante.
                        if (id) {
                          const r2 = await fetchMatriculaDeTramite(id);
                          setMatVinculada(r2.ok ? r2.data : null);
                        } else {
                          setMatVinculada(null);
                        }
                      })();
                    }}
                    className="-m-0.5 rounded-full p-1.5 transition hover:bg-brand-cyan/20"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              )}
              {/* DGG-279 · puerta del trámite: registrar la entrega del certificado
                  externo (p.ej. GESTAR). Sólo aparece si corresponde (curso de entidad
                  externa, sin cert todavía). Mismo efecto que las otras puertas. */}
              {certExtPend && (
                <CertificadoExternoButton
                  matriculaId={certExtPend.matricula_id}
                  emisor={certExtPend.emisor}
                  alumnoNombre={certExtPend.alumno_nombre ?? undefined}
                  onDone={() => {
                    if (id) {
                      void tramiteCertExternoPendiente(id).then((r) =>
                        setCertExtPend(r.ok ? r.data : null),
                      );
                    }
                    void load();
                  }}
                  label="Certificado entregado"
                  className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 transition hover:bg-amber-100 disabled:opacity-60"
                />
              )}
              {/* DEEP-1 · Editar metadata: visible solo para staff. Abrimos
                  drawer lateral con titulo/categoria/prioridad/vence_at +
                  admin+consorcio dependiente + solicitante. */}
              {isStaff && (
                <button
                  type="button"
                  onClick={() => setEditMetaOpen(true)}
                  title="Editar metadata del trámite"
                  className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-brand-muted transition hover:border-brand-cyan hover:text-brand-ink"
                >
                  <Pencil className="h-3.5 w-3.5" /> Editar metadata
                </button>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-brand-muted">
              <span className="font-mono text-xs">{data.codigo}</span>
              {data.administracion && (
                <span>
                  <Briefcase className="mr-1 inline h-3.5 w-3.5" />
                  {/* DGG-158 · acceso directo a la ficha del cliente también desde el header */}
                  {data.administracion_id ? (
                    <Link
                      to={`/gerencia/clientes/${data.administracion_id}`}
                      className="hover:text-brand-cyan hover:underline"
                      title="Ver ficha completa del cliente"
                    >
                      {data.administracion.nombre}
                    </Link>
                  ) : (
                    data.administracion.nombre
                  )}
                </span>
              )}
              {data.fecha_inicio && (
                <span>
                  <CalendarRange className="mr-1 inline h-3.5 w-3.5" />
                  Inicio: {formatDateShort(data.fecha_inicio)}
                </span>
              )}
              {data.fecha_fin && (
                <span>
                  Fin: {formatDateShort(data.fecha_fin)}
                </span>
              )}
            </div>
          </div>

          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <Button onClick={() => { setAvisoSugerido(null); setPendingCerrarProgram(false); setDrawerOpen(true); }}>
              <Plus className="h-4 w-4" /> Agregar línea
            </Button>
            {/* JL 2 · obs 1 · atajo para emitir el comprobante sin volver a
                Solicitudes. Visible sólo si el trámite lo tiene pendiente. */}
            {isStaff && data.comprobante_pendiente && (
              <Tooltip
                label={esDdjjTramite
                  ? 'Abre el asistente de facturación de la DDJJ: un comprobante a la administración o uno por consorcio, con la grilla editable.'
                  : 'Emitir el comprobante de este trámite sin volver a Solicitudes.'}
              >
                <span className="inline-flex">
                  <Button
                    variant="tonal"
                    onClick={() => void handleGenerarComprobanteClick()}
                  >
                    <Receipt className="h-4 w-4" /> {esDdjjTramite ? 'Facturar presentación' : 'Generar comprobante'}
                  </Button>
                </span>
              </Tooltip>
            )}
            {/* 2.C · Exportar tracking como PDF resumen premium (DGG-31). */}
            <Button
              variant="ghost"
              onClick={() => void handleExportPdf()}
              disabled={pdfBusy}
              title="Generar PDF resumen del tracking (líneas + KPIs)"
            >
              {pdfBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}{' '}
              Exportar PDF
            </Button>
            {/* 2.B · botón "Compartir externo" inline → modal con email +
                vigencia + copia/envío del link público. */}
            {isStaff && (
              <Button
                variant="ghost"
                onClick={() => setCompartirOpen(true)}
                title="Generar y compartir un acceso externo sin login"
              >
                <Share2 className="h-4 w-4" /> Compartir externo
              </Button>
            )}
            {/* DGG-142 E6 · consulta TRAMIX (Mesa de Entradas Virtual DPPJ-PBA)
                desde el trámite: TODOS los servicios de gestoría RPAC — inscripción,
                renovación, certificado de acreditación (DGG-150) y DDJJ anuales
                (DGG-155, pedido Pablo: todos los trámites de gestoría requieren el
                control en la Mesa) —, con el legajo de la ficha prefillado (editable). */}
            {isStaff &&
              (['rpac_inscripcion', 'rpac_inscripcion_juridica', 'rpac_renovacion', 'rpac_certificado', 'rpac_ddjj'].includes(
                data.servicio?.codigo ?? '',
              ) || esDdjjTramite) && (
                <Tooltip label="Consultá el expediente en la Mesa de Entradas Virtual de PBA (TRAMIX) con el legajo de la ficha del cliente.">
                  <span className="inline-flex">
                    <Button
                      variant="ghost"
                      onClick={() => setTramixOpen(true)}
                    >
                      <Landmark className="h-4 w-4" /> Mesa de Entradas PBA
                    </Button>
                  </span>
                </Tooltip>
              )}
            {/* DGG-133 · insistencia al CLIENTE: recordatorio visible (email +
                push + tracking) + ojito para ver el último mail que le llegó. */}
            {isStaff && data.estado !== 'cerrado' && data.estado !== 'cancelado' && (
              <>
                <Button
                  variant="ghost"
                  onClick={() => void handleVerUltimoMail()}
                  disabled={buscandoMail}
                  title="Ver el último mail enviado al cliente"
                >
                  {buscandoMail
                    ? <Loader2 className="h-4 w-4 animate-spin" />
                    : <Eye className="h-4 w-4" />}{' '}
                  Último mail
                </Button>
                <Button
                  variant="tonal"
                  onClick={() => setInsistirOpen(true)}
                  title="Recordarle al cliente lo que está pendiente de su lado (email + push + tracking visible)"
                >
                  <Send className="h-4 w-4" /> Insistir al cliente
                </Button>
              </>
            )}
            {/* DGG-90 (JL #2) · avisar a la gestoría externa que hay info nueva
                (sólo si el trámite fue derivado y no está cerrado). */}
            {isStaff && derivacion && data.estado !== 'cerrado' && data.estado !== 'cancelado' && (
              <Button
                variant="ghost"
                onClick={() => void handleAvisarGestoria()}
                title={`Avisar a la gestoría (${derivacion.destinatario_email}) que hay información nueva`}
              >
                <Send className="h-4 w-4" /> Avisar a la gestoría
              </Button>
            )}
            {/* DGG-161 · cargar el otorgamiento manualmente (matrícula/legajo/fechas)
                cuando no vino por moderación de gestoría → asienta la ficha y encadena
                aviso al cliente + cierre + programación. Sólo matrícula/renovación. */}
            {isStaff && data.administracion_id && data.estado !== 'cerrado' && data.estado !== 'cancelado'
              && (data.categoria === 'matricula' || data.categoria === 'renovacion') && (
              <Button variant="secondary" onClick={() => setCargarOtorgOpen(true)}>
                <Award className="h-4 w-4" /> Cargar otorgamiento
              </Button>
            )}
            {/* DGG-243 · cargar credenciales del Portal de DDJJ (gemelo del otorgamiento) — trámites DDJJ. */}
            {isStaff && data.administracion_id && data.estado !== 'cerrado' && data.estado !== 'cancelado'
              && (data.servicio?.codigo === 'rpac_ddjj' || data.categoria === 'dj') && (
              <Button variant="secondary" onClick={() => setCargarCredDdjjOpen(true)}>
                <KeyRound className="h-4 w-4" /> Cargar credenciales DDJJ
              </Button>
            )}
            {/* DGG-275 F5 · comunicar al cliente la presentación realizada (mail con el
                resumen escalar de comprobantes). Sólo DDJJ ya facturada; gateado por el
                flag ddjj_avisos_habilitados (deshabilitado + tooltip cuando está OFF). */}
            {isStaff && data.administracion_id && data.comprobante_id && data.estado !== 'cancelado'
              && esDdjjTramite && (
              <Tooltip
                label={!avisosDdjjOn
                  ? 'Los avisos de DDJJ al cliente están desactivados. Se activan en Configuración → DDJJ.'
                  : ddjjFaltaAcuse
                    ? 'Primero adjuntá el acuse de presentación (visible al cliente): el aviso le dice que puede descargarlo desde su portal.'
                    : ddjjEstado?.comunicado_at
                      ? `Ya comunicado el ${formatDateShort(ddjjEstado.comunicado_at)}. Podés reenviarlo (email + campanita + push).`
                      : 'Avisale al cliente que su DDJJ fue presentada: email con el detalle + enlace a su presentación, campanita y push.'}
              >
                <span className="inline-flex">
                  <Button
                    variant={ddjjEstado?.comunicado_at ? 'ghost' : 'tonal'}
                    onClick={() => void handleComunicarDdjj(!!ddjjEstado?.comunicado_at)}
                    disabled={!avisosDdjjOn || comunicandoDdjj || ddjjFaltaAcuse}
                  >
                    {comunicandoDdjj ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}{' '}
                    {ddjjEstado?.comunicado_at ? 'Reenviar comunicación' : 'Comunicar al cliente'}
                  </Button>
                </span>
              </Tooltip>
            )}
            {isStaff && data.estado !== 'cerrado' && (
              <Button
                variant="secondary"
                onClick={() => void handleCerrar()}
                data-tour="tracking-cerrar"
              >
                <CheckCircle2 className="h-4 w-4" />{' '}
                {data.administracion_id && servicioRenueva()
                  ? 'Cerrar trámite y programar próximo vencimiento'
                  : 'Cerrar trámite'}
              </Button>
            )}
            {/* DGG-95 (reporte JL) · Cancelar el trámite con cascada a la cta cte
                (anula el comprobante no-fiscal → saldo a favor). Reemplaza el bypass
                silencioso de "cambiar estado a Cancelado" desde una línea de avance. */}
            {isStaff && data.estado !== 'cerrado' && data.estado !== 'cancelado' && (
              <Button
                variant="ghost"
                onClick={async () => {
                  const result = await cancelarTramite(data.id, data.codigo);
                  if (result) void load();
                }}
                title="Cancelar el trámite (podés dejar lo pagado como saldo a favor)"
              >
                <Ban className="h-4 w-4" /> Cancelar trámite
              </Button>
            )}
            {/* Programar próximo vencimiento — visible cuando el tracking está
                cerrado/resuelto (renovable). Genera un vencimiento ligado al
                tracking via tracking_cerrar_ciclo (mig 0040). */}
            {/* 7.B · variant tonal del sistema (antes hardcode cyan). */}
            {isStaff && (data.estado === 'cerrado' || data.estado === 'resuelto') && servicioRenueva() && (
              <Button
                variant="tonal"
                onClick={() => void abrirProgramadorVencimiento()}
              >
                <CalendarClock className="h-4 w-4" /> Programar próximo vencimiento
              </Button>
            )}
            {/* DGG-42 · Reabrir el trámite si fue cerrado por error. */}
            {isStaff && data.estado === 'cerrado' && (
              <Button
                variant="ghost"
                onClick={() => setReabrirOpen(true)}
                title="Revertir el cierre de este trámite"
              >
                <RotateCcw className="h-4 w-4" /> Reabrir
              </Button>
            )}
          </div>
        </div>

        {/* E-GG-91 (e · reporte JL) · discoverability: cuando el cliente subió
            documentación de un pedido y el trámite está derivado a una gestoría,
            surface el reaviso (el mecanismo ya vive en la toolbar). Cierra el
            loop "el cliente completó → avisá a la gestoría que puede retomar".
            Reporte JL 23/9/2026: el cartel quedaba COLGADO — `adjuntosPedidoDoc.length > 0`
            era true para siempre apenas hubo UN upload histórico, y no excluía el
            estado terminal `resuelto` (E-GG-214). Ahora sólo aparece cuando hay al
            menos un ítem recién subido y sin procesar por gerencia (`estado==='subido'`);
            al aprobar/rechazar se limpia solo. El botón manual de la toolbar sigue
            disponible como fallback para reavisar. */}
        {isStaff && derivacion && !['cerrado', 'cancelado', 'resuelto'].includes(data.estado) && adjuntosPedidoDoc.some((a) => a.estado === 'subido') && (
          <PremiumBanner
            tone="novedad"
            className="mt-4"
            icon={<Send size={20} />}
            ariaLabel="El cliente subió documentación"
            title="El cliente subió documentación"
            actions={
              <button
                type="button"
                onClick={() => void handleAvisarGestoria()}
                className={premiumCtaClass('novedad')}
              >
                <Send size={14} /> Avisar a la gestoría
              </button>
            }
          >
            Avisá a la gestoría ({derivacion.destinatario_email}) que ya puede retomar el trámite
            con la información nueva.
          </PremiumBanner>
        )}

        {/* DGG-290 · banner-guía del procedimiento DDJJ (orienta a gerencia en el
            orden: adjuntar acuse → facturar → comunicar). Sólo trámites DDJJ. */}
        {isStaff && esDdjjTramite && ddjjEstado && (
          <DdjjGuiaStepper estado={ddjjEstado} avisosOn={avisosDdjjOn} className="mt-4" />
        )}

        {/* KPI strip */}
        <div className="relative mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
          <KpiTile label="Líneas" value={lineasVisibles.length} icon={<ListChecks />} />
          <KpiTile label="Adjuntos" value={adjuntosTodos.length} icon={<Paperclip />} />
          <KpiTile label="Pendientes" value={lineasPendientes} icon={<Clock />} />
          <KpiTile
            label="Días abiertos"
            value={Math.max(
              0,
              Math.floor(
                (Date.now() - new Date(data.created_at).getTime()) / (1000 * 60 * 60 * 24),
              ),
            )}
            icon={<Layers />}
          />
        </div>

        {/* 2.D · indicador de SLA. Sólo si el servicio tiene sla_dias cargado y
            el tracking sigue abierto. Barra de progreso con semáforo:
            verde <50%, ámbar 50-90%, rojo >90% o atrasado. */}
        {data.servicio?.sla_dias && data.estado !== 'cerrado' && (
          <SlaBar
            diasAbiertos={Math.max(
              0,
              Math.floor(
                (Date.now() - new Date(data.created_at).getTime()) /
                  (1000 * 60 * 60 * 24),
              ),
            )}
            slaDias={data.servicio.sla_dias}
          />
        )}
      </header>

      <div className="sticky top-0 z-10 bg-white/85 backdrop-blur">
        <Tabs items={tabs} activeKey={tab} onChange={(k) => setTab(k as TabKey)} />
      </div>

      {tab === 'resumen' && (
        <section className="grid gap-4 md:grid-cols-2">
          <Panel title="Datos">
            <Dl label="Servicio" value={data.servicio?.nombre ?? '—'} />
            <Dl label="Período" value={data.periodo ?? '—'} />
            <Dl label="Estado" value={estadoConfigActual?.label ?? data.estado} />
            {/* DGG-158 · acceso directo a la ficha del cliente (task 4): el nombre
                de la administración linkea a /gerencia/clientes/:id para ver toda
                su información. Guard: sólo si el trámite tiene administración. */}
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-brand-muted">Administración</span>
              {data.administracion_id && data.administracion?.nombre ? (
                <Link
                  to={`/gerencia/clientes/${data.administracion_id}`}
                  className="inline-flex min-w-0 max-w-[60%] items-center justify-end gap-1 text-right font-medium text-brand-cyan hover:underline"
                  title="Ver ficha completa del cliente"
                >
                  <span className="truncate">{data.administracion.nombre}</span>
                  <ExternalLink size={13} className="shrink-0" />
                </Link>
              ) : (
                <span className="text-brand-ink">{data.administracion?.nombre ?? '—'}</span>
              )}
            </div>
            {/* DGG-158 · CUIT del cliente (task 3), formateado XX-XXXXXXXX-X */}
            <Dl label="CUIT" value={formatCuit(data.administracion?.cuit) || '—'} />
            <Dl label="Consorcio" value={data.consorcio?.nombre ?? '—'} />
            {/* E-GG-126: el documento final puede vivir en bucket privado -> firmar on-click */}
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-brand-muted">Documento final</span>
              {data.documento_final_url ? (
                <button
                  type="button"
                  onClick={() => void abrirArchivoProtegido(data.documento_final_url!)}
                  className="max-w-[60%] truncate text-right font-medium text-brand-cyan hover:underline"
                >
                  Ver documento
                </button>
              ) : (
                <span className="text-brand-ink">—</span>
              )}
            </div>
            {/* JL 2 · obs 1 (follow-up): link al comprobante vinculado para
                saltar a Facturación (ver/registrar cobranza) tras emitirlo. */}
            {data.comprobante && (
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="text-brand-muted">Comprobante</span>
                <Link
                  to={`/gerencia/facturacion/${data.comprobante.id}`}
                  className="truncate font-medium text-cyan-700 hover:underline"
                >
                  {data.comprobante.tipo}{' '}
                  {String(data.comprobante.punto_venta).padStart(5, '0')}-
                  {data.comprobante.numero
                    ? String(data.comprobante.numero).padStart(8, '0')
                    : '—'}
                </Link>
              </div>
            )}
          </Panel>

          <Panel title="Solicitante">
            <Dl label="Nombre" value={data.solicitante_nombre ?? '—'} />
            <Dl label="Email" value={data.solicitante_email ?? '—'} />
            <Dl label="Teléfono" value={data.solicitante_telefono ?? '—'} />
            {/* DGG-203 (pedido Pablo) · matrícula y legajo RPAC del cliente "a la
                mano" en la ficha del trámite. Fuente: administraciones.matricula_rpac /
                legajo_rpac (ya viene en getTracking, DGG-142; editable en el form drawer
                del cliente → R14 OK). Es lo mismo que la plataforma recuerda para la
                consulta a Mesa de Entradas PBA (Tramix). Presentación pura. */}
            <Dl label="Matrícula RPAC" value={data.administracion?.matricula_rpac || '—'} />
            <Dl label="Legajo RPAC" value={data.administracion?.legajo_rpac || '—'} />
            <Dl label="Origen" value={data.formulario_submission_id ? 'Formulario público' : 'Manual'} />
            <Dl label="Creado" value={formatDateTime(data.created_at)} />
            <Dl label="Última actividad" value={formatDateTime(data.ultima_actividad_at)} />
          </Panel>

          {/* 2.G · panel "Próximas alarmas" si hay un vencimiento ligado al
              tracking (DGG-07). Calcula fechas = fecha_venc - offset. */}
          {data.vencimiento_ligado && (
            <ProximasAlarmasPanel
              venc={data.vencimiento_ligado}
              onEditar={() => {
                setEditandoCronograma(true);
                setProgramarOpen(true);
              }}
            />
          )}

          {/* Agenda · panorama del cliente hacia adelante al cierre (DGG-198):
              agenda regulatoria derivada + qué ofrecimientos recibirá (respeta "no requiero"). */}
          {data.administracion_id && (
            <div className="md:col-span-2">
              <ClientePanoramaCard administracionId={data.administracion_id} />
            </div>
          )}

          {/* 5.C · accesos externos compartidos + tracking de aperturas. */}
          {accesos.length > 0 && (
            <AccesosCompartidosPanel accesos={accesos} />
          )}

          {data.descripcion && (
            <Panel title="Descripción" className="md:col-span-2">
              <p className="whitespace-pre-wrap text-sm text-slate-700">{data.descripcion}</p>
            </Panel>
          )}
          {/* N2 · Panel de pedidos de documentación al cliente. Gerencia puede
              crear pedidos en cualquier momento; el cliente los ve en su portal. */}
          <div className="md:col-span-2">
            <PedidosDocPanel
              tramiteId={data.id}
              variant="gerente"
              tramiteLabel={data.codigo ?? undefined}
            />
          </div>
        </section>
      )}

      {tab === 'lineas' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setFiltroCategoria('')}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs font-medium transition',
                  filtroCategoria === ''
                    ? 'border-cyan-300 bg-cyan-100 text-cyan-700'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300',
                )}
              >
                Todas ({lineasVisibles.length})
              </button>
              {data.categorias_disponibles.map((c) => {
                const count = lineasVisibles.filter((l) => l.categoria === c.slug).length;
                if (count === 0) return null;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setFiltroCategoria(c.slug)}
                    className={cn(
                      'rounded-full border px-3 py-1 text-xs font-medium transition',
                      filtroCategoria === c.slug
                        ? 'border-cyan-300 bg-cyan-100 text-cyan-700'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300',
                    )}
                  >
                    {c.label} ({count})
                  </button>
                );
              })}
            </div>

            {/* 2.A · Toggle Lista / Timeline. Persistido en localStorage. */}
            <div
              className="inline-flex items-center gap-0.5 rounded-full border border-slate-200 bg-white p-0.5 text-[11px]"
              role="tablist"
              aria-label="Vista de líneas"
            >
              <button
                type="button"
                role="tab"
                aria-selected={vistaLineas === 'lista'}
                onClick={() => toggleVistaLineas('lista')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-medium transition',
                  vistaLineas === 'lista'
                    ? 'bg-brand-cyan text-white shadow-sm'
                    : 'text-brand-muted hover:text-brand-ink',
                )}
              >
                <List size={12} /> Lista
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={vistaLineas === 'timeline'}
                onClick={() => toggleVistaLineas('timeline')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-medium transition',
                  vistaLineas === 'timeline'
                    ? 'bg-brand-cyan text-white shadow-sm'
                    : 'text-brand-muted hover:text-brand-ink',
                )}
              >
                <GitBranch size={12} /> Timeline
              </button>
            </div>
          </div>

          {lineasFiltradas.length === 0 ? (
            <EmptyState
              icon={<ListChecks />}
              title="Sin líneas todavía"
              hint='Agregá la primera línea con el botón "Agregar línea" del header.'
            />
          ) : vistaLineas === 'timeline' ? (
            <LineasTimeline
              lineas={lineasFiltradas}
              categoriaConfigMap={categoriaConfigMap}
            />
          ) : (
            <ol className="space-y-3">
              {lineasFiltradas.map((l) => (
                <li key={l.id}>
                  <LineaTrackingCard
                    linea={l}
                    categoriaConfig={categoriaConfigMap.get(l.categoria)}
                    onEdited={() => void load()}
                  />
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {tab === 'documentacion' && (
        <section className="space-y-3">
          {adjuntosTodos.length === 0 ? (
            <EmptyState
              icon={<Paperclip />}
              title="Sin adjuntos"
              hint="Los archivos cargados como adjuntos de cualquier línea aparecen acá."
            />
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {adjuntosTodos.map((a, i) => (
                <li key={i}>
                  {/* E-GG-126: los adjuntos de gestor-uploads viven en bucket
                      privado -> firmar on-click (los ya-firmados pasan tal cual) */}
                  <button
                    type="button"
                    onClick={() => void abrirArchivoProtegido(a.url)}
                    title={`Descargar ${a.nombre}`}
                    className="flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-left transition hover:border-slate-300 hover:shadow-sm"
                  >
                    <span className="grid h-10 w-10 place-items-center rounded-lg bg-slate-100">
                      <FileText className="h-5 w-5 text-slate-500" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-800">
                        {a.nombre}
                      </p>
                      <p className="truncate text-xs text-slate-500">
                        {a.categoria} · {formatDateShort(a.fecha)}
                      </p>
                    </div>
                    {/* Badge del origen para que gerencia sepa de dónde vino el
                        archivo (DGG-41 + E-GG-90). */}
                    {(a.origen === 'pedido_doc' || a.origen === 'cliente') && (
                      <span
                        className="shrink-0 rounded-full bg-brand-cyan-pale/40 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-brand-cyan"
                        title="Documento aportado por el cliente"
                      >
                        Cliente
                      </span>
                    )}
                    {a.origen === 'derivacion' && (
                      <span
                        className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-700"
                        title="Reenviado a la gestoría al derivar"
                      >
                        A gestoría
                      </span>
                    )}
                    {/* DGG-290: ¿el cliente ve este adjunto? (sólo los de línea) */}
                    {a.origen === 'linea' && (
                      <span
                        className={cn(
                          'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider',
                          a.visibleCliente
                            ? 'bg-cyan-50 text-cyan-700'
                            : 'bg-slate-100 text-slate-500',
                        )}
                        title={a.visibleCliente
                          ? 'El cliente ve y descarga este archivo desde su Portal'
                          : 'Archivo interno: el cliente no lo ve'}
                      >
                        {a.visibleCliente ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                        {a.visibleCliente ? 'Visible' : 'Interno'}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === 'recurrencia' && data.administracion && data.servicio && (
        <RecurrenciaList
          administracionId={data.administracion.id}
          servicioCodigo={data.servicio.codigo}
          trackingActualId={data.id}
        />
      )}

      {tab === 'config' && isStaff && (
        <section className="space-y-6">
          <EstadosConfigManager
            servicioId={data.servicio_id}
            estados={data.estados_disponibles}
            onChange={() => void load()}
          />
          <CategoriasConfigManager
            servicioId={data.servicio_id}
            categorias={data.categorias_disponibles}
            onChange={() => void load()}
          />
        </section>
      )}

      <AgregarLineaDrawer
        open={drawerOpen}
        onClose={() => {
          setDrawerOpen(false);
          // DGG-163 · si el editor se abrió como el "aviso" del otorgamiento, al
          // cerrarlo (haya guardado o no) seguimos con cerrar + programar.
          if (pendingCerrarProgram) {
            setPendingCerrarProgram(false);
            setAvisoSugerido(null);
            void ofrecerCerrarYProgramar();
          }
        }}
        trackingId={data.id}
        categorias={data.categorias_disponibles}
        permiteCambiarEstado={isStaff}
        onSaved={() => void load()}
        initialDescripcion={avisoSugerido ?? undefined}
        initialVisibleCliente={avisoSugerido ? true : undefined}
        initialCategoria={avisoSugerido ? 'aprobacion' : undefined}
      />

      {/* DGG-135 · aviso a la gestoría con mensaje + adjuntos opcionales */}
      {avisarGestoriaOpen && derivacion && (
        <AvisarGestoriaModal
          open
          onClose={() => setAvisarGestoriaOpen(false)}
          tramiteId={data.id}
          solicitudId={derivacion.solicitud_id}
          destinatarioEmail={derivacion.destinatario_email}
          onDone={() => void load()}
        />
      )}

      {/* DGG-133 · insistencia al cliente + preview del último mail */}
      {insistirOpen && (
        <InsistirClienteModal
          open
          onClose={() => setInsistirOpen(false)}
          tramiteId={data.id}
          tramiteTitulo={data.servicio?.nombre ?? data.titulo}
          onDone={() => void load()}
        />
      )}
      <EmailPreviewModal
        open={previewEnvioId !== null}
        envioId={previewEnvioId}
        onClose={() => setPreviewEnvioId(null)}
      />

      {/* DEEP-1 · Drawer de edición de metadata del trámite. Recarga el detalle
          al guardar para que el header refleje el cambio inmediatamente. */}
      <TrackingMetadataDrawer
        open={editMetaOpen}
        tracking={data}
        onClose={() => setEditMetaOpen(false)}
        onSaved={() => {
          setEditMetaOpen(false);
          void load();
        }}
      />

      <CerrarTramiteDialog
        open={cerrarOpen}
        onClose={() => setCerrarOpen(false)}
        tramiteId={data.id}
        categoria={data.categoria as import('@/services/api/tramites').TramiteCategoria}
        onCerrado={handleCerradoOk}
      />

      {/* DGG-42 · Reabrir trámite cerrado con motivo + opt-in para
          notificar al cliente. */}
      <ReabrirTramiteDialog
        open={reabrirOpen}
        onClose={() => setReabrirOpen(false)}
        tramiteId={data.id}
        tramiteTitulo={data.titulo}
        motivoCierreOriginal={(data as { motivo_cierre?: string | null }).motivo_cierre ?? null}
        onReabierto={() => { void load(); }}
      />

      <ProgramarVencimientoModal
        open={programarOpen}
        onClose={() => {
          setProgramarOpen(false);
          setEditandoCronograma(false);
        }}
        trackingId={data.id}
        trackingTitulo={data.titulo}
        // FIX-V4 · precalcular fecha sugerida desde vigencia_meses del servicio.
        periodoSugeridoDias={
          data.servicio?.vigencia_meses != null
            ? Math.round(data.servicio.vigencia_meses * 30.4375)
            : undefined
        }
        onProgramado={() => void load()}
        // 2.G · si estamos editando, precargamos el vencimiento ligado.
        vencimientoExistente={
          editandoCronograma && data.vencimiento_ligado
            ? {
                id: data.vencimiento_ligado.id,
                fecha_vencimiento: data.vencimiento_ligado.fecha_vencimiento,
                alarmas_offsets: data.vencimiento_ligado.alarmas_offsets,
                notificar_cliente: data.vencimiento_ligado.notificar_cliente,
              }
            : null
        }
      />

      {/* DGG-159 · asistente de vencimientos RPAC (renovación + DDJJ + curso).
          DGG-161 · pre-llenado con las fechas del otorgamiento recién cargado. */}
      <ProgramarVencimientosRpacModal
        open={programarRpacOpen}
        onClose={() => { setProgramarRpacOpen(false); setOtorgPrefill(null); }}
        trackingId={data.id}
        trackingTitulo={data.titulo}
        fechaMatriculacionInicial={otorgPrefill?.matriculacion || undefined}
        fechaVencimientoInicial={otorgPrefill?.vencimiento || undefined}
        administracionId={data.administracion_id}
        onProgramado={() => { void load(); setOtorgPrefill(null); }}
      />

      {/* DGG-161 · carga manual del otorgamiento (matrícula/legajo/emisión/vencimiento). */}
      {(data.categoria === 'matricula' || data.categoria === 'renovacion') && (
        <CargarOtorgamientoModal
          open={cargarOtorgOpen}
          onClose={() => setCargarOtorgOpen(false)}
          trackingId={data.id}
          categoria={data.categoria as 'matricula' | 'renovacion'}
          trackingTitulo={data.titulo}
          fichaMatricula={data.administracion?.matricula_rpac ?? null}
          fichaLegajo={data.administracion?.legajo_rpac ?? null}
          onCargado={handleOtorgamientoCargado}
        />
      )}

      {/* DGG-243 · cargar credenciales del Portal de DDJJ (carril de gerencia). */}
      {data.administracion_id && (
        <CargarCredencialDdjjModal
          open={cargarCredDdjjOpen}
          onClose={() => setCargarCredDdjjOpen(false)}
          administracionId={data.administracion_id}
          trackingTitulo={data.titulo}
          onGuardado={() => { void load(); }}
        />
      )}

      {/* DGG-142 E6 · modal TRAMIX con el legajo de la ficha del cliente. */}
      <TramixConsultaModal
        open={tramixOpen}
        onClose={() => setTramixOpen(false)}
        legajoInicial={data.administracion?.legajo_rpac ?? ''}
      />

      {/* 2.B · modal "Compartir externo" — genera token, copia URL, envía mail. */}
      <CompartirExternoModal
        open={compartirOpen}
        onClose={() => setCompartirOpen(false)}
        trackingId={data.id}
        trackingTitulo={data.titulo}
        emailSugerido={data.administracion?.email ?? data.solicitante_email ?? ''}
        onGenerado={() => void load()}
      />

      {/* JL 2 · obs 1 · atajo "Generar comprobante" desde el trámite pendiente. */}
      <GenerarComprobanteTramiteModal
        open={genCompOpen}
        tramiteId={data.id}
        tramiteCodigo={data.codigo}
        administracionId={data.administracion_id}
        consorcioId={data.consorcio_id}
        servicioNombre={data.servicio?.nombre ?? data.titulo}
        servicioPrecioBase={data.servicio?.precio_base ?? null}
        receptorNombre={data.administracion?.nombre ?? data.solicitante_nombre ?? '—'}
        esDDJJ={data.categoria === 'dj'}
        solicitudVinculada={solicitudVinculada}
        onClose={() => setGenCompOpen(false)}
        onGenerado={() => {
          setGenCompOpen(false);
          void load();
        }}
      />

      {/* DGG-275 F3 · wizard de facturación DDJJ (único a la admin o por consorcio). */}
      {data.administracion_id && (
        <WizardCierreDdjj
          open={ddjjWizardOpen}
          onClose={() => setDdjjWizardOpen(false)}
          tramiteId={data.id}
          administracionId={data.administracion_id}
          servicioId={data.servicio_id}
          servicioNombre={data.servicio?.nombre ?? data.titulo}
          periodo={data.periodo}
          onGenerado={() => {
            setDdjjWizardOpen(false);
            void load();
          }}
        />
      )}

      {/* J1 · Tour secundario Trámites (1 paso) — primer visit. */}
      <OnboardingTour
        open={tramitesTourOpen}
        steps={STEPS_TRAMITES}
        onClose={() => {
          setTramitesTourOpen(false);
          markTramitesTourSeen();
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2.B · CompartirExternoModal
// ---------------------------------------------------------------------------
function CompartirExternoModal({
  open,
  onClose,
  trackingId,
  trackingTitulo,
  emailSugerido,
  onGenerado,
}: {
  open: boolean;
  onClose: () => void;
  trackingId: string;
  trackingTitulo: string;
  emailSugerido: string;
  onGenerado?: () => void;
}) {
  const [email, setEmail] = useState(emailSugerido);
  const [dias, setDias] = useState(String(DIAS_VALIDEZ_ENLACE_EXTERNO));
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  // Si cambia la sugerencia (al abrir con datos frescos), reseteamos.
  useEffect(() => {
    if (open) {
      setEmail(emailSugerido);
      setLink(null);
    }
  }, [open, emailSugerido]);

  async function handleGenerar() {
    if (!email.trim()) {
      toast.error('Necesitamos un email para compartir');
      return;
    }
    // §6 DGG-139: sin <form>, la validación nativa de type="email" no corre;
    // el 22023 del RPC se humaniza como "fuera de rango" y confunde.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      toast.error('El email del destinatario no parece válido');
      return;
    }
    setBusy(true);
    // DGG-139: el RPC genera el token Y encola el mail al destinatario — el
    // "lo recibe por mail" que promete el modal ahora es real.
    const res = await compartirAccesoTramite({
      tramiteId: trackingId,
      email: email.trim(),
      dias: Math.max(1, Math.min(60, parseInt(dias, 10) || DIAS_VALIDEZ_ENLACE_EXTERNO)),
      observaciones: `Tracking: ${trackingTitulo}`,
    });
    setBusy(false);
    if (!res.ok) {
      toast.error('No pudimos generar el acceso', { description: humanizeError(res.error) });
      return;
    }
    setLink(res.data.url);
    onGenerado?.(); // 5.C · refresca la lista de accesos del tracking.
    // Copia automática al portapapeles para acortar el flujo.
    try {
      await navigator.clipboard.writeText(res.data.url);
      toast.success('Link copiado y enviado', {
        description: `Le mandamos el mail con el acceso a ${email.trim()}.`,
      });
    } catch {
      toast.success('Acceso generado y enviado por mail', {
        description: 'Copialo manualmente si no se copió solo.',
      });
    }
  }

  async function handleCopiar() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Link copiado');
    } catch {
      toast.error('No pudimos copiar — copialo a mano');
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Compartir con el cliente"
      kicker="Acceso externo sin login"
      width={520}
    >
      <div className="space-y-4">
        <p className="text-sm text-brand-muted">
          Generamos un link de acceso seguro al tracking, válido por el
          período que elijas. El destinatario lo recibe por mail y también
          podés copiarlo y pegarlo donde quieras.
        </p>
        <Field label="Email del destinatario" required>
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="cliente@ejemplo.com"
          />
        </Field>
        <Field label="Vigencia">
          <Select value={dias} onChange={(e) => setDias(e.target.value)}>
            <option value="7">7 días</option>
            <option value="14">14 días</option>
            <option value="20">20 días (recomendado)</option>
            <option value="30">30 días</option>
            <option value="60">60 días</option>
          </Select>
          {/* DGG-138: la política de renovación aplica a todo acceso externo. */}
          <p className="mt-1 text-[11px] text-slate-400">
            La vigencia se renueva sola con cada visita del destinatario; podés revocar el enlace cuando quieras.
          </p>
        </Field>

        {link && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-xs">
            <p className="mb-2 font-semibold text-emerald-800">
              <Link2 size={12} className="mr-1 inline" /> Link generado
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate rounded bg-white px-2 py-1 font-mono text-[11px] text-brand-ink">
                {link}
              </code>
              <button
                type="button"
                onClick={handleCopiar}
                className="rounded-md border border-emerald-300 bg-white p-1.5 text-emerald-700 transition hover:bg-emerald-100"
                title="Copiar"
                aria-label="Copiar link"
              >
                <Copy size={13} />
              </button>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {link ? 'Cerrar' : 'Cancelar'}
          </Button>
          {!link && (
            <Button onClick={handleGenerar} loading={busy} disabled={busy}>
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Share2 size={14} />}
              Generar y compartir
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 5.C · Panel "Accesos compartidos" con tracking de aperturas.
// ---------------------------------------------------------------------------
function tiempoRelativoCorto(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const h = (Date.now() - d.getTime()) / 3_600_000;
  if (h < 1) return 'hace minutos';
  if (h < 24) return `hace ${Math.round(h)} h`;
  const dias = h / 24;
  if (dias < 7) return `hace ${Math.round(dias)} d`;
  return d.toLocaleDateString('es-AR', { day: '2-digit', month: 'short' });
}

function AccesosCompartidosPanel({
  accesos,
}: {
  accesos: AccesoConAperturas[];
}) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:col-span-2">
      <h2 className="mb-3 inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-brand-muted">
        <Share2 className="h-4 w-4 text-brand-cyan" /> Accesos compartidos
      </h2>
      <ul className="space-y-2">
        {accesos.map((a) => {
          const vencido = new Date(a.vence_at).getTime() < Date.now();
          const revocado = !!a.revocado_at;
          const visto = a.total_aperturas > 0;
          return (
            <li
              key={a.token}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-sm"
            >
              <div className="min-w-0">
                <p className="truncate font-medium text-brand-ink">
                  {a.email_destinatario}
                </p>
                <p className="text-xs text-brand-muted">
                  {revocado
                    ? 'Revocado'
                    : vencido
                      ? 'Vencido'
                      : `Vigente hasta ${new Date(a.vence_at).toLocaleDateString('es-AR', { day: '2-digit', month: 'short' })}`}
                </p>
              </div>
              {/* 5.C · badge "Visto N veces · última hace …" */}
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium',
                  visto
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 bg-white text-brand-muted',
                )}
                title={
                  a.ultima_apertura
                    ? `Última apertura: ${new Date(a.ultima_apertura).toLocaleString('es-AR')}`
                    : 'Sin aperturas registradas'
                }
              >
                {visto ? <Eye size={12} /> : <EyeOff size={12} />}
                {visto
                  ? `Visto ${a.total_aperturas} ${a.total_aperturas === 1 ? 'vez' : 'veces'} · ${tiempoRelativoCorto(a.ultima_apertura)}`
                  : 'Sin abrir'}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 2.D · Barra de SLA. Verde <50%, ámbar 50-90%, rojo >90% o atrasado.
// ---------------------------------------------------------------------------
function SlaBar({ diasAbiertos, slaDias }: { diasAbiertos: number; slaDias: number }) {
  const ratio = slaDias > 0 ? diasAbiertos / slaDias : 0;
  const pct = Math.min(100, Math.round(ratio * 100));
  const atrasado = diasAbiertos > slaDias;
  const tone =
    atrasado || ratio > 0.9
      ? { bar: 'bg-red-500', text: 'text-red-700', track: 'bg-red-100' }
      : ratio >= 0.5
        ? { bar: 'bg-amber-500', text: 'text-amber-700', track: 'bg-amber-100' }
        : { bar: 'bg-emerald-500', text: 'text-emerald-700', track: 'bg-emerald-100' };
  return (
    <div className="relative mt-4 rounded-2xl border border-slate-200/80 bg-white/80 p-4 shadow-sm">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-brand-muted">
          <Timer className="h-3.5 w-3.5" /> SLA del servicio
        </span>
        <span className={cn('text-sm font-semibold', tone.text)}>
          {atrasado
            ? `Atrasado (+${diasAbiertos - slaDias} d)`
            : `Día ${diasAbiertos} / SLA ${slaDias}`}
        </span>
      </div>
      <div className={cn('h-2 w-full overflow-hidden rounded-full', tone.track)}>
        <div
          className={cn('h-full rounded-full transition-all duration-500', tone.bar)}
          style={{ width: `${atrasado ? 100 : pct}%` }}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2.G · Panel "Próximas alarmas" — fechas calculadas del vencimiento ligado.
// ---------------------------------------------------------------------------
function ProximasAlarmasPanel({
  venc,
  onEditar,
}: {
  venc: TrackingVencimientoLigado;
  onEditar: () => void;
}) {
  const base = new Date(venc.fecha_vencimiento + 'T09:00:00');
  const alarmas = [...(venc.alarmas_offsets ?? [])]
    .sort((a, b) => b - a)
    .map((offset) => {
      const d = new Date(base);
      d.setDate(d.getDate() - offset);
      return { offset, fecha: d, pasada: d.getTime() < Date.now() };
    });
  const fmt = (d: Date) =>
    d.toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: 'numeric' });
  const offsetLabel = (o: number) =>
    o === 0 ? 'el día' : o === 1 ? '1 día antes' : `${o} días antes`;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:col-span-2">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-brand-muted">
          <CalendarClock className="h-4 w-4 text-brand-cyan" /> Próximas alarmas
        </h2>
        <Button variant="ghost" onClick={onEditar} title="Editar cronograma de alarmas">
          <Pencil className="h-3.5 w-3.5" /> Editar cronograma
        </Button>
      </div>
      <p className="mb-3 text-xs text-brand-muted">
        Vence el{' '}
        <span className="font-medium text-brand-ink">{fmt(base)}</span>
        {venc.notificar_cliente
          ? ' · cada alarma avisa al equipo y al cliente.'
          : ' · cada alarma avisa al equipo.'}
      </p>
      {alarmas.length === 0 ? (
        <p className="text-sm text-brand-muted">Sin alarmas configuradas.</p>
      ) : (
        <ul className="space-y-1.5 text-sm">
          {alarmas.map((a) => (
            <li
              key={a.offset}
              className={cn(
                'flex items-center gap-2',
                a.pasada ? 'text-brand-muted line-through' : 'text-brand-ink',
              )}
            >
              <span
                className={cn(
                  'inline-block h-1.5 w-1.5 rounded-full',
                  a.pasada ? 'bg-slate-300' : 'bg-brand-cyan',
                )}
              />
              {fmt(a.fecha)} · {offsetLabel(a.offset)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Helpers locales
// ---------------------------------------------------------------------------
function KpiTile({
  label,
  value,
  icon,
}: {
  label: string;
  value: number;
  icon: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white/80 p-4 shadow-sm">
      <span className="grid h-10 w-10 place-items-center rounded-xl bg-cyan-50 text-cyan-600">
        {icon}
      </span>
      <div>
        <p className="text-xs uppercase tracking-wide text-brand-muted">{label}</p>
        <p className="text-2xl font-semibold text-brand-ink">
          <AnimatedNumber value={value} />
        </p>
      </div>
    </div>
  );
}

// DGG-290 · Banner-guía del procedimiento DDJJ. Muestra en qué paso va la
// secuencia (adjuntar acuse → facturar → comunicar) y cuál es el próximo paso,
// para que gerencia no tenga que recordar el orden ni "presumir una lógica que
// no es" (pedido de Pablo: minimizar la confusión de JL con señales claras).
function DdjjGuiaStepper({
  estado,
  avisosOn,
  className,
}: {
  estado: DdjjEstado;
  avisosOn: boolean;
  className?: string;
}) {
  // DGG-291 (E-GG-361): el paso "Acuse adjunto" refleja el acuse REAL
  // (`tiene_acuse`), igual que el gate del botón y el guard del backend.
  const acuseOk = !!estado.tiene_acuse;
  const docsCount = estado.docs_visibles ?? 0;
  const factOk = (estado.comprobantes ?? 0) >= 1;
  const comOk = !!estado.comunicado_at;
  const pasos = [
    {
      n: 1,
      label: 'Acuse adjunto',
      icon: <FileText className="h-4 w-4" />,
      done: acuseOk,
      sub: acuseOk
        ? 'Acuse de presentación visible al cliente'
        : docsCount >= 1
          ? `Hay ${docsCount} doc. visible${docsCount === 1 ? '' : 's'}, pero falta el acuse de presentación`
          : 'Adjuntá el acuse (visible al cliente)',
    },
    {
      n: 2,
      label: 'Facturada',
      icon: <Receipt className="h-4 w-4" />,
      done: factOk,
      sub: factOk
        ? `${estado.comprobantes} comprob. · ${estado.importe_total_fmt ?? ''}`.trim()
        : 'Emití el o los comprobantes',
    },
    {
      n: 3,
      label: 'Comunicada',
      icon: <Send className="h-4 w-4" />,
      done: comOk,
      sub: comOk
        ? `el ${formatDateShort(estado.comunicado_at!)}`
        : avisosOn
          ? 'Avisale al cliente'
          : 'Avisos DDJJ desactivados',
    },
  ];
  const idxActual = pasos.findIndex((p) => !p.done); // -1 = todo hecho
  const proximo =
    comOk && !acuseOk
      ? 'Ojo: esta DDJJ ya fue comunicada al cliente pero NO tiene un acuse visible para él. Adjuntá el acuse (visible al cliente) para que pueda descargarlo, como le dijimos en el aviso.'
      : !acuseOk
      ? 'Próximo paso: adjuntá el acuse de presentación como una línea visible al cliente (botón «Agregar línea»). El cliente lo verá y podrá descargarlo desde su portal.'
      : !factOk
        ? 'Próximo paso: facturá la presentación con el botón «Facturar presentación» (un comprobante a la administración o uno por consorcio).'
        : !comOk
          ? avisosOn
            ? 'Próximo paso: avisale al cliente que su DDJJ fue presentada con el botón «Comunicar al cliente» (email + campanita + push).'
            : 'Próximo paso: los avisos de DDJJ al cliente están desactivados. Activalos en Configuración → DDJJ para poder comunicar la presentación.'
          : 'Todo listo: la DDJJ está presentada, facturada y comunicada al cliente.';

  return (
    <section
      className={cn(
        'relative overflow-hidden gg-chamfer border border-brand-cyan/20 bg-brand-cyan-pale/20 p-4 sm:p-5',
        className,
      )}
      aria-label="Procedimiento de la declaración jurada"
    >
      <p className="mb-3 flex items-center gap-1.5 font-display text-[11px] uppercase tracking-wider text-brand-cyan">
        <Landmark className="h-3.5 w-3.5" /> Procedimiento DDJJ
      </p>
      <ol className="flex flex-col gap-3 sm:flex-row sm:items-stretch sm:gap-0">
        {pasos.map((p, i) => {
          const esActual = i === idxActual;
          return (
            <li key={p.n} className="flex flex-1 items-start gap-3 sm:flex-col sm:items-center sm:text-center">
              <span
                className={cn(
                  'grid h-9 w-9 shrink-0 place-items-center rounded-full ring-1',
                  p.done
                    ? 'bg-emerald-100 text-emerald-700 ring-emerald-300'
                    : esActual
                      ? 'bg-brand-cyan text-white ring-brand-cyan'
                      : 'bg-white text-slate-400 ring-slate-300',
                )}
              >
                {p.done ? <CheckCircle2 className="h-4 w-4" /> : p.icon}
              </span>
              <div className="min-w-0 sm:mt-0.5">
                <p
                  className={cn(
                    'font-display text-xs uppercase tracking-wide',
                    p.done ? 'text-emerald-700' : esActual ? 'text-brand-ink' : 'text-slate-400',
                  )}
                >
                  {p.n}. {p.label}
                </p>
                <p className="text-[11px] text-brand-muted">{p.sub}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <p className="mt-3 border-t border-brand-cyan/15 pt-2.5 text-xs text-brand-ink/80">
        {proximo}
      </p>
    </section>
  );
}

function Panel({
  title,
  children,
  className,
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        'rounded-2xl border border-slate-200 bg-white p-5 shadow-sm',
        className,
      )}
    >
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-brand-muted">
        {title}
      </h2>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function Dl({ label, value }: { label: string; value: string }) {
  // Auditoría §6 E-GG-126: la prop `link` (<a href> directo) se eliminó — su
  // único consumidor (documento final) migró a firma on-click vía
  // abrirArchivoProtegido; un <a> directo sobre bucket privado daría 400.
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="text-brand-muted">{label}</span>
      <span className="truncate font-medium text-brand-ink">{value}</span>
    </div>
  );
}

function EmptyState({
  icon,
  title,
  hint,
}: {
  icon: React.ReactNode;
  title: string;
  hint: string;
}) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/50 p-10 text-center">
      <span className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-full bg-white text-slate-400 shadow-sm">
        {icon}
      </span>
      <h3 className="text-base font-semibold text-slate-700">{title}</h3>
      <p className="mt-1 text-sm text-slate-500">{hint}</p>
    </div>
  );
}
