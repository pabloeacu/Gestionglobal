import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Handshake,
  Plus,
  Percent,
  FileBarChart,
  ListChecks,
  Wallet,
  Pencil,
  UserPlus,
  Loader2,
  Copy,
  BarChart3,
  ChevronDown,
  ChevronRight,
  X as XIcon,
} from 'lucide-react';
import { toast } from '@/lib/toast';
import {
  Button,
  Tabs,
  Skeleton,
  Switch,
  useConfirm,
  type TabItem,
} from '@/components/common';
import { crearUsuarioPartner } from '@/services/api/usuarios';
import { TrianglesAccent } from '@/components/brand/TrianglesAccent';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { formatDateLong, hoyISO } from '@/lib/dates';
import { cn } from '@/lib/cn';
import { PartnerFormDrawer } from '../components/PartnerFormDrawer';
import { ConvenioDrawer } from '../components/ConvenioDrawer';
import { NuevaRendicionModal } from '../components/NuevaRendicionModal';
import { SabanaPartner } from '../components/SabanaPartner';
import { RendicionTotales } from '../components/RendicionTotales';
import {
  getPartner,
  listConvenios,
  listRendiciones,
  listAtribuciones,
  cerrarConvenio,
  fmtMoneda,
  fmtPct,
  CONDICION_IVA_LABEL,
  RENDICION_ESTADO_BADGE,
  RENDICION_ESTADO_LABEL,
  type PartnerRow,
  type PartnerConvenioRow,
  type RendicionListItem,
  type AtribucionListItem,
  type CondicionIva,
  type RendicionEstado,
} from '@/services/api/partners';
import { humanizeError } from '@/lib/errors';

type TabKey = 'sabana' | 'convenios' | 'rendiciones' | 'atribuciones';

