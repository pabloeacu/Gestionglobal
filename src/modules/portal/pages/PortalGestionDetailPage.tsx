// ============================================================================
// PortalGestionDetailPage · Bloque H / obs 12
//
// El detalle de cada trámite (avances + tracking) ahora vive en una pantalla
// propia en vez de un modal. El modal cortaba contenido con el header y se
// veía apretado. La pantalla nueva usa el layout normal del portal:
// scroll natural, ancho cómodo, navegación back atrás.
// ============================================================================
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  FileText,
  Clock,
  CheckCircle2,
  AlertCircle,
  CircleDot,
  XCircle,
  ArrowRight,
  Calendar,
  Tag,
  FileCheck2,
} from 'lucide-react';
import { toast } from '@/lib/toast';
import { abrirArchivoProtegido } from '@/lib/storageUrls';
import { PedidosDocPanel } from '@/components/common/PedidosDocPanel';
import {
  fetchClienteTramites,
  fetchClienteTrackingLineas,
  marcarTrackingAvanceLeido,
  esTramiteDdjj,
  type ClienteTramite,
  type ClienteTrackingLinea,
} from '@/services/api/portal-dashboard';

// Mismo diccionario que PortalGestionesPage. Mantenido sincronizado a propósito
// para no acoplar pantallas pero mostrar el mismo lenguaje visual.
type Tone = 'cyan' | 'amber' | 'emerald' | 'rose' | 'slate';
const TONES: Record<Tone, string> = {
  cyan: 'bg-brand-cyan-pale/60 text-brand-cyan',
  amber: 'bg-amber-50 text-amber-700',
  emerald: 'bg-emerald-50 text-emerald-700',
  rose: 'bg-rose-50 text-rose-700',
  slate: 'bg-slate-100 text-slate-600',
};
const TONE_BADGE: Record<Tone, string> = {
  cyan: 'bg-brand-cyan-pale text-brand-cyan ring-1 ring-inset ring-brand-cyan/30',
  amber: 'bg-amber-100 text-amber-800 ring-1 ring-inset ring-amber-300',
  emerald: 'bg-emerald-100 text-emerald-800 ring-1 ring-inset ring-emerald-300',
  rose: 'bg-rose-100 text-rose-800 ring-1 ring-inset ring-rose-300',
  slate: 'bg-slate-100 text-slate-700 ring-1 ring-inset ring-slate-300',
};
const ESTADOS: Record<string, { label: string; tone: Tone; icon: typeof FileText }> = {
  abierto:           { label: 'Abierto', tone: 'cyan', icon: CircleDot },
  en_progreso:       { label: 'En curso', tone: 'cyan', icon: ArrowRight },
  esperando_cliente: { label: 'Tu acción', tone: 'amber', icon: AlertCircle },
  resuelto:          { label: 'Resuelto', tone: 'emerald', icon: CheckCircle2 },
  cerrado:           { label: 'Cerrado', tone: 'slate', icon: CheckCircle2 },
  cancelado:         { label: 'Cancelado', tone: 'rose', icon: XCircle },
};

