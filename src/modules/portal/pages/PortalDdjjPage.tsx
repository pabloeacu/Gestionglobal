// ============================================================================
// PortalDdjjPage · DGG-243 F3 — sección "Declaraciones Juradas" del portal.
//
// Visible para todo cliente (el NAV del portal no gatea por servicio; igual que
// Campus). La página maneja adentro:
//   · Banner de vencimiento por jurisdicción (PBA 31/03 · CABA 30/11) usando
//     `perfil.proxima_ddjj` — MISMA fuente que la ficha "Próximas obligaciones"
//     (coherencia aviso↔display; las fechas legales viven sólo en SQL, mig 0619).
//   · Intro (Ley 14.701 + RPAC + rol de GG), comercialmente atractiva.
//   · Gating por jurisdicción: PBA = servicio completo; CABA = sólo aviso premium
//     (GG no hace gestoría CABA); Neuquén/sin-matrícula = no aplica.
//   · 3 estados (PBA): credenciales asignadas (launcher) / solicitud en curso /
//     sin servicio (entrada comercial). Fuente: credencial_reg_meta + trámites 'dj'.
//   · Launcher premium: credenciales con copia segura + password revelado on-demand
//     (nunca al montar) + "Abrir el Portal" en nueva pestaña + instructivo descargable.
// Secreto: la contraseña se pide por `revelarCredencialDdjj` recién al click (auditado).
// ============================================================================
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ShieldCheck, KeyRound, FileText, ExternalLink, Eye, EyeOff, Copy, Check,
  CalendarClock, ArrowRight, Info, Loader2, Sparkles, Clock, Lock,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { Button, Skeleton, useConfirm } from '@/components/common';
import { cn } from '@/lib/cn';
import { TrianglesAccent } from '@/components/brand/TrianglesAccent';
import { CertezaBadge } from '../components/perfil/CertezaBadge';
import { toast } from '@/lib/toast';
import { humanizeError } from '@/lib/errors';
import { formatDateLong, daysBetween } from '@/lib/dates';
import { getPerfilRegulatorio, type PerfilRegulatorio } from '@/services/api/perfilRegulatorio';
import { jurNorm, type JurNorm } from '../components/perfil/fichaModel';
import {
  getCredencialDdjjMeta, revelarCredencialDdjj, descartarBannerDdjj,
  fetchDdjjPresentadasCliente, periodoLenguetaId,
  DDJJ_PERIODOS, DDJJ_PERIODO_DEFAULT, getDdjjPeriodo, otroDdjjPeriodo,
  type DdjjPresentadaItem, type DdjjPeriodoId, type DdjjPeriodo,
  type CredencialMeta,
} from '@/services/api/ddjj';
import { fetchClienteTramites, esTramiteDdjj, type ClienteTramite } from '@/services/api/portal-dashboard';
import { PremiumBanner, premiumCtaClass, type BannerTone } from '@/modules/portal/components/premiumBanner';

const ESTADOS_ABIERTOS = ['abierto', 'en_progreso', 'esperando_cliente'];

type EstadoDdjj = 'asignada' | 'en_curso' | 'presentada' | 'sin_servicio';

