import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from '@/lib/toast';
import { Plus, List as ListIcon, AlertTriangle, ArrowRight, GripVertical, Receipt, Copy } from 'lucide-react';
import { Button, SkeletonRow, RefreshIndicator } from '@/components/common';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { useSounds } from '@/contexts/SoundContext';
import { cn } from '@/lib/cn';
import { TramiteFormDrawer } from '../components/TramiteFormDrawer';
import { ProgramarVencimientoModal } from '@/modules/trackings/components/ProgramarVencimientoModal';
import { ProgramarVencimientosRpacModal } from '@/modules/trackings/components/ProgramarVencimientosRpacModal';
import { CerrarTramiteDialog } from '@/modules/trackings/components/CerrarTramiteDialog';
import { TramitesSegmentos, TramitesFilterBar } from '../components/TramitesFiltros';
import { useAvanzarTramite } from '../lib/useAvanzarTramite';
import {
  ACTIVE_ESTADOS,
  applyTramitesFilters,
  countSegments,
  servicioOptions,
  INITIAL_TRAMITES_FILTER,
  type TramitesFilterState,
  type SegmentKey,
} from '../components/tramitesFilter';
import {
  listTramites,
  computeSla,
  esServicioRpacMatricula,
  NEXT_ESTADO,
  TRAMITE_CATEGORIA_LABEL,
  TRAMITE_PRIORIDAD_LABEL,
  TRAMITE_ESTADO_LABEL,
  type TramiteListItem,
  type TramiteEstado,
  type TramiteCategoria,
  type TramitePrioridad,
} from '@/services/api/tramites';
import { humanizeError } from '@/lib/errors';

// Todas las columnas posibles. Con "Solo activos" ON se muestran las 4 activas;
// al apagar el switch aparecen también Cerrados y Cancelados.
const ALL_COLUMNS: { key: TramiteEstado; label: string; cls: string }[] = [
  { key: 'abierto', label: 'Abiertos', cls: 'border-blue-300/60 bg-blue-50/60' },
  { key: 'en_progreso', label: 'En progreso', cls: 'border-cyan-300/60 bg-cyan-50/60' },
  { key: 'esperando_cliente', label: 'Esperando cliente', cls: 'border-amber-300/60 bg-amber-50/60' },
  { key: 'resuelto', label: 'Resueltos', cls: 'border-emerald-300/60 bg-emerald-50/60' },
  { key: 'cerrado', label: 'Cerrados', cls: 'border-slate-300/60 bg-slate-50/60' },
  { key: 'cancelado', label: 'Cancelados', cls: 'border-red-300/60 bg-red-50/60' },
];

const PRIORIDAD_DOT: Record<TramitePrioridad, string> = {
  baja: 'bg-slate-300',
  normal: 'bg-blue-400',
  alta: 'bg-orange-400',
  urgente: 'bg-red-500',
};