export function PartnerDetailPage() {
  const { id } = useParams<{ id: string }>();
  const confirm = useConfirm();

  const [partner, setPartner] = useState<PartnerRow | null>(null);
  const [convenios, setConvenios] = useState<PartnerConvenioRow[]>([]);
  const [rendiciones, setRendiciones] = useState<RendicionListItem[]>([]);
  const [atribuciones, setAtribuciones] = useState<AtribucionListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<TabKey>('sabana');
  const [editOpen, setEditOpen] = useState(false);
  const [convOpen, setConvOpen] = useState(false);
  const [rendOpen, setRendOpen] = useState(false);
  const [usuarioOpen, setUsuarioOpen] = useState(false);
  // DGG-295 · resumen en totales (100%) colapsable, igual que en el portal de JL.
  const [verTotales, setVerTotales] = useState(false);
  // Grilla de rendiciones: las anuladas quedan registradas pero ocultas por defecto
  // (switch OFF) para no ensuciar la vista. R19: el dataset se trae completo y el
  // filtro es en memoria; el badge del tab y los KPIs siguen sobre el universo completo.
  const [mostrarAnuladas, setMostrarAnuladas] = useState(false);

  async function load() {
    if (!id) return;
    setLoading(true);
    const [p, c, r, a] = await Promise.all([
      getPartner(id),
      listConvenios(id),
      listRendiciones({ partnerId: id, limit: 100 }),
      listAtribuciones({ partnerId: id }),
    ]);
    setLoading(false);
    if (!p.ok) {
      toast.error(humanizeError(p.error));
      return;
    }
    setPartner(p.data);
    if (c.ok) setConvenios(c.data);
    if (r.ok) setRendiciones(r.data);
    if (a.ok) setAtribuciones(a.data);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useRealtimeRefresh(
    ['partners', 'partner_convenios', 'partner_rendiciones', 'partner_atribuciones'],
    () => void load(),
  );

  const tabItems = useMemo<TabItem[]>(
    () => [
      {
        key: 'sabana',
        label: 'Resumen de cuenta',
        icon: <Wallet size={14} />,
      },
      {
        key: 'convenios',
        label: 'Convenios',
        icon: <Percent size={14} />,
        badge: convenios.length,
      },
      {
        key: 'rendiciones',
        label: 'Rendiciones',
        icon: <FileBarChart size={14} />,
        badge: rendiciones.length,
      },
      {
        key: 'atribuciones',
        label: 'Atribuciones',
        icon: <ListChecks size={14} />,
        badge: atribuciones.length,
      },
    ],
    [convenios.length, rendiciones.length, atribuciones.length],
  );

  // DGG-295 · última rendición cerrada/pagada → base del "Resumen en totales (100%)"
  // colapsable (mismo contenido que el portal). RendicionListItem trae los brutos y
  // `neto`, así que la fila va directo a RendicionTotales.
  const rendTotales = useMemo(() => {
    const cerradas = rendiciones.filter(
      (r) => r.estado === 'cerrada' || r.estado === 'pagada_parcial' || r.estado === 'pagada',
    );
    if (cerradas.length === 0) return null;
    return (
      [...cerradas].sort((a, b) =>
        a.periodo_desde < b.periodo_desde ? 1 : -1,
      )[0] ?? null
    );
  }, [rendiciones]);

  // Rendiciones anuladas (estado 'cancelada' en BD; se muestran como "Anulada").
  // El universo completo vive en `rendiciones`; la grilla filtra en memoria según el switch.
  const rendicionesAnuladas = useMemo(
    () => rendiciones.filter((r) => r.estado === 'cancelada'),
    [rendiciones],
  );
  const rendicionesVisibles = useMemo(
    () =>
      mostrarAnuladas
        ? rendiciones
        : rendiciones.filter((r) => r.estado !== 'cancelada'),
    [rendiciones, mostrarAnuladas],
  );

  async function onCerrarConvenio(c: PartnerConvenioRow) {
    const okConf = await confirm({
      title: 'Cerrar convenio',
      message: `¿Cerrar este convenio? Se marcará como inactivo y se fijará la fecha de fin a hoy.`,
      confirmLabel: 'Cerrar convenio',
      cancelLabel: 'Volver',
      danger: true,
    });
    if (!okConf) return;
    const hoy = hoyISO();
    const res = await cerrarConvenio(c.id, hoy);
    if (!res.ok) {
      toast.error(humanizeError(res.error));
      return;
    }
    toast.success('Convenio cerrado');
    void load();
  }

  if (loading && !partner) {
    return (
      <div className="mx-auto max-w-6xl space-y-4">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }
  if (!partner) {
    return (
      <div className="mx-auto max-w-3xl py-12 text-center text-brand-muted">
        Partner no encontrado.
      </div>
    );
  }

  const condicion = partner.condicion_iva as CondicionIva | null;
  const convenioVigente = convenios.find((c) => {
    const today = hoyISO();
    return (
      c.activo &&
      c.vigencia_desde <= today &&
      (c.vigencia_hasta === null || c.vigencia_hasta >= today)
    );
  });

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <Link
        to="/gerencia/partners"
        className="inline-flex items-center gap-1 text-sm text-brand-muted transition hover:text-brand-cyan"
      >
        <ArrowLeft size={14} /> Partners
      </Link>

      {/* Header premium */}
      <section className="card-premium relative overflow-hidden p-6">
        <TrianglesAccent
          position="top-right"
          size={180}
          tone="cyan"
          density="soft"
          className="opacity-25"
        />
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="kicker text-brand-cyan">
              <Handshake size={11} className="inline -translate-y-px" /> Partner
            </p>
            <h1 className="font-display text-3xl font-bold text-brand-ink sm:text-4xl">
              {partner.nombre_legal}
            </h1>
            <p className="mt-1 text-sm text-brand-muted">
              {partner.slug} ·{' '}
              {condicion ? CONDICION_IVA_LABEL[condicion] : 'Sin condición IVA'}{' '}
              · {partner.cuit ?? 'CUIT s/d'}
            </p>
            {convenioVigente && (
              <div className="mt-3 inline-flex flex-wrap items-center gap-2 rounded-lg border border-brand-cyan/30 bg-brand-cyan/5 px-3 py-2 text-xs text-brand-ink">
                <span className="font-semibold">Convenio vigente:</span>
                <span>
                  {fmtPct(convenioVigente.porc_ingresos)} ingresos /{' '}
                  {fmtPct(convenioVigente.porc_costos)} costos
                </span>
                <span className="text-brand-muted">
                  · desde {formatDateLong(convenioVigente.vigencia_desde)}
                </span>
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={() => setEditOpen(true)}>
              <Pencil size={14} /> Editar
            </Button>
            <Button variant="ghost" onClick={() => setConvOpen(true)}>
              <Plus size={14} /> Convenio
            </Button>
            <Button variant="secondary" onClick={() => setUsuarioOpen(true)}>
              <UserPlus size={14} /> Crear usuario
            </Button>
            <Button onClick={() => setRendOpen(true)}>
              <Plus size={14} /> Nueva rendición
            </Button>
          </div>
        </div>
      </section>

      {/* Tabs */}
      <Tabs
        items={tabItems}
        activeKey={tab}
        onChange={(k) => setTab(k as TabKey)}
      />

      {tab === 'sabana' && partner && (
        <>
          {/* DGG-295 · Resumen en totales (100%) — colapsable (colapsado por defecto),
              mismo contenido que el portal de JL, para no ensuciar la vista diaria. */}
          {rendTotales && (
            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <button
                type="button"
                onClick={() => setVerTotales((v) => !v)}
                aria-expanded={verTotales}
                className="flex w-full items-center justify-between gap-3 px-6 py-4 text-left transition hover:bg-slate-50/60"
              >
                <span className="inline-flex items-center gap-2.5">
                  <BarChart3 size={18} className="shrink-0 text-brand-cyan" />
                  <span className="block">
                    <span className="kicker block text-brand-cyan">
                      Resumen en totales (100%)
                    </span>
                    <span className="mt-0.5 block text-xs text-brand-muted">
                      Ingresos − costos = utilidad, y el reparto 50/50 · período{' '}
                      {formatDateLong(rendTotales.periodo_desde)} →{' '}
                      {formatDateLong(rendTotales.periodo_hasta)}
                    </span>
                  </span>
                </span>
                {verTotales ? (
                  <ChevronDown size={18} className="shrink-0 text-brand-muted" />
                ) : (
                  <ChevronRight size={18} className="shrink-0 text-brand-muted" />
                )}
              </button>
              {verTotales && (
                <div className="border-t border-slate-100 p-6 pt-5">
                  <RendicionTotales
                    rendicion={rendTotales}
                    partnerNombre={partner.nombre_legal}
                  />
                </div>
              )}
            </section>
          )}

          <section className="card-premium p-5">
            <SabanaPartner partnerId={partner.id} partnerNombre={partner.nombre_legal} />
          </section>
        </>
      )}

      {tab === 'convenios' && (
        <section className="card-premium overflow-hidden p-0">
          {convenios.length === 0 ? (
            <div className="p-8 text-center text-sm text-brand-muted">
              No hay convenios cargados. Creá uno para empezar a rendir.
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-brand-zebra text-left text-[11px] uppercase tracking-wider text-brand-muted">
                <tr>
                  <th className="px-4 py-2">Vigencia</th>
                  <th className="px-4 py-2">% Ingresos</th>
                  <th className="px-4 py-2">% Costos</th>
                  <th className="px-4 py-2">Moneda</th>
                  <th className="px-4 py-2">Estado</th>
                  <th className="px-4 py-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {convenios.map((c) => (
                  <tr key={c.id} className="border-t border-slate-100">
                    <td className="px-4 py-3">
                      <p className="font-medium text-brand-ink">
                        {formatDateLong(c.vigencia_desde)}
                      </p>
                      <p className="text-xs text-brand-muted">
                        → {c.vigencia_hasta ? formatDateLong(c.vigencia_hasta) : 'sin fin'}
                      </p>
                    </td>
                    <td className="px-4 py-3 font-semibold">{fmtPct(c.porc_ingresos)}</td>
                    <td className="px-4 py-3 font-semibold">{fmtPct(c.porc_costos)}</td>
                    <td className="px-4 py-3">{c.moneda}</td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold',
                          c.activo
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            : 'border-slate-200 bg-slate-50 text-slate-600',
                        )}
                      >
                        {c.activo ? 'Activo' : 'Cerrado'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {c.activo && (
                        <Button
                          variant="ghost"
                          className="!px-3 !py-1.5 !text-xs"
                          onClick={() => void onCerrarConvenio(c)}
                        >
                          Cerrar
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {tab === 'rendiciones' && (
        <section className="card-premium overflow-hidden p-0">
          {rendiciones.length === 0 ? (
            <div className="p-8 text-center text-sm text-brand-muted">
              Aún no hay rendiciones. Generá una con el botón “Nueva rendición”.
            </div>
          ) : (
            <>
              {rendicionesAnuladas.length > 0 && (
                <div className="flex items-center justify-end border-b border-slate-100 px-4 py-2.5">
                  <Switch
                    size="sm"
                    checked={mostrarAnuladas}
                    onChange={setMostrarAnuladas}
                    label="Mostrar anuladas"
                    hint={`(${rendicionesAnuladas.length})`}
                  />
                </div>
              )}
              {rendicionesVisibles.length === 0 ? (
                <div className="p-8 text-center text-sm text-brand-muted">
                  No hay rendiciones activas. Activá «Mostrar anuladas» para ver
                  {rendicionesAnuladas.length === 1 ? ' la anulada' : ' las anuladas'}.
                </div>
              ) : (
            <table className="w-full text-sm">
              <thead className="bg-brand-zebra text-left text-[11px] uppercase tracking-wider text-brand-muted">
                <tr>
                  <th className="px-4 py-2">Periodo</th>
                  <th className="px-4 py-2">Ingresos atribuidos</th>
                  <th className="px-4 py-2">Costos atribuidos</th>
                  <th className="px-4 py-2">Neto</th>
                  <th className="px-4 py-2">Estado</th>
                  <th className="px-4 py-2 text-right">Detalle</th>
                </tr>
              </thead>
              <tbody>
                {rendicionesVisibles.map((r) => (
                  <tr key={r.id} className="border-t border-slate-100">
                    <td className="px-4 py-3">
                      <p className="font-medium text-brand-ink">
                        {formatDateLong(r.periodo_desde)}
                      </p>
                      <p className="text-xs text-brand-muted">
                        → {formatDateLong(r.periodo_hasta)}
                      </p>
                    </td>
                    <td className="px-4 py-3">{fmtMoneda(r.total_ingresos_atribuidos)}</td>
                    <td className="px-4 py-3">{fmtMoneda(r.total_costos_atribuidos)}</td>
                    <td className="px-4 py-3 font-semibold">{fmtMoneda(r.neto)}</td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold',
                          RENDICION_ESTADO_BADGE[r.estado as RendicionEstado],
                        )}
                      >
                        {RENDICION_ESTADO_LABEL[r.estado as RendicionEstado]}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        to={`/gerencia/partners/${partner.id}/rendiciones/${r.id}`}
                        className="text-sm font-medium text-brand-cyan hover:underline"
                      >
                        Ver
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
              )}
            </>
          )}
        </section>
      )}

      {tab === 'atribuciones' && (
        <section className="card-premium overflow-hidden p-0">
          {atribuciones.length === 0 ? (
            <div className="p-8 text-center text-sm text-brand-muted">
              Aún no hay atribuciones. Las generan las rendiciones.
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-brand-zebra text-left text-[11px] uppercase tracking-wider text-brand-muted">
                <tr>
                  <th className="px-4 py-2">Tipo</th>
                  <th className="px-4 py-2">Detalle</th>
                  <th className="px-4 py-2 text-right">Base</th>
                  <th className="px-4 py-2 text-right">%</th>
                  <th className="px-4 py-2 text-right">Atribuido</th>
                  <th className="px-4 py-2">Rendición</th>
                </tr>
              </thead>
              <tbody>
                {atribuciones.map((a) => (
                  <tr key={a.id} className="border-t border-slate-100">
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold',
                          a.tipo === 'ingreso'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            : 'border-amber-200 bg-amber-50 text-amber-700',
                        )}
                      >
                        {a.tipo}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-brand-muted">
                      {a.comprobante_resumen ?? a.movimiento_resumen ?? '—'}
                    </td>
                    <td className="px-4 py-3 text-right">{fmtMoneda(a.monto_base)}</td>
                    <td className="px-4 py-3 text-right">{fmtPct(a.porcentaje)}</td>
                    <td className="px-4 py-3 text-right font-semibold">
                      {fmtMoneda(a.monto_atribuido)}
                    </td>
                    <td className="px-4 py-3">
                      {a.rendicion_id ? (
                        <Link
                          to={`/gerencia/partners/${partner.id}/rendiciones/${a.rendicion_id}`}
                          className="text-xs text-brand-cyan hover:underline"
                        >
                          ver
                        </Link>
                      ) : (
                        <span className="text-xs text-brand-muted">huérfana</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      <PartnerFormDrawer
        open={editOpen}
        onClose={() => setEditOpen(false)}
        editing={partner}
        onSaved={() => void load()}
      />
      <ConvenioDrawer
        open={convOpen}
        onClose={() => setConvOpen(false)}
        partnerId={partner.id}
        partnerNombre={partner.nombre_legal}
        onSaved={() => void load()}
      />
      <NuevaRendicionModal
        open={rendOpen}
        onClose={() => setRendOpen(false)}
        partnerId={partner.id}
        partnerNombre={partner.nombre_legal}
        onCreated={() => void load()}
      />
      {usuarioOpen && (
        <ModalCrearUsuarioPartner
          partnerId={partner.id}
          partnerNombre={partner.nombre_legal}
          onClose={() => setUsuarioOpen(false)}
        />
      )}
    </div>
  );
}

// Modal liviano para crear un usuario role='partner' asociado al partner actual.
function ModalCrearUsuarioPartner({
  partnerId,
  partnerNombre,
  onClose,
}: {
  partnerId: string;
  partnerNombre: string;
  onClose: () => void;
}) {
  const [email, setEmail] = useState('');
  const [nombre, setNombre] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState<{ user_id: string; password?: string } | null>(null);

  async function crear() {
    if (!email.trim() || !nombre.trim()) {
      toast.error('Email y nombre son obligatorios');
      return;
    }
    setEnviando(true);
    const res = await crearUsuarioPartner(email.trim(), nombre.trim(), partnerId);
    setEnviando(false);
    if (!res.ok) {
      toast.error(humanizeError(res.error));
      return;
    }
    toast.success('Usuario partner creado');
    setResultado({ user_id: res.data.user_id, password: res.data.password_temporal });
  }

  return createPortal(
    <div data-gg="overlay"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 px-4 py-8"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div>
            <p className="kicker text-brand-cyan">Crear usuario partner</p>
            <h2 className="font-display text-xl font-bold text-brand-ink">
              {partnerNombre}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-brand-muted hover:bg-slate-100 hover:text-brand-ink"
            aria-label="Cerrar"
          >
            <XIcon size={16} />
          </button>
        </div>

        {!resultado ? (
          <div className="space-y-3">
            <label className="block">
              <span className="kicker text-brand-muted">Email</span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="usuario@partner.com"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white p-2 text-sm"
                autoFocus
              />
            </label>
            <label className="block">
              <span className="kicker text-brand-muted">Nombre</span>
              <input
                type="text"
                value={nombre}
                onChange={(e) => setNombre(e.target.value)}
                placeholder="Nombre y apellido"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white p-2 text-sm"
              />
            </label>
            <p className="text-xs text-brand-muted">
              Se generará una contraseña temporal segura. Al usuario se le
              dará el rol <strong>partner</strong> y verá sólo lo de
              {' '}<strong>{partnerNombre}</strong>.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                disabled={enviando}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-brand-muted hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={crear}
                disabled={enviando}
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand-cyan px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-teal disabled:bg-slate-300"
              >
                {enviando ? (
                  <>
                    <Loader2 size={13} className="animate-spin" /> Creando…
                  </>
                ) : (
                  <>
                    <UserPlus size={13} /> Crear usuario
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-brand-ink">
              Usuario creado. Guardá esta contraseña temporal y envíasela al
              partner por un canal seguro.
            </p>
            {resultado.password && (
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="kicker mb-1 text-brand-muted">Contraseña temporal</p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 break-all rounded bg-white px-2 py-1 font-mono text-sm">
                    {resultado.password}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(resultado.password!);
                      toast.success('Copiado');
                    }}
                    className="rounded p-1 text-brand-muted hover:bg-slate-100 hover:text-brand-ink"
                    aria-label="Copiar"
                  >
                    <Copy size={13} />
                  </button>
                </div>
              </div>
            )}
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-brand-cyan px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-teal"
              >
                Listo
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