export function PortalDdjjPage() {
  const { user } = useAuth();
  const adminId = user?.administracionId ?? null;

  const [perfil, setPerfil] = useState<PerfilRegulatorio | null>(null);
  const [cred, setCred] = useState<CredencialMeta | null>(null);
  const [credError, setCredError] = useState(false);
  const [tramites, setTramites] = useState<ClienteTramite[]>([]);
  // DGG-290 (F1) → DGG-292 · verdad de servidor "presentada" (acuse visible), no el cierre.
  // Universo COMPLETO de presentadas con su período; se filtra por lengüeta en memoria (R19).
  const [presentadas, setPresentadas] = useState<DdjjPresentadaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // DGG-291 · período de presentación elegido (lengüeta). Gobierna el link del Portal
  // y el instructivo; las credenciales son las MISMAS para los dos. Default: 2026 (vigente).
  const [periodoId, setPeriodoId] = useState<DdjjPeriodoId>(DDJJ_PERIODO_DEFAULT);

  async function load() {
    if (!adminId) { setLoading(false); return; }
    setLoading(true); setError(null); setCredError(false);
    try {
      const [rP, rC, rT, rPres] = await Promise.all([
        getPerfilRegulatorio(adminId),
        getCredencialDdjjMeta(adminId),
        fetchClienteTramites(), // R19: universo completo, se filtra en memoria
        fetchDdjjPresentadasCliente(),
      ]);
      if (!rP.ok) { setError(humanizeError(rP.error)); return; }
      setPerfil(rP.data);
      // §6 A#3: distinguir "sin credencial" de "no se pudo cargar" — ante error del
      // meta NO asumimos sin_servicio (no mostramos el CTA comercial a un cliente que sí la tiene).
      if (rC.ok) setCred(rC.data); else setCredError(true);
      if (rT.ok) setTramites(rT.data);
      if (rPres.ok) setPresentadas(rPres.data);
    } catch {
      // §6 A#4: cualquier rejection (offline/abort) no debe dejar el Skeleton clavado.
      setError('No pudimos cargar tus datos de DDJJ. Reintentá en un momento.');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [adminId]);

  // DGG-253 · entrar a la sección cuenta como "primer ingreso" → cierra el banner
  // del dashboard (cross-device). Fire-and-forget; no bloquea ni molesta si falla.
  useEffect(() => { if (adminId) void descartarBannerDdjj(adminId); }, [adminId]);

  const jur: JurNorm | null = perfil ? jurNorm(perfil) : null;
  const aplica = jur === 'pba' || jur === 'caba';
  const gestoriaDisponible = jur === 'pba';
  const venc = perfil?.proxima_ddjj ?? null;

  const credAsignada = cred?.existe === true;
  // §6 A#2/C#2: una propuesta de gestoría pendiente (que el cliente NO puede ver por
  // seguridad) marca "en curso" vía el flag `pendiente` del meta, sin exponer el secreto;
  // también cuenta un trámite 'dj' abierto. Así nunca mostramos el CTA comercial si ya hay gestión.
  const credPendiente = cred?.pendiente === true;
  // §6 C#1: espeja el gate server (servicio 'rpac_ddjj' O categoría 'dj').
  // DGG-246: criterio unificado en `esTramiteDdjj` (fuente única, R14/R15).
  // DGG-290 (F1) · "presentada" = verdad de servidor (acuse visible), vía RPC.
  // DGG-292 · universo completo de presentadas; `estado` usa el global, el banner el
  // subconjunto de la lengüeta activa (coherencia aviso↔display §6-e).
  const presentadaGlobal = presentadas.length > 0;
  const presentadaTramiteIds = useMemo(
    () => new Set(presentadas.map((p) => p.tramite_id)),
    [presentadas],
  );
  // DGG-292 · sólo las presentadas del AÑO que el cliente está mirando (lengüeta).
  // Robustez §6-a: una presentada con período NULL/no-parseable no mapea a ninguna
  // lengüeta; la tratamos como de la lengüeta activa para que el acuse NUNCA desaparezca
  // (preserva el "siempre visible" del banner viejo para datos legacy sin backfill).
  const presentadasDelPeriodo = useMemo(
    () => presentadas.filter((p) => {
      const l = periodoLenguetaId(p.periodo);
      return l === null || l === periodoId;
    }),
    [presentadas, periodoId],
  );
  // Un trámite 'dj' abierto cuenta como "en curso" SÓLO si no es uno ya-presentado:
  // un trámite comunicado pero aún abierto (TRM-00343) no debe decir "estamos gestionando".
  const tramiteDjAbierto = useMemo(
    () => tramites.some(
      (t) => esTramiteDdjj(t) && ESTADOS_ABIERTOS.includes(t.estado) && !presentadaTramiteIds.has(t.id),
    ),
    [tramites, presentadaTramiteIds],
  );
  // Precedencia: credenciales (launcher) > en curso (hay una nueva en gestión) >
  // presentada (ya hay acuse) > sin servicio (CTA comercial). Así una DDJJ ya
  // presentada nunca cae al pitch comercial ni contradice el aviso enviado.
  const estado: EstadoDdjj = credAsignada
    ? 'asignada'
    : credPendiente || tramiteDjAbierto
      ? 'en_curso'
      : presentadaGlobal
        ? 'presentada'
        : 'sin_servicio';

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      {/* HERO */}
      <header className="relative overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-brand-cyan via-brand-cyan to-brand-teal p-6 text-white shadow-sm">
        <TrianglesAccent position="top-right" size={160} tone="cyan" density="rich" className="opacity-40" />
        <div className="relative">
          <p className="kicker inline-flex items-center gap-1.5 text-white/85">
            <ShieldCheck size={14} /> Obligaciones RPAC
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold sm:text-4xl">Declaraciones Juradas</h1>
          <p className="mt-1 max-w-xl text-sm text-white/85">
            Tu DDJJ anual, acompañada por Gestión Global de principio a fin.
          </p>
        </div>
      </header>

      {!adminId ? (
        <VinculandoCuenta />
      ) : loading ? (
        <div className="space-y-4">
          <Skeleton className="h-24 rounded-2xl" />
          <Skeleton className="h-40 rounded-2xl" />
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800">
          <p className="font-semibold">No pudimos cargar tus datos de DDJJ.</p>
          <p className="mt-1">{error}</p>
          <Button variant="secondary" className="mt-3" onClick={() => void load()}>Reintentar</Button>
        </div>
      ) : (
        <>
          {/* DGG-290 · BANNER "PRESENTADA" — gateado por verdad de servidor (acuse
              visible), no por cierre del trámite. Enlaza a la gestión (descarga del acuse).
              DGG-292 (reporte JL #4): período-aware → muestra SÓLO las presentadas del año
              de la lengüeta activa y linkea al acuse correcto (antes iba siempre a la última).
              §6-robustez: PBA-only (`gestoriaDisponible`) — GG sólo hace la gestoría DDJJ de
              Provincia; un acuse de gestoría nunca aplica a CABA. */}
          {gestoriaDisponible && presentadasDelPeriodo.length > 0 && (
            <PresentadaBanner items={presentadasDelPeriodo} periodo={getDdjjPeriodo(periodoId)} />
          )}

          {/* BANNER DE VENCIMIENTO (PBA/CABA, cuando hay fecha) */}
          {aplica && venc?.fecha && <VencimientoBanner fecha={venc.fecha} certeza={venc.certeza} />}

          {/* INTRO — sólo donde la DDJJ aplica (PBA/CABA); copy jurisdicción-aware */}
          {aplica && jur && <IntroDdjj jur={jur} gestoriaDisponible={gestoriaDisponible} />}

          {/* GATING POR JURISDICCIÓN */}
          {jur === 'pba' ? (
            <>
              {/* DGG-291 · lengüeta de período: gobierna el Portal y el instructivo de abajo. */}
              <SwitchPeriodoDdjj value={periodoId} onChange={setPeriodoId} />
              {/* DGG-292 · pista (§6-C#2): si en la lengüeta activa no hay acuse pero sí en
                  otro año, avisamos que está en la otra solapa (caso Lopreiato: 4 DDJJ
                  2022–2025 entrando por default a la solapa 2026, que queda "vacía"). */}
              {presentadasDelPeriodo.length === 0 && presentadas.length > 0 && (
                <p className="flex items-center gap-1.5 text-xs text-slate-500">
                  <Check size={13} className="text-brand-teal" />
                  Tus declaraciones juradas presentadas de otros años están en la otra solapa de arriba.
                </p>
              )}
              {credError ? (
                <CredErrorCard onRetry={() => void load()} />
              ) : estado === 'asignada' && adminId ? (
                <LauncherCredenciales
                  adminId={adminId}
                  usuario={cred?.usuario ?? null}
                  tienePassword={cred?.tienePassword ?? false}
                  periodo={getDdjjPeriodo(periodoId)}
                />
              ) : estado === 'en_curso' ? (
                <EnCurso credPendiente={credPendiente} />
              ) : estado === 'presentada' ? (
                /* DGG-290: ya presentada → el PresentadaBanner de arriba lo comunica;
                   acá sólo el instructivo. No mostramos el CTA comercial. */
                null
              ) : (
                <SinServicio />
              )}
              <InstructivoCard periodo={getDdjjPeriodo(periodoId)} />
            </>
          ) : jur === 'caba' ? (
            <AvisoCaba />
          ) : (
            <NoAplica />
          )}
        </>
      )}
    </div>
  );
}