export function PortalGestionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation() as { state: { tramite?: ClienteTramite } | null };
  const passedTramite = location.state?.tramite;

  const [tramite, setTramite] = useState<ClienteTramite | null>(passedTramite ?? null);
  const [lineas, setLineas] = useState<ClienteTrackingLinea[]>([]);
  const [loadingLineas, setLoadingLineas] = useState(true);
  const [loadingTramite, setLoadingTramite] = useState(!passedTramite);

  // Si no llegamos con state (entrada directa por URL o reload), reconstruimos
  // el tramite buscando entre los del cliente. Es la fuente que usa la lista.
  useEffect(() => {
    if (!id || tramite) return;
    let cancel = false;
    void fetchClienteTramites(false).then((res) => {
      if (cancel) return;
      setLoadingTramite(false);
      if (!res.ok) {
        toast.error('No pudimos cargar el detalle del trámite');
        navigate('/portal/gestiones');
        return;
      }
      const t = res.data.find((x) => x.id === id) ?? null;
      if (!t) {
        toast.error('No encontramos este trámite');
        navigate('/portal/gestiones');
        return;
      }
      setTramite(t);
    });
    return () => {
      cancel = true;
    };
  }, [id, tramite, navigate]);

  useEffect(() => {
    if (!id) return;
    let cancel = false;
    setLoadingLineas(true);
    void fetchClienteTrackingLineas(id).then((data) => {
      if (cancel) return;
      setLineas(data);
      setLoadingLineas(false);
      // Marcar todos los avances como leídos (igual que el modal hacía)
      void marcarTrackingAvanceLeido(id);
    });
    return () => {
      cancel = true;
    };
  }, [id]);

  if (loadingTramite || !tramite) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <div className="h-8 w-40 animate-pulse rounded bg-slate-100" />
        <div className="h-40 animate-pulse rounded-2xl bg-slate-100" />
      </div>
    );
  }

  const estadoInfo = ESTADOS[tramite.estado] ?? {
    label: tramite.estado,
    tone: 'slate' as const,
    icon: FileText,
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Link
        to="/portal/gestiones"
        className="inline-flex items-center gap-1.5 text-sm text-brand-muted transition hover:text-brand-ink"
      >
        <ArrowLeft size={14} /> Mis gestiones
      </Link>

      {/* Header del tramite */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex items-center gap-3">
          <span className={`grid h-12 w-12 place-items-center rounded-2xl ${TONES[estadoInfo.tone]}`}>
            <estadoInfo.icon size={20} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="kicker text-brand-cyan">GESTIÓN · {tramite.codigo}</p>
            <h1 className="mt-1 font-display text-xl font-bold leading-tight text-brand-ink sm:text-2xl">
              {tramite.titulo}
            </h1>
          </div>
          <span
            className={`shrink-0 inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${TONE_BADGE[estadoInfo.tone]}`}
          >
            {estadoInfo.label}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <DataChip icon={Tag} label="Categoría" value={labelCategoria(tramite.categoria)} />
          <DataChip icon={CircleDot} label="Prioridad" value={capitalize(tramite.prioridad)} />
          <DataChip icon={Calendar} label="Iniciado" value={formatFechaCorta(tramite.created_at)} />
          <DataChip icon={Clock} label="Actividad" value={formatActividad(tramite.horas_desde_actividad)} />
        </div>
      </section>

      {/* DGG-246 obs 7 (doc JL): si la gestión es una DDJJ, enlace de referencia
          a la sección "Declaraciones Juradas" (vencimiento + credenciales del
          Portal de DDJJ que gerencia publica). Antes no había ninguna referencia
          desde Mis Gestiones hacia esa sección. Enlace genérico: /portal/ddjj ya
          resuelve los 3 estados por administración (no muestra credenciales de
          otra gestión). */}
      {esTramiteDdjj(tramite) && (
        <Link
          to="/portal/ddjj"
          className="group flex items-center gap-3 rounded-2xl border border-brand-cyan/30 bg-brand-cyan-pale/30 p-4 transition hover:border-brand-cyan hover:bg-brand-cyan-pale/50"
        >
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-cyan/10 text-brand-cyan">
            <FileCheck2 size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-brand-ink">Tu acceso y datos de DDJJ</p>
            <p className="text-xs text-brand-muted">
              Esta gestión es tu Declaración Jurada anual. Entrá a la sección Declaraciones
              Juradas para ver tu vencimiento y tus credenciales del Portal de DDJJ.
            </p>
          </div>
          <ArrowRight size={16} className="shrink-0 text-brand-cyan transition group-hover:translate-x-0.5" />
        </Link>
      )}

      {/* N2 · Pedidos de documentación al cliente (banner amber con upload por item) */}
      <PedidosDocPanel
        tramiteId={tramite.id}
        variant="cliente"
        tramiteLabel={tramite.codigo ?? undefined}
      />

      {/* Timeline de avances */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <h2 className="font-display text-base font-bold text-brand-ink">Avances</h2>
        <p className="mt-0.5 text-xs text-brand-muted">
          Cada actualización de tu gestión, en orden cronológico.
        </p>

        {loadingLineas ? (
          <div className="mt-5 space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-20 animate-pulse rounded-2xl bg-slate-100" />
            ))}
          </div>
        ) : lineas.length === 0 ? (
          <div className="mt-5 rounded-2xl border border-dashed border-slate-200 bg-slate-50/40 p-6 text-center">
            <Clock size={20} className="mx-auto text-slate-400" />
            <p className="mt-2 text-sm font-semibold text-brand-ink">Todavía no hay avances</p>
            <p className="mt-1 text-xs text-brand-muted">
              Cuando el equipo registre una novedad visible para vos, aparecerá acá.
            </p>
          </div>
        ) : (
          <ol className="mt-5 space-y-0">
            {lineas.map((linea, idx) => (
              <TimelineItem
                key={linea.id}
                linea={linea}
                isLast={idx === lineas.length - 1}
                isFirst={idx === 0}
              />
            ))}
          </ol>
        )}
      </section>

      {/* Contacto */}
      <section className="rounded-2xl border border-slate-200 bg-slate-50/40 px-5 py-4 text-xs text-brand-muted sm:px-6">
        ¿Necesitás aclarar algo? Escribinos a{' '}
        <a href="mailto:contacto@gestionglobal.ar" className="font-semibold text-brand-cyan">
          contacto@gestionglobal.ar
        </a>{' '}
        citando el código <span className="font-mono">{tramite.codigo}</span>.
      </section>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Helpers (duplicados intencionalmente del archivo de Gestiones para
// independencia de la pantalla — son funciones puras)
// ----------------------------------------------------------------------------
function DataChip({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof FileText;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-xl bg-slate-50 px-2.5 py-1.5">
      <p className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-brand-muted">
        <Icon size={10} /> {label}
      </p>
      <p className="mt-0.5 truncate font-medium text-brand-ink">{value}</p>
    </div>
  );
}

// Tono (dot + badge) según el color definido en tracking_categorias_config —
// lo trae la RPC en categoria_color. Antes el portal lo ignoraba y hardcodeaba
// el tono por slug; ahora cada categoría pinta su color (p.ej. 'cierre'→emerald,
// 'cierre_frustrado'→amber). Fallback a los casos viejos por slug → cyan.
const TONO_CYAN = { dot: 'bg-brand-cyan', bg: 'bg-brand-cyan-pale/40', text: 'text-brand-cyan' };
const TONO_EMERALD = { dot: 'bg-emerald-500', bg: 'bg-emerald-50', text: 'text-emerald-700' };
const TONO_ROSE = { dot: 'bg-rose-500', bg: 'bg-rose-50', text: 'text-rose-700' };
const TONO_BY_COLOR: Record<string, { dot: string; bg: string; text: string }> = {
  cyan: TONO_CYAN,
  emerald: TONO_EMERALD,
  red: TONO_ROSE,
  rose: TONO_ROSE,
  amber: { dot: 'bg-amber-500', bg: 'bg-amber-50', text: 'text-amber-700' },
  teal: { dot: 'bg-teal-500', bg: 'bg-teal-50', text: 'text-teal-700' },
  slate: { dot: 'bg-slate-400', bg: 'bg-slate-100', text: 'text-slate-600' },
};

function TimelineItem({
  linea,
  isLast,
  isFirst,
}: {
  linea: ClienteTrackingLinea;
  isLast: boolean;
  isFirst: boolean;
}) {
  const tone =
    TONO_BY_COLOR[linea.categoria_color ?? ''] ??
    (linea.categoria_slug === 'incidencia'
      ? TONO_ROSE
      : linea.categoria_slug === 'cobranza'
        ? TONO_EMERALD
        : TONO_CYAN);
  const categoriaLabel = linea.categoria_label || linea.categoria_slug;
  // DGG-290 · acuse de presentación de DDJJ: tratamiento premium (el acuse es el
  // deliverable que el cliente valora; se destaca la descarga y la fecha).
  const esAcuse = linea.categoria_slug === 'ddjj_presentacion';

  return (
    <li className="relative flex gap-4 pb-5">
      {!isLast && <span aria-hidden className="absolute left-[7px] top-3 h-full w-px bg-slate-200" />}
      <span aria-hidden className={`relative mt-1.5 inline-block h-4 w-4 rounded-full ring-4 ring-white ${tone.dot}`} />
      <div className="flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${tone.bg} ${tone.text}`}>
            {esAcuse && <FileCheck2 size={11} className="mr-1" />}
            {categoriaLabel}
          </span>
          {isFirst && (
            <span className="inline-flex items-center rounded-full bg-brand-cyan px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
              último
            </span>
          )}
          <span className="text-[11px] text-brand-muted">
            {esAcuse ? `Presentada el ${formatFechaLarga(linea.created_at)}` : formatFechaLarga(linea.created_at)}
          </span>
        </div>
        <p className="mt-1 text-sm text-brand-ink whitespace-pre-wrap">{linea.descripcion}</p>
        {Array.isArray(linea.archivos_urls) && linea.archivos_urls.length > 0 && (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {linea.archivos_urls.map((url, i) => {
              const name = nombreArchivo(url);
              return (
                <li key={i}>
                  {/* DGG-40 (José Luis): el cliente debe poder descargar
                      adjuntos del tracking desde su portal. `download` da
                      el nombre limpio en el filesystem; target=_blank
                      mantiene la pestaña abierta si el navegador prefiere
                      abrir inline (PDF nativo). */}
                  {/* E-GG-126: bucket privado -> firmar on-click */}
                  <button
                    type="button"
                    onClick={() => void abrirArchivoProtegido(url)}
                    title={esAcuse ? `Descargar acuse de presentación · ${name}` : `Descargar ${name}`}
                    className={
                      esAcuse
                        ? 'inline-flex items-center gap-1.5 rounded-md bg-brand-cyan px-2.5 py-1 text-xs font-semibold text-white hover:bg-brand-cyan/90'
                        : 'inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-brand-ink hover:bg-slate-200'
                    }
                  >
                    {esAcuse ? <FileCheck2 size={12} /> : <FileText size={11} />}
                    {esAcuse ? 'Descargar acuse de presentación' : name}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {esAcuse && (
          <p className="mt-1.5 text-[11px] text-brand-muted">
            Registrado por tu equipo de Gestión Global.
          </p>
        )}
      </div>
    </li>
  );
}

function nombreArchivo(url: string): string {
  try {
    const last = url.split('/').pop() ?? 'archivo';
    return decodeURIComponent(last).replace(/^\d+-[a-z0-9]+-/, '');
  } catch {
    return 'archivo';
  }
}

// DGG-246 obs 7 (doc JL): mismo diccionario que PortalGestionesPage — el detalle
// mostraba la categoría cruda ("dj" en vez de "Declaración jurada"). Fallback al
// replace de guiones para categorías no mapeadas.
function labelCategoria(s: string): string {
  const map: Record<string, string> = {
    matricula: 'Matrícula',
    dj: 'Declaración jurada',
    consulta_juridica: 'Consulta jurídica',
    renovacion: 'Renovación',
    curso: 'Curso',
    reclamo: 'Reclamo',
    otro: 'Otro',
  };
  return map[s] ?? s.replace(/_/g, ' ');
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatFechaCorta(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: 'short' });
  } catch {
    return iso;
  }
}

function formatFechaLarga(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('es-AR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatActividad(horas: number | null): string {
  if (horas === null) return 'sin actividad';
  if (horas < 1) return 'hace minutos';
  if (horas < 24) return `hace ${Math.round(horas)} h`;
  const dias = Math.round(horas / 24);
  return `hace ${dias} d`;
}