export function TramitesKanbanPage() {
  const [universe, setUniverse] = useState<TramiteListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TramiteEstado | null>(null);
  const [f, setF] = useState<TramitesFilterState>(INITIAL_TRAMITES_FILTER);
  // DGG-142 E3 · trámite recién cerrado al que se le ofrece programar el
  // próximo vencimiento (montaje condicional: cada cierre abre un modal fresco).
  const [programarTramite, setProgramarTramite] = useState<TramiteListItem | null>(null);
  // DGG-159 · cierre de inscripción/renovación RPAC → asistente de vencimientos RPAC.
  const [programarRpacTramite, setProgramarRpacTramite] = useState<TramiteListItem | null>(null);
  // DGG-160 · trámite que se cierra por el diálogo de motivo (servicios que renuevan).
  const [cerrarTramite, setCerrarTramite] = useState<TramiteListItem | null>(null);
  const { play } = useSounds();

  function update(patch: Partial<TramitesFilterState>) {
    setF((prev) => ({ ...prev, ...patch }));
  }
  function clear() {
    setF(INITIAL_TRAMITES_FILTER);
  }
  function toggleSegment(key: SegmentKey) {
    setF((prev) => ({ ...prev, segment: prev.segment === key ? null : key }));
  }

  const firstLoadDoneRef = useRef(false);
  async function load() {
    if (firstLoadDoneRef.current) setRefreshing(true);
    else setLoading(true);
    const res = await listTramites({
      estados: f.soloActivos ? ACTIVE_ESTADOS : undefined,
      limit: 1000,
    });
    setLoading(false);
    setRefreshing(false);
    firstLoadDoneRef.current = true;
    if (!res.ok) {
      toast.error(`No pudimos cargar los trámites: ${humanizeError(res.error)}`);
      return;
    }
    setUniverse(res.data.rows);
    setTotal(res.data.total);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.soloActivos]);

  useRealtimeRefresh(['tramites'], () => void load(), 350);

  const columns = useMemo(
    () => (f.soloActivos ? ALL_COLUMNS.filter((c) => (ACTIVE_ESTADOS as TramiteEstado[]).includes(c.key)) : ALL_COLUMNS),
    [f.soloActivos],
  );
  const counts = useMemo(() => countSegments(universe), [universe]);
  const servicioOpts = useMemo(() => servicioOptions(universe), [universe]);
  const filtered = useMemo(() => applyTramitesFilters(universe, f), [universe, f]);

  const byEstado = useMemo(() => {
    const m = {} as Record<TramiteEstado, TramiteListItem[]>;
    for (const c of ALL_COLUMNS) m[c.key] = [];
    for (const r of filtered) {
      const e = r.estado as TramiteEstado;
      if (m[e]) m[e].push(r);
    }
    return m;
  }, [filtered]);

  // DGG-87 · mismo flujo que la lista (gate de cobranza + updateTramite + toasts).
  const mover = useAvanzarTramite({
    onOptimistic: (id, nuevoEstado) =>
      setUniverse((prev) => prev.map((r) => (r.id === id ? { ...r, estado: nuevoEstado } : r))),
    onError: () => void load(),
    play,
    // DGG-142 E3 · todo cierre ofrece "Programar próximo vencimiento". El hook
    // devuelve el mismo row que le pasamos (TramiteListItem). Trámites sin
    // administración se saltean: tracking_cerrar_ciclo la exige.
    // DGG-160 · un servicio que renueva se cierra por el diálogo de motivo (paridad
    // con el detalle): capturamos el resultado antes de decidir si se programa. El
    // resto de los cierres siguen directos por el hook.
    cerrarConMotivo: (t) => {
      const row = t as TramiteListItem;
      // DGG-161 · matrícula/renovación SIEMPRE por el diálogo de motivo (aun sin
      // administración): el gate del cierre exige matrícula+legajo para cerrar como
      // otorgada, y el diálogo permite cerrar como rechazado/abandono (que sí pasa).
      if (row.categoria === 'matricula' || row.categoria === 'renovacion') {
        setCerrarTramite(row);
        return true;
      }
      if (!row.administracion_id) return false;
      const renueva =
        esServicioRpacMatricula(row.servicio_codigo) || row.servicio_vigencia_meses != null;
      if (!renueva) return false;
      setCerrarTramite(row);
      return true;
    },
  });

  return (
    <div className="mx-auto max-w-[1600px] space-y-6">
      <RefreshIndicator show={refreshing} />
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="kicker text-brand-cyan">Operación</p>
          <h1 className="font-display text-3xl font-bold text-brand-ink sm:text-4xl">Trámites · Kanban</h1>
          <p className="mt-1 text-sm text-brand-muted">
            Arrastrá una tarjeta entre columnas o usá el botón →. El cambio se persiste al instante.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/gerencia/tramites"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-brand-ink transition hover:border-brand-cyan hover:text-brand-cyan"
          >
            <ListIcon size={15} /> Lista
          </Link>
          <Button onClick={() => setDrawerOpen(true)}>
            <Plus size={16} /> Nuevo trámite
          </Button>
        </div>
      </header>

      {/* F8 · Segmentos + barra (sin chips de Estado: las columnas son los estados) */}
      <TramitesSegmentos counts={counts} active={f.segment} onToggle={toggleSegment} />
      <TramitesFilterBar
        f={f}
        update={update}
        servicioOpts={servicioOpts}
        shown={filtered.length}
        total={universe.length}
        onClear={clear}
        showEstadoChips={false}
      />

      {total > universe.length && (
        <p className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <AlertTriangle size={13} className="shrink-0" />
          Mostrando {universe.length} de {total} trámites. Afiná los filtros para no perder ninguno.
        </p>
      )}

      {loading ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
          {ACTIVE_ESTADOS.map((c) => (
            <div key={c} className="card-premium space-y-3 p-4">
              <SkeletonRow cols={2} />
              <SkeletonRow cols={2} />
              <SkeletonRow cols={2} />
            </div>
          ))}
        </div>
      ) : (
        <div className={cn('grid grid-cols-1 gap-4', f.soloActivos ? 'lg:grid-cols-4' : 'lg:grid-cols-6')}>
          {columns.map((col) => {
            const items = byEstado[col.key] ?? [];
            const isOver = dragOverCol === col.key;
            return (
              <section
                key={col.key}
                onDragOver={(e) => { e.preventDefault(); setDragOverCol(col.key); }}
                onDragLeave={() => setDragOverCol((prev) => (prev === col.key ? null : prev))}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverCol(null);
                  if (!dragId) return;
                  const t = universe.find((r) => r.id === dragId);
                  if (t) void mover(t, col.key);
                  setDragId(null);
                }}
                className={cn(
                  'flex min-h-[400px] flex-col rounded-2xl border p-3 transition-colors',
                  col.cls,
                  isOver && 'ring-2 ring-brand-cyan/50 ring-offset-2 ring-offset-white',
                )}
              >
                <header className="mb-3 flex items-center justify-between px-1">
                  <h2 className="text-sm font-semibold text-brand-ink">{col.label}</h2>
                  <span className="rounded-full bg-white/70 px-2 py-0.5 text-[11px] font-semibold text-brand-muted">{items.length}</span>
                </header>
                <div className="flex-1 space-y-2.5">
                  {items.length === 0 ? (
                    <p className="px-2 py-6 text-center text-[11px] text-brand-muted/70">Sin trámites en esta columna</p>
                  ) : (
                    items.map((t, idx) => {
                      const sla = computeSla(t);
                      const nextEst = NEXT_ESTADO[t.estado as TramiteEstado];
                      return (
                        <article
                          key={t.id}
                          draggable
                          onDragStart={() => setDragId(t.id)}
                          onDragEnd={() => { setDragId(null); setDragOverCol(null); }}
                          className={cn(
                            'group rounded-xl border border-slate-200 bg-white p-3 shadow-sm transition-shadow hover:shadow-md motion-safe:animate-fade-up',
                            dragId === t.id && 'opacity-60',
                          )}
                          style={{ animationDelay: `${Math.min(idx, 8) * 30}ms` }}
                        >
                          <div className="flex items-start gap-2">
                            <GripVertical size={14} className="mt-0.5 shrink-0 text-brand-muted/60 group-hover:text-brand-muted" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={cn('inline-block h-2 w-2 shrink-0 rounded-full', PRIORIDAD_DOT[t.prioridad as TramitePrioridad])}
                                  title={`Prioridad: ${TRAMITE_PRIORIDAD_LABEL[t.prioridad as TramitePrioridad]}`}
                                />
                                <span className="font-mono text-[10px] uppercase tracking-wider text-brand-muted">{t.codigo}</span>
                              </div>
                              <Link to={`/gerencia/tramites/${t.id}`} className="mt-0.5 block truncate text-sm font-medium text-brand-ink hover:text-brand-cyan" title={t.titulo}>
                                {t.titulo}
                              </Link>
                              <p className="mt-0.5 truncate text-[11px] text-brand-muted">
                                {TRAMITE_CATEGORIA_LABEL[t.categoria as TramiteCategoria]}
                                {/* DGG-292 (reporte JL): distinguir a qué año corresponde la DDJJ. */}
                                {t.categoria === 'dj' && t.periodo && <> · <span className="font-semibold text-brand-cyan tabular">Período {t.periodo}</span></>}
                                {t.administracion_nombre && <> · {t.administracion_nombre}</>}
                              </p>
                              {t.comprobante_pendiente && (
                                <span className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-[10px] font-semibold text-violet-700" title="Falta emitir el comprobante (ej. DDJJ)">
                                  <Receipt size={10} /> Comprobante pendiente
                                </span>
                              )}
                              {t.posible_duplicado && (
                                <span className="mt-1.5 ml-1 inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700" title="Hay otro trámite del mismo solicitante y servicio en el mismo período — posible reenvío del formulario">
                                  <Copy size={10} /> Posible duplicado
                                </span>
                              )}
                              <div className="mt-2 flex items-center justify-end gap-2 text-[10px]">
                                {sla.vencido ? (
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-50 px-1.5 py-0.5 font-semibold text-red-700">
                                    <AlertTriangle size={10} />{Math.abs(sla.diasRestantes ?? 0)}d
                                  </span>
                                ) : sla.diasRestantes !== null && !sla.terminal ? (
                                  <span className={cn('shrink-0 rounded-full px-1.5 py-0.5 font-semibold', sla.diasRestantes <= 1 ? 'bg-red-50 text-red-700' : sla.diasRestantes <= 3 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700')}>
                                    {sla.diasRestantes}d
                                  </span>
                                ) : (
                                  <span className="shrink-0 text-brand-muted/70">{sla.diasAbierto}d abierto</span>
                                )}
                              </div>
                              {nextEst && (
                                <button
                                  type="button"
                                  onClick={() => void mover(t, nextEst)}
                                  className="mt-2 inline-flex w-full items-center justify-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-brand-muted transition hover:border-brand-cyan hover:text-brand-cyan"
                                  title={`Avanzar a ${TRAMITE_ESTADO_LABEL[nextEst]}`}
                                >
                                  <ArrowRight size={11} />{TRAMITE_ESTADO_LABEL[nextEst]}
                                </button>
                              )}
                            </div>
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <TramiteFormDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} onCreated={() => void load()} />

      {/* DGG-142 E3 · ofrecimiento post-cierre (V1 drag + V2 botón →). */}
      {programarTramite && (
        <ProgramarVencimientoModal
          key={programarTramite.id}
          open
          onClose={() => setProgramarTramite(null)}
          trackingId={programarTramite.id}
          trackingTitulo={programarTramite.titulo}
          periodoSugeridoDias={
            programarTramite.servicio_vigencia_meses != null
              ? Math.round(programarTramite.servicio_vigencia_meses * 30.4375)
              : undefined
          }
          onProgramado={() => setProgramarTramite(null)}
        />
      )}
      {/* DGG-159 · asistente de vencimientos RPAC al cerrar inscripción/renovación. */}
      {programarRpacTramite && (
        <ProgramarVencimientosRpacModal
          key={programarRpacTramite.id}
          open
          onClose={() => setProgramarRpacTramite(null)}
          trackingId={programarRpacTramite.id}
          trackingTitulo={programarRpacTramite.titulo}
          onProgramado={() => setProgramarRpacTramite(null)}
        />
      )}
      {/* DGG-160 · cierre por diálogo de motivo (servicios que renuevan). Al cerrar
          satisfactorio se encadena el programador (asistente RPAC o genérico). */}
      {cerrarTramite && (
        <CerrarTramiteDialog
          open
          onClose={() => setCerrarTramite(null)}
          tramiteId={cerrarTramite.id}
          categoria={cerrarTramite.categoria as TramiteCategoria}
          onCerrado={(info) => {
            void load();
            const row = cerrarTramite;
            // DGG-161 · matrícula/renovación → asistente RPAC (aunque el servicio no sea rpac_*).
            if (info.satisfactorio && row.administracion_id) {
              if (
                esServicioRpacMatricula(row.servicio_codigo) ||
                row.categoria === 'matricula' ||
                row.categoria === 'renovacion'
              )
                setProgramarRpacTramite(row);
              else setProgramarTramite(row);
            }
          }}
        />
      )}
    </div>
  );
}