// ───────────────────────── Banner "presentada" (DGG-290 · DGG-292) ─────────────────────────
// Período-aware: recibe las presentadas de la lengüeta activa. Con una → link directo al
// acuse de ESE año; con varias (típico 2022–2025) → copy plural + link a "Mis gestiones",
// donde cada tarjeta muestra su período (DGG-292) para descargar el acuse que corresponda.
function PresentadaBanner({ items, periodo }: { items: DdjjPresentadaItem[]; periodo: DdjjPeriodo }) {
  const anios = (items.map((i) => i.periodo).filter(Boolean) as string[]).sort();
  const aniosLabel = anios.length > 0 ? anios.join(' · ') : periodo.anios;

  if (items.length > 1) {
    return (
      <PremiumBanner
        tone="logro"
        ariaLabel="Tus declaraciones juradas fueron presentadas"
        icon={<Check size={20} />}
        kicker="Presentadas"
        title="Tus declaraciones juradas fueron presentadas"
        actions={
          <Link to="/portal/gestiones" className={premiumCtaClass('logro')}>
            <FileText size={14} /> Ver mis presentaciones y descargar los acuses
          </Link>
        }
      >
        Presentamos ante el RPAC tus declaraciones de {aniosLabel}. En “Mis gestiones” vas a
        encontrar cada año con su acuse para descargar cuando lo necesites.
      </PremiumBanner>
    );
  }

  const only = items[0];
  const anio = only?.periodo ?? null;
  return (
    <PremiumBanner
      tone="logro"
      ariaLabel="Tu declaración jurada fue presentada"
      icon={<Check size={20} />}
      kicker="Presentada"
      title={anio ? `Tu declaración jurada ${anio} fue presentada` : 'Tu declaración jurada fue presentada'}
      actions={
        <Link to={`/portal/gestiones/${only?.tramite_id ?? ''}`} className={premiumCtaClass('logro')}>
          <FileText size={14} /> Ver mi presentación y descargar el acuse
        </Link>
      }
    >
      La presentamos ante el RPAC. En tu gestión vas a encontrar el acuse de presentación
      para descargar cuando lo necesites.
    </PremiumBanner>
  );
}

// ───────────────────────── Banner de vencimiento ─────────────────────────
function VencimientoBanner({ fecha, certeza }: { fecha: string; certeza: PerfilRegulatorio['proxima_ddjj']['certeza'] }) {
  const dias = daysBetween(fecha); // días HASTA la fecha (positivo = futuro, negativo = vencida)
  const vencida = dias != null && dias < 0;
  const urgente = dias != null && dias >= 0 && dias <= 15;
  const alto = dias != null && dias > 15 && dias <= 30;

  // DGG-278 · se migra el strip pastel al lenguaje premium único (premiumBanner).
  // MISMA lógica de urgencia; sólo cambia la presentación. Tono dinámico:
  //   vencida → 'urgente' (rojo) · próxima ≤30d (urgente||alto) → 'alto' (ámbar) ·
  //   futuro/informativo (>30d o sin dato) → 'ddjj' (teal, tono DDJJ del sistema).
  const tone: BannerTone = vencida ? 'urgente' : urgente || alto ? 'alto' : 'ddjj';

  return (
    <PremiumBanner
      tone={tone}
      ariaLabel={vencida ? 'Tu DDJJ anual está vencida' : 'Tu próxima Declaración Jurada anual'}
      icon={<CalendarClock size={20} />}
      kicker={
        <span className="inline-flex flex-wrap items-center gap-2">
          Vencimiento · DDJJ
          <CertezaBadge certeza={certeza} />
        </span>
      }
      title={vencida ? 'Tu DDJJ anual está vencida' : 'Tu próxima Declaración Jurada anual'}
    >
      {vencida ? (
        <>Venció el <strong>{formatDateLong(fecha)}</strong>. Regularizala cuanto antes — escribinos y te ayudamos.</>
      ) : (
        <>Vence el <strong>{formatDateLong(fecha)}</strong>
          {dias != null && dias >= 0 && (
            <> · {dias === 0 ? 'es hoy' : `faltan ${dias} ${dias === 1 ? 'día' : 'días'}`}</>
          )}.
        </>
      )}
    </PremiumBanner>
  );
}

// ───────────────────────── Intro (copy jurisdicción-aware) ─────────────────────────
// §6 A#6: sólo se muestra donde la DDJJ aplica (PBA/CABA); el marco legal es el real
// de cada jurisdicción (PBA = RPAC / Ley 14.701; CABA = RPA de la Ciudad).
function IntroDdjj({ jur, gestoriaDisponible }: { jur: JurNorm; gestoriaDisponible: boolean }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <p className="kicker inline-flex items-center gap-1.5 text-brand-cyan"><Info size={13} /> De qué se trata</p>
      <h2 className="mt-1 font-display text-xl font-bold text-brand-ink">La DDJJ anual, en simple</h2>
      {jur === 'caba' ? (
        <p className="mt-2 text-sm text-brand-ink/85">
          Todo administrador matriculado en el <strong>Registro Público de Administradores (RPA)</strong> de la Ciudad de
          Buenos Aires debe presentar una Declaración Jurada anual sobre cómo administró cada consorcio: facturación,
          cargas sociales, seguros, capacitaciones, proveedores y juicios.
        </p>
      ) : (
        <p className="mt-2 text-sm text-brand-ink/85">
          Todo administrador matriculado en el <strong>Registro Público de Administradores de Consorcios (RPAC)</strong> de
          la Provincia de Buenos Aires debe presentar, en el marco de la <strong>Ley 14.701</strong>, una Declaración
          Jurada anual sobre cómo administró cada consorcio: facturación, cargas sociales, seguros, capacitaciones,
          proveedores y juicios.
        </p>
      )}
      <p className="mt-2 text-sm text-brand-ink/85">
        {gestoriaDisponible ? (
          <>En Gestión Global <strong>la hacemos por vos</strong>: te damos el acceso al Portal de DDJJ, preparamos la
          carga y te acompañamos paso a paso. Vos ponés los datos de tu administración; nosotros, el tiempo y la
          tranquilidad.</>
        ) : (
          <>Gestión Global te acompaña con el <strong>aviso de vencimiento</strong> para que no se te pase ninguna fecha.</>
        )}
      </p>
    </section>
  );
}

// ───────────────────────── Error al cargar credenciales (no asumir sin_servicio) ─────────────────────────
function CredErrorCard({ onRetry }: { onRetry: () => void }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <p className="kicker inline-flex items-center gap-1.5 text-brand-muted"><Info size={13} /> Un segundo</p>
      <h2 className="mt-1 font-display text-lg font-bold text-brand-ink">No pudimos cargar tu acceso al Portal</h2>
      <p className="mt-1 text-sm text-brand-ink/85">Reintentá en un momento; si sigue, escribinos y lo revisamos.</p>
      <Button variant="secondary" className="mt-3" onClick={onRetry}>Reintentar</Button>
    </section>
  );
}

// ───────────────────────── Lengüeta de período (DGG-291) ─────────────────────────
// Dual switch 2022–2025 / 2026: el cliente ve SÓLO el acceso + instructivo del período
// que va a presentar (nunca los dos links a la vez). Mismas credenciales para ambos.
function SwitchPeriodoDdjj({ value, onChange }: { value: DdjjPeriodoId; onChange: (v: DdjjPeriodoId) => void }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4">
      <p className="kicker inline-flex items-center gap-1.5 text-brand-cyan">
        <CalendarClock size={13} /> ¿Qué año vas a presentar?
      </p>
      <div
        role="tablist"
        aria-label="Período de la Declaración Jurada"
        className="mt-2 grid grid-cols-2 gap-1.5 rounded-xl border border-slate-200 bg-brand-cyan-pale/25 p-1.5"
      >
        {DDJJ_PERIODOS.map((p) => {
          const active = p.id === value;
          return (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChange(p.id)}
              className={cn(
                'flex flex-col items-center rounded-lg px-3 py-2.5 text-center transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-cyan/50',
                active ? 'bg-brand-cyan text-white shadow-sm' : 'text-brand-muted hover:bg-white hover:text-brand-ink',
              )}
            >
              <span className="font-display text-base font-bold tracking-wide">{p.anios}</span>
              <span className={cn('mt-0.5 text-[10px] font-semibold uppercase tracking-wide', active ? 'text-white/80' : 'text-brand-muted')}>
                {p.sublabel}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-[11px] text-brand-muted">
        Elegí el año que vas a presentar. Las <strong>mismas credenciales</strong> sirven para los dos.
      </p>
    </section>
  );
}

// ───────────────────────── Estado: credenciales asignadas (launcher) ─────────────────────────
function LauncherCredenciales({ adminId, usuario, tienePassword, periodo }: { adminId: string; usuario: string | null; tienePassword: boolean; periodo: DdjjPeriodo }) {
  const confirm = useConfirm();
  const otro = otroDdjjPeriodo(periodo.id);
  const [pwd, setPwd] = useState('');
  const [revelada, setRevelada] = useState(false); // §6 #10: flag de cache (pwd '' sigue "revelada")
  const [ver, setVer] = useState(false);
  const [revelando, setRevelando] = useState(false);
  const [copiadoPwd, setCopiadoPwd] = useState(false);
  const [copiadoUsr, setCopiadoUsr] = useState(false);

  // Trae y cachea la contraseña una sola vez; devuelve el valor o null si falló.
  async function asegurarRevelada(): Promise<string | null> {
    if (revelada) return pwd;
    setRevelando(true);
    const r = await revelarCredencialDdjj(adminId);
    setRevelando(false);
    if (!r.ok) { toast.error('No pudimos obtener la contraseña', { description: humanizeError(r.error) }); return null; }
    const v = r.data ?? '';
    setPwd(v); setRevelada(true);
    return v;
  }
  async function revelar() {
    if (revelada) { setVer((v) => !v); return; }
    const v = await asegurarRevelada();
    if (v !== null) setVer(true);
  }
  async function copiarPwd() {
    const v = await asegurarRevelada();
    if (v === null) return;
    await writeClipboard(v, setCopiadoPwd);
  }
  async function abrirPortal() {
    // DGG-291 · aviso de confirmación period-aware antes de salir al Portal externo (R13).
    const ok = await confirm({
      title: `Portal de DDJJ · ${periodo.anios}`,
      message: (
        <>
          Vas a entrar al <strong>Portal de Declaraciones Juradas</strong> para presentar tu DDJJ{' '}
          <strong className="text-brand-cyan">{periodo.descripcion}</strong>{' '}
          <span className="text-brand-muted">({periodo.portalHost})</span>.
          <br />
          <br />
          Si lo que necesitás es presentar declaraciones <strong>{otro.descripcion}</strong>, cerrá esta
          ventana y cambiá a la lengüeta <strong className="text-brand-cyan">{otro.anios}</strong>.
        </>
      ),
      confirmLabel: `Entrar al Portal ${periodo.anios}`,
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;
    window.open(periodo.portalUrl, '_blank', 'noopener,noreferrer');
  }
  async function copiarUsuarioYAbrir() {
    if (usuario) {
      try { await navigator.clipboard.writeText(usuario); toast.success('Usuario copiado al portapapeles'); }
      catch { /* igual seguimos al aviso */ }
    }
    await abrirPortal();
  }

  return (
    <section className="relative overflow-hidden rounded-2xl border-2 border-brand-cyan/30 bg-gradient-to-br from-brand-cyan-pale/40 via-white to-white p-5 shadow-sm">
      <TrianglesAccent position="top-right" size={110} tone="cyan" density="soft" className="opacity-20" />
      <div className="relative">
        <p className="kicker inline-flex items-center gap-1.5 text-brand-teal"><KeyRound size={13} /> Tu acceso al Portal de DDJJ · {periodo.anios}</p>
        <h2 className="mt-1 font-display text-xl font-bold text-brand-ink">Ya tenés tus credenciales</h2>
        <p className="mt-1 text-sm text-brand-muted">
          Ingresá al Portal de Declaraciones Juradas (<strong className="text-brand-ink">{periodo.portalHost}</strong>) con
          estos datos. Las <strong className="text-brand-ink">mismas credenciales</strong> sirven para los dos períodos
          (2022–2025 y 2026). Se guardan cifrados: nadie más que vos y Gestión Global los ve.
        </p>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {/* Usuario */}
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[10px] font-bold uppercase tracking-wide text-brand-muted">Usuario</p>
            {usuario ? (
              <div className="mt-1 flex items-center justify-between gap-2">
                <code className="truncate text-sm font-semibold text-brand-ink">{usuario}</code>
                <button
                  type="button"
                  onClick={() => { void navigator.clipboard.writeText(usuario).then(() => { setCopiadoUsr(true); toast.success('Usuario copiado al portapapeles'); window.setTimeout(() => setCopiadoUsr(false), 1400); }).catch(() => toast.error('No pudimos copiar al portapapeles')); }}
                  className="shrink-0 rounded-lg border border-slate-200 p-1.5 text-brand-muted transition hover:border-brand-cyan hover:text-brand-cyan"
                  aria-label="Copiar usuario"
                  title="Copiar usuario"
                >
                  {copiadoUsr ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                </button>
              </div>
            ) : (
              <p className="mt-1 text-sm text-brand-muted">—</p>
            )}
          </div>
          {/* Contraseña */}
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[10px] font-bold uppercase tracking-wide text-brand-muted">Contraseña</p>
            {tienePassword ? (
              <div className="mt-1 flex items-center justify-between gap-2">
                <code className="truncate text-sm font-semibold text-brand-ink">
                  {revelada && ver ? pwd : '••••••••••'}
                </code>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void revelar()}
                    disabled={revelando}
                    className="rounded-lg border border-slate-200 p-1.5 text-brand-muted transition hover:border-brand-cyan hover:text-brand-cyan disabled:opacity-50"
                    aria-label={ver ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                    title={ver ? 'Ocultar' : 'Mostrar'}
                  >
                    {revelando ? <Loader2 size={14} className="animate-spin" /> : ver ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copiarPwd()}
                    disabled={revelando}
                    className="rounded-lg border border-slate-200 p-1.5 text-brand-muted transition hover:border-brand-cyan hover:text-brand-cyan disabled:opacity-50"
                    aria-label="Copiar contraseña"
                    title="Copiar contraseña"
                  >
                    {copiadoPwd ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                  </button>
                </div>
              </div>
            ) : (
              <p className="mt-1 text-sm text-brand-muted">Te la asignamos en breve</p>
            )}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={() => void abrirPortal()}>
            <ExternalLink size={15} /> Abrir el Portal {periodo.anios}
          </Button>
          <Button variant="secondary" onClick={() => void copiarUsuarioYAbrir()}>
            <Copy size={14} /> Copiar usuario y abrir
          </Button>
        </div>
        <p className="mt-2 inline-flex items-center gap-1 text-[11px] text-brand-muted">
          <Lock size={11} /> Tu contraseña viaja cifrada y sólo se muestra cuando la pedís.
        </p>
      </div>
    </section>
  );
}

async function writeClipboard(text: string, setCopied: (v: boolean) => void) {
  try {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    toast.success('Contraseña copiada al portapapeles');
    window.setTimeout(() => setCopied(false), 1400);
  } catch {
    toast.error('No pudimos copiar al portapapeles');
  }
}

// ───────────────────────── Estado: solicitud en curso ─────────────────────────
// H2 (§6 F4): copy credential-aware. Sólo prometemos "usuario y contraseña" cuando
// hay una credencial en camino (`credPendiente` = propuesta de gestoría pendiente).
// Para una DDJJ que gestionamos/presentamos sin asignar credencial al cliente (ej.
// presentación externa), el copy es neutral: la gestión avanza, sin prometer un
// acceso que podría no venir. Ambos casos se disparan por el mismo estado 'en_curso'.
function EnCurso({ credPendiente }: { credPendiente: boolean }) {
  if (credPendiente) {
    return (
      <section className="rounded-2xl border border-brand-orange/40 bg-orange-50/50 p-5">
        <p className="kicker inline-flex items-center gap-1.5 text-brand-orange"><Clock size={13} /> En preparación</p>
        <h2 className="mt-1 font-display text-xl font-bold text-brand-ink">Estamos preparando tu acceso</h2>
        <p className="mt-2 text-sm text-brand-ink/85">
          Ya estamos trabajando en tu Declaración Jurada. En cuanto tengamos listo el acceso al Portal de DDJJ, te vas a
          encontrar acá el usuario y la contraseña. Te avisamos ni bien esté.
        </p>
        <Link to="/portal/gestiones" className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-brand-cyan hover:underline">
          Ver el estado de tu gestión <ArrowRight size={14} />
        </Link>
      </section>
    );
  }
  return (
    <section className="rounded-2xl border border-brand-cyan/30 bg-brand-cyan-pale/20 p-5">
      <p className="kicker inline-flex items-center gap-1.5 text-brand-cyan"><Clock size={13} /> En gestión</p>
      <h2 className="mt-1 font-display text-xl font-bold text-brand-ink">Estamos gestionando tu Declaración Jurada</h2>
      <p className="mt-2 text-sm text-brand-ink/85">
        Gestión Global está trabajando en tu DDJJ anual. Te vamos informando cada avance en tu portal; por ahora no
        tenés que hacer nada de tu lado.
      </p>
      <Link to="/portal/gestiones" className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-brand-cyan hover:underline">
        Ver el estado de tu gestión <ArrowRight size={14} />
      </Link>
    </section>
  );
}

// ───────────────────────── Estado: sin servicio (entrada comercial) ─────────────────────────
function SinServicio() {
  return (
    <section className="relative overflow-hidden rounded-2xl border-2 border-brand-cyan/30 bg-gradient-to-br from-white via-white to-brand-cyan-pale/40 p-5 shadow-sm">
      <TrianglesAccent position="top-right" size={110} tone="cyan" density="soft" className="opacity-20" />
      <div className="relative">
        <p className="kicker inline-flex items-center gap-1.5 text-brand-teal"><Sparkles size={13} /> Un peso menos</p>
        <h2 className="mt-1 font-display text-xl font-bold text-brand-ink">Dejanos tu DDJJ a nosotros</h2>
        <p className="mt-2 text-sm text-brand-ink/85">
          La Declaración Jurada anual lleva tiempo: muchos pasos por cada consorcio, documentación, cargas sociales,
          seguros, proveedores y juicios. En Gestión Global <strong>la hacemos por vos</strong> y te acompañamos hasta presentarla.
        </p>
        <ul className="mt-3 space-y-1.5 text-sm text-brand-ink/85">
          <li className="flex items-start gap-2"><Check size={15} className="mt-0.5 shrink-0 text-brand-cyan" /> Acceso al Portal de DDJJ con credenciales listas.</li>
          <li className="flex items-start gap-2"><Check size={15} className="mt-0.5 shrink-0 text-brand-cyan" /> Carga acompañada y revisión paso a paso.</li>
          <li className="flex items-start gap-2"><Check size={15} className="mt-0.5 shrink-0 text-brand-cyan" /> Avisos antes del vencimiento para no llegar tarde.</li>
        </ul>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <a href="/formulario/ddjj-anual?origen=portal" target="_blank" rel="noopener noreferrer">
            <Button variant="primary"><ArrowRight size={15} /> Quiero el servicio de DDJJ</Button>
          </a>
          <Link to="/portal/nuevo">
            <Button variant="secondary">Ver todos los servicios</Button>
          </Link>
        </div>
      </div>
    </section>
  );
}

// ───────────────────────── Instructivo (period-aware, DGG-291) ─────────────────────────
function InstructivoCard({ periodo }: { periodo: DdjjPeriodo }) {
  const url = useMemo(() => periodo.instructivoUrl(), [periodo]);
  return (
    <section className="flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-cyan-pale text-brand-cyan">
          <FileText size={18} />
        </span>
        <div>
          <p className="font-display text-sm font-bold text-brand-ink">Instructivo DDJJ {periodo.anios}</p>
          <p className="text-xs text-brand-muted">
            Cómo completar tu DDJJ en {periodo.portalHost} — los {periodo.pasos} pasos, explicados.
          </p>
          {/* DGG-291 · señal de vigencia: el cliente sabe que mira la versión al día. */}
          <p className="mt-1 text-[11px] font-medium uppercase tracking-wide text-brand-muted/80">
            Actualizado: {periodo.instructivoActualizado}
          </p>
        </div>
      </div>
      <a href={url} target="_blank" rel="noopener noreferrer" className="shrink-0">
        <Button variant="secondary"><FileText size={14} /> Ver instructivo</Button>
      </a>
    </section>
  );
}

// ───────────────────────── CABA (aviso premium, sin gestoría) ─────────────────────────
function AvisoCaba() {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <p className="kicker inline-flex items-center gap-1.5 text-brand-cyan"><ShieldCheck size={13} /> Servicio premium de avisos</p>
      <h2 className="mt-1 font-display text-xl font-bold text-brand-ink">Te avisamos de tu vencimiento</h2>
      <p className="mt-2 text-sm text-brand-ink/85">
        Para la matrícula de <strong>CABA</strong>, Gestión Global te acompaña con el <strong>aviso de vencimiento de tu
        Declaración Jurada</strong> para que no se te pase ninguna fecha. La gestoría y el aplicativo de carga de DDJJ son
        exclusivos de la Provincia de Buenos Aires, así que la presentación la hacés vos ante tu registro.
      </p>
      <p className="mt-2 text-sm text-brand-muted">
        ¿Tenés también matrícula en Provincia? Escribinos y sumamos la gestoría completa.
      </p>
    </section>
  );
}

// ───────────────────────── No aplica (Neuquén / sin matrícula) ─────────────────────────
function NoAplica() {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <p className="kicker inline-flex items-center gap-1.5 text-brand-muted"><Info size={13} /> Según tu jurisdicción</p>
      <h2 className="mt-1 font-display text-xl font-bold text-brand-ink">La DDJJ anual RPAC no aplica a tu matrícula</h2>
      <p className="mt-2 text-sm text-brand-ink/85">
        La Declaración Jurada anual que gestionamos corresponde al Registro Público de Administradores de Consorcios de
        la Provincia de Buenos Aires. Si creés que debería aplicarte, cargá tu matrícula en tu ficha o escribinos y lo
        revisamos.
      </p>
      <Link to="/portal/mi-ficha" className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-brand-cyan hover:underline">
        Ir a mi ficha regulatoria <ArrowRight size={14} />
      </Link>
    </section>
  );
}

// ───────────────────────── Cuenta sin vincular ─────────────────────────
function VinculandoCuenta() {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <p className="kicker inline-flex items-center gap-1.5 text-brand-cyan"><ShieldCheck size={13} /> Un momento</p>
      <h2 className="mt-1 font-display text-xl font-bold text-brand-ink">Estamos terminando de vincular tu cuenta</h2>
      <p className="mt-2 text-sm text-brand-ink/85">
        En cuanto tu administración quede vinculada vas a ver acá tu Declaración Jurada, el vencimiento y tu acceso al Portal.
      </p>
    </section>
  );
}

export default PortalDdjjPage;
