import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useParams, useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { BrandLoaderScreen } from '@/components/brand/BrandLoader';

// Críticos en el árbol inicial (landing/login/layouts) → import directo.
import { LandingPage } from '@/modules/public/pages/LandingPage';
import { ComingSoonCoverPage } from '@/modules/public/pages/ComingSoonCoverPage';
import { PlataformaMuyProntoPage } from '@/modules/public/pages/PlataformaMuyProntoPage';
import { ScrollToTopOnRouteChange } from '@/components/common/ScrollToTopOnRouteChange';
import { ChunkErrorBoundary } from '@/components/common/ChunkErrorBoundary';
import { LoginPage } from '@/modules/auth/pages/LoginPage';
import { RestablecerPage } from '@/modules/auth/pages/RestablecerPage';
import { arrivedWithRecoveryHash, isPasswordRecovery } from '@/lib/supabase';
import { HealthPage } from '@/modules/public/pages/HealthPage';
import { BajaPublicaPage } from '@/modules/public/pages/BajaPublicaPage';
import { PrivacidadPage } from '@/modules/public/pages/PrivacidadPage';
// DGG-242 · medición de Meta (píxel) + consentimiento. Componentes inertes si
// no hay VITE_META_PIXEL_ID / sin consentimiento / fuera de rutas públicas.
import { MetaPixel } from '@/components/site/MetaPixel';
import { CookieConsent } from '@/components/site/CookieConsent';
import { GerenciaLayout } from '@/modules/gerencia/components/GerenciaLayout';
import { GerenciaHome } from '@/modules/gerencia/pages/GerenciaHome';
import { PortalLayout } from '@/modules/portal/components/PortalLayout';
import { PortalHome } from '@/modules/portal/pages/PortalHome';
import { getLandingCoverStatus } from '@/services/api/configGlobal';

// El resto se carga bajo demanda (lazy chunks) para bajar el bundle inicial.
const AdministracionesListPage = lazy(() => import('@/modules/clientes/pages/AdministracionesListPage').then(m => ({ default: m.AdministracionesListPage })));
const AdministracionDetailPage = lazy(() => import('@/modules/clientes/pages/AdministracionDetailPage').then(m => ({ default: m.AdministracionDetailPage })));
const ComprobantesListPage = lazy(() => import('@/modules/facturacion/pages/ComprobantesListPage').then(m => ({ default: m.ComprobantesListPage })));
const ComprobanteDetailPage = lazy(() => import('@/modules/facturacion/pages/ComprobanteDetailPage').then(m => ({ default: m.ComprobanteDetailPage })));
const PagosInformadosPage = lazy(() => import('@/modules/facturacion/pages/PagosInformadosPage').then(m => ({ default: m.PagosInformadosPage })));
const ConfiguracionLayout = lazy(() => import('@/modules/configuracion/components/ConfiguracionLayout').then(m => ({ default: m.ConfiguracionLayout })));
const EmisoresPage = lazy(() => import('@/modules/configuracion/pages/EmisoresPage').then(m => ({ default: m.EmisoresPage })));
const ArcaQueuePage = lazy(() => import('@/modules/configuracion/pages/ArcaQueuePage').then(m => ({ default: m.ArcaQueuePage })));
const TramitesListPage = lazy(() => import('@/modules/tramites/pages/TramitesListPage').then(m => ({ default: m.TramitesListPage })));
const TramitesKanbanPage = lazy(() => import('@/modules/tramites/pages/TramitesKanbanPage').then(m => ({ default: m.TramitesKanbanPage })));
const ServiciosListPage = lazy(() => import('@/modules/servicios').then(m => ({ default: m.ServiciosListPage })));
const ServicioDetailPage = lazy(() => import('@/modules/servicios').then(m => ({ default: m.ServicioDetailPage })));
const VencimientosListPage = lazy(() => import('@/modules/vencimientos').then(m => ({ default: m.VencimientosListPage })));
const VencimientosConfigPage = lazy(() => import('@/modules/vencimientos').then(m => ({ default: m.VencimientosConfigPage })));
const EmailTemplatesPage = lazy(() => import('@/modules/configuracion/pages/EmailTemplatesPage').then(m => ({ default: m.EmailTemplatesPage })));
const TrackingPlantillasPage = lazy(() => import('@/modules/configuracion/pages/TrackingPlantillasPage').then(m => ({ default: m.TrackingPlantillasPage })));
const EmailQueuePage = lazy(() => import('@/modules/configuracion/pages/EmailQueuePage').then(m => ({ default: m.EmailQueuePage })));
const CorreosSuprimidosPage = lazy(() => import('@/modules/configuracion/pages/CorreosSuprimidosPage').then(m => ({ default: m.CorreosSuprimidosPage })));
const UsuariosPage = lazy(() => import('@/modules/configuracion/pages/UsuariosPage').then(m => ({ default: m.UsuariosPage })));
const GeneracionCjPage = lazy(() => import('@/modules/configuracion/pages/GeneracionCjPage').then(m => ({ default: m.GeneracionCjPage })));
const NotasPage = lazy(() => import('@/modules/notas').then(m => ({ default: m.NotasPage })));
const EncuestasCmPage = lazy(() => import('@/modules/configuracion/pages/EncuestasCmPage').then(m => ({ default: m.EncuestasCmPage })));
const RecuperoListPage = lazy(() => import('@/modules/recupero').then(m => ({ default: m.RecuperoListPage })));
const MorososPage = lazy(() => import('@/modules/recupero').then(m => ({ default: m.MorososPage })));
const RecuperoConfigPage = lazy(() => import('@/modules/recupero').then(m => ({ default: m.RecuperoConfigPage })));
const RecuperoPlantillasPage = lazy(() => import('@/modules/recupero').then(m => ({ default: m.PlantillasPage })));
const PartnersListPage = lazy(() => import('@/modules/partners').then(m => ({ default: m.PartnersListPage })));
const PartnerDetailPage = lazy(() => import('@/modules/partners').then(m => ({ default: m.PartnerDetailPage })));
const RendicionDetailPage = lazy(() => import('@/modules/partners').then(m => ({ default: m.RendicionDetailPage })));
const CampusListPage = lazy(() => import('@/modules/campus').then(m => ({ default: m.CampusListPage })));
const CursoEditorPage = lazy(() => import('@/modules/campus').then(m => ({ default: m.CursoEditorPage })));
const CursoDetalleAlumnoPage = lazy(() => import('@/modules/campus').then(m => ({ default: m.CursoDetalleAlumnoPage })));
const MisCursosPage = lazy(() => import('@/modules/campus').then(m => ({ default: m.MisCursosPage })));
const VerificarCertificadoPage = lazy(() => import('@/modules/campus').then(m => ({ default: m.VerificarCertificadoPage })));
const CertificadoSandboxPage = lazy(() => import('@/modules/campus').then(m => ({ default: m.CertificadoSandboxPage })));
const CertificadoPlantillasPage = lazy(() => import('@/modules/campus').then(m => ({ default: m.CertificadoPlantillasPage })));
const ConstanciaPlantillasPage = lazy(() => import('@/modules/campus').then(m => ({ default: m.ConstanciaPlantillasPage })));
const ReportesHubPage = lazy(() => import('@/modules/reportes').then(m => ({ default: m.ReportesHubPage })));
const ImportadorPage = lazy(() => import('@/modules/reportes').then(m => ({ default: m.ImportadorPage })));
const CtaCteListPage = lazy(() => import('@/modules/cta_cte').then(m => ({ default: m.CtaCteListPage })));
const CtaCteDetailPage = lazy(() => import('@/modules/cta_cte').then(m => ({ default: m.CtaCteDetailPage })));
const PortalComprobantesPage = lazy(() => import('@/modules/portal/pages/PortalComprobantesPage').then(m => ({ default: m.PortalComprobantesPage })));
const PortalComprobanteDetailPage = lazy(() => import('@/modules/portal/pages/PortalComprobanteDetailPage').then(m => ({ default: m.PortalComprobanteDetailPage })));
const PortalCtaCtePage = lazy(() => import('@/modules/portal/pages/PortalCtaCtePage').then(m => ({ default: m.PortalCtaCtePage })));
const PortalConsorciosPage = lazy(() => import('@/modules/portal/pages/PortalConsorciosPage').then(m => ({ default: m.PortalConsorciosPage })));
const PortalGestionesPage = lazy(() => import('@/modules/portal/pages/PortalGestionesPage').then(m => ({ default: m.PortalGestionesPage })));
const PortalGestionDetailPage = lazy(() => import('@/modules/portal/pages/PortalGestionDetailPage').then(m => ({ default: m.PortalGestionDetailPage })));
const PortalWebinarsPage = lazy(() => import('@/modules/portal/pages/PortalWebinarsPage').then(m => ({ default: m.PortalWebinarsPage })));
const PortalEventoDetallePage = lazy(() => import('@/modules/portal/pages/PortalEventoDetallePage').then(m => ({ default: m.PortalEventoDetallePage })));
const PortalNuevoServicioPage = lazy(() => import('@/modules/portal/pages/PortalNuevoServicioPage').then(m => ({ default: m.PortalNuevoServicioPage })));
const PortalMiCuentaPage = lazy(() => import('@/modules/portal/pages/PortalMiCuentaPage').then(m => ({ default: m.PortalMiCuentaPage })));
const PortalFichaRegulatoriaPage = lazy(() => import('@/modules/portal/pages/PortalFichaRegulatoriaPage').then(m => ({ default: m.PortalFichaRegulatoriaPage })));
const PortalDdjjPage = lazy(() => import('@/modules/portal/pages/PortalDdjjPage').then(m => ({ default: m.PortalDdjjPage })));
const PerfilPage = lazy(() => import('@/modules/auth/pages/PerfilPage').then(m => ({ default: m.PerfilPage })));
const FormularioPublicoPage = lazy(() => import('@/modules/public/pages/FormularioPublicoPage').then(m => ({ default: m.FormularioPublicoPage })));
const FormulariosAdminListPage = lazy(() => import('@/modules/formularios-admin').then(m => ({ default: m.FormulariosAdminListPage })));
const FormularioBuilderPage = lazy(() => import('@/modules/formularios-admin').then(m => ({ default: m.FormularioBuilderPage })));
const FormularioVersionesPage = lazy(() => import('@/modules/formularios-admin').then(m => ({ default: m.FormularioVersionesPage })));
const FinanzasDashboardPage = lazy(() => import('@/modules/finanzas').then(m => ({ default: m.FinanzasDashboardPage })));
const ConciliacionPage = lazy(() => import('@/modules/finanzas').then(m => ({ default: m.ConciliacionPage })));
const FinanzasAdminPage = lazy(() => import('@/modules/finanzas').then(m => ({ default: m.FinanzasAdminPage })));
const FinanzasReportesPage = lazy(() => import('@/modules/finanzas').then(m => ({ default: m.FinanzasReportesPage })));
const FinanzasImportarPage = lazy(() => import('@/modules/finanzas').then(m => ({ default: m.FinanzasImportarPage })));
const ObligacionesPage = lazy(() => import('@/modules/finanzas').then(m => ({ default: m.ObligacionesPage })));
const ProveedoresPage = lazy(() => import('@/modules/finanzas').then(m => ({ default: m.ProveedoresPage })));
const WebinarsListPage = lazy(() => import('@/modules/webinars-admin').then(m => ({ default: m.WebinarsListPage })));
const WebinarDetailPage = lazy(() => import('@/modules/webinars-admin').then(m => ({ default: m.WebinarDetailPage })));
const ProspectosListPage = lazy(() => import('@/modules/webinars-admin').then(m => ({ default: m.ProspectosListPage })));
const ProspectosCaptacionPage = lazy(() => import('@/modules/webinars-admin').then(m => ({ default: m.ProspectosCaptacionPage })));
const CaptacionFederalPage = lazy(() => import('@/modules/webinars-admin').then(m => ({ default: m.CaptacionFederalPage })));
const WebinarPublicoPage = lazy(() => import('@/modules/webinars-publico/WebinarPublicoPage').then(m => ({ default: m.WebinarPublicoPage })));
const WebinarInscripcionPublicaPage = lazy(() => import('@/modules/webinars-publico/WebinarInscripcionPublicaPage').then(m => ({ default: m.WebinarInscripcionPublicaPage })));
const CampusWebinarPage = lazy(() => import('@/modules/webinars-publico/CampusWebinarPage').then(m => ({ default: m.CampusWebinarPage })));
// Ronda 5 · Flujo Maestro
const SolicitudesListPage = lazy(() => import('@/modules/solicitudes').then(m => ({ default: m.SolicitudesListPage })));
const SolicitudDetailPage = lazy(() => import('@/modules/solicitudes').then(m => ({ default: m.SolicitudDetailPage })));
// DGG-282 · Wizard de Presupuestos (Captación)
const PresupuestosListPage = lazy(() => import('@/modules/presupuestos').then(m => ({ default: m.PresupuestosListPage })));
const PresupuestoWizardPage = lazy(() => import('@/modules/presupuestos').then(m => ({ default: m.PresupuestoWizardPage })));
const TrackingDetailPage = lazy(() => import('@/modules/trackings').then(m => ({ default: m.TrackingDetailPage })));
const ModeracionPage = lazy(() => import('@/modules/trackings/pages/ModeracionPage').then(m => ({ default: m.ModeracionPage })));
const AgendaPage = lazy(() => import('@/modules/agenda').then(m => ({ default: m.AgendaPage })));
const AccesoExternoPage = lazy(() => import('@/modules/acceso-externo').then(m => ({ default: m.AccesoExternoPage })));
const PartnerPortalPage = lazy(() => import('@/modules/partner-portal/pages/PartnerPortalPage').then(m => ({ default: m.PartnerPortalPage })));
const AuditoriaPage = lazy(() => import('@/modules/auditoria').then(m => ({ default: m.AuditoriaPage })));
const ErroresRuntimePage = lazy(() => import('@/modules/errores').then(m => ({ default: m.ErroresRuntimePage })));
const AnaliticaPage = lazy(() => import('@/modules/analitica').then(m => ({ default: m.AnaliticaPage })));
const ReporteMarketingPage = lazy(() => import('@/modules/analitica').then(m => ({ default: m.ReporteMarketingPage })));
const ComunicacionesPage = lazy(() => import('@/modules/comunicaciones').then(m => ({ default: m.ComunicacionesPage })));
const SaludSistemaPage = lazy(() => import('@/modules/gerencia/pages/SaludSistemaPage').then(m => ({ default: m.SaludSistemaPage })));
const AgenteCierrePage = lazy(() => import('@/modules/gerencia/pages/AgenteCierrePage').then(m => ({ default: m.AgenteCierrePage })));
// DGG-244 · LexPH — CMS editorial (Fase 1, staff-only, a oscuras).
const LexphArticulosPage = lazy(() => import('@/modules/lexph').then(m => ({ default: m.LexphArticulosPage })));
const LexphArticuloEditorPage = lazy(() => import('@/modules/lexph').then(m => ({ default: m.LexphArticuloEditorPage })));
const LexphTagsPage = lazy(() => import('@/modules/lexph').then(m => ({ default: m.LexphTagsPage })));
const LexphEdicionPage = lazy(() => import('@/modules/lexph').then(m => ({ default: m.LexphEdicionPage })));
const LexphSuscriptoresPage = lazy(() => import('@/modules/lexph').then(m => ({ default: m.LexphSuscriptoresPage })));
// DGG-244 F3 · web pública de LexPH (import directo → chunk propio, anon no baja el CMS).
const LexphIndexPage = lazy(() => import('@/modules/lexph/public/LexphIndexPage').then(m => ({ default: m.LexphIndexPage })));
const LexphArticuloPublicoPage = lazy(() => import('@/modules/lexph/public/LexphArticuloPublicoPage').then(m => ({ default: m.LexphArticuloPublicoPage })));
const LexphTagPage = lazy(() => import('@/modules/lexph/public/LexphTagPage').then(m => ({ default: m.LexphTagPage })));
const LexphSuscripcionPage = lazy(() => import('@/modules/lexph/public/LexphSuscripcionPage').then(m => ({ default: m.LexphSuscripcionPage })));
const LexphEditorialPage = lazy(() => import('@/modules/lexph/public/LexphEditorialPage').then(m => ({ default: m.LexphEditorialPage })));

type Role = 'gerente' | 'operador' | 'administrador' | 'partner';

// 7.A · redirige rutas legacy `/gerencia/tramites/:id` al TrackingDetail
// nuevo conservando el id. Cita E-GG-01.
function TramiteLegacyRedirect() {
  const { id } = useParams<{ id: string }>();
  return <Navigate to={`/gerencia/trackings/${id ?? ''}`} replace />;
}

// Redirección por rol (P-AUTH-01). Sin sesión → landing pública.
function RoleHomeOrLanding() {
  const { loading, user, session, profileMissing, profileLoadFailed, accesoRevocado } = useAuth();
  // DGG-93 (JL #5) · Si se llegó por un link de recuperación pero Supabase Auth
  // redirigió al Site URL (raíz) en vez de /restablecer (según su allow-list),
  // lo enrutamos igual a la pantalla de restablecimiento (la sesión de recovery
  // ya está establecida en memoria por detectSessionInUrl).
  if (arrivedWithRecoveryHash() || isPasswordRecovery()) {
    return <Navigate to="/restablecer" replace />;
  }
  // DGG-27 · cortina pre-lanzamiento. Sólo se evalúa cuando el visitante es
  // anónimo (sin sesión). Los usuarios logueados bypassean siempre.
  //
  // FIX flash (E-GG-23 + E-GG-24): el bug real estaba en el useEffect, que durante
  // `loading=true` hacía `setCoverEnabled(false)`. Entre que `loading` pasaba a
  // false y la RPC `get_landing_cover_status` respondía (≈200 ms), el render
  // intermedio era `coverEnabled=false + !user` → LandingPage. ESE era el flash.
  //
  // Solución: mientras `loading=true`, no tocamos `coverEnabled` (queda en `true`
  // por default optimista o el último valor cacheado). Y para visitantes
  // anónimos saltamos el BrandLoaderScreen (blanco) y vamos directo a la cortina,
  // evitando el "fade" blanco→oscuro entre loader y cortina.
  const [coverEnabled, setCoverEnabled] = useState<boolean>(() => {
    try {
      const cached = localStorage.getItem('gg.cover.enabled');
      if (cached === 'true' || cached === 'false') return cached === 'true';
    } catch {/* ignore */}
    return true; // optimista: cubierto hasta confirmar
  });
  useEffect(() => {
    // Mientras auth carga, no tocamos coverEnabled (E-GG-24).
    if (loading) return;
    // Logueado: la cortina no aplica. Lo seteamos a false por las dudas
    // (aunque el render con `user` redirige a /gerencia o /portal y nunca
    // pasa por la rama de la cortina).
    if (session) {
      setCoverEnabled(false);
      return;
    }
    // Anónimo: traemos el valor real desde BD y refrescamos caché.
    let cancelled = false;
    void getLandingCoverStatus().then((v) => {
      if (cancelled) return;
      setCoverEnabled(v);
      try { localStorage.setItem('gg.cover.enabled', String(v)); } catch {/* ignore */}
    });
    return () => { cancelled = true; };
  }, [loading, session]);

  // Ocultamos el splash inline de index.html una vez que React decidió qué
  // mostrar. Si la decisión es "cortina", el splash y la cortina son visual-
  // mente idénticos, así que el reemplazo es invisible (no flash).
  useEffect(() => {
    if (!loading) {
      document.documentElement.setAttribute('data-app-ready', '1');
    }
  }, [loading]);

  if (loading) {
    // Para anónimos (sin sesión guardada), no tiene sentido mostrar el loader
    // blanco — ya sabemos qué vamos a renderizar (cortina o landing según
    // coverEnabled). Esto elimina la transición blanco→oscuro percibida como
    // "flash". Logueados sí ven el loader hasta que resuelva el profile.
    if (!session) {
      return coverEnabled ? <ComingSoonCoverPage /> : <LandingPage />;
    }
    return <BrandLoaderScreen />;
  }
  if (!user) {
    // Hay sesión activa pero el profile todavía no resolvió: estamos
    // completando el login. Mostrar el loader, NO la landing (evita el
    // flash de landing post-login). Sólo cae a landing si no hay sesión.
    if (session && !profileMissing && !profileLoadFailed && !accesoRevocado) return <BrandLoaderScreen />;
    if (accesoRevocado) {
      // Administrador de un cliente dado de baja (mig 0318). El signOut ya se
      // ejecutó en AuthContext; mensaje honesto en vez del portal fantasma.
      return (
        <div className="grid min-h-screen place-items-center bg-white px-6 text-center">
          <div className="max-w-sm space-y-3">
            <p className="font-display text-xl font-bold text-brand-ink">
              Tu acceso fue dado de baja.
            </p>
            <p className="text-sm text-brand-muted">
              Esta cuenta ya no tiene acceso al portal. Si creés que es un error,
              contactá a Gestión Global.
            </p>
            <a
              href="/ingresar"
              className="mt-2 inline-block rounded-full bg-gradient-to-r from-brand-cyan to-brand-blue px-5 py-2 text-sm font-medium text-white shadow-[0_8px_24px_-8px_rgba(0,158,202,0.6)] hover:from-brand-blue hover:to-brand-blue"
            >
              Volver al inicio
            </a>
          </div>
        </div>
      );
    }
    if (profileLoadFailed) {
      // Reintentos+backoff de loadProfile agotados → signOut ya fue ejecutado
      // por AuthContext. Mostramos mensaje honesto + CTA al login. Inspirado
      // en handoff MDC (1/6/2026): preferimos "sin sesión + mensaje claro"
      // antes que UI engañosa con rol falso o pantalla rara.
      return (
        <div className="grid min-h-screen place-items-center bg-white px-6 text-center">
          <div className="max-w-sm space-y-3">
            <p className="font-display text-xl font-bold text-brand-ink">
              No pudimos completar el inicio de sesión.
            </p>
            <p className="text-sm text-brand-muted">
              Verificá tu conexión a internet y volvé a ingresar. Si el
              problema persiste, contactá a soporte.
            </p>
            <a
              href="/ingresar"
              className="mt-2 inline-block rounded-full bg-gradient-to-r from-brand-cyan to-brand-blue px-5 py-2 text-sm font-medium text-white shadow-[0_8px_24px_-8px_rgba(0,158,202,0.6)] hover:from-brand-blue hover:to-brand-blue"
            >
              Volver al inicio de sesión
            </a>
          </div>
        </div>
      );
    }
    if (profileMissing) {
      return (
        <div className="grid min-h-screen place-items-center bg-white px-6 text-center">
          <div className="max-w-sm space-y-3">
            <p className="font-display text-xl font-bold text-brand-ink">
              No encontramos tu perfil.
            </p>
            <p className="text-sm text-brand-muted">
              Hablá con un gerente para activar tu acceso. Si recién te
              registraste, podés{' '}
              <button
                onClick={() => location.reload()}
                className="font-medium text-brand-cyan underline-offset-2 hover:underline"
              >
                reintentar
              </button>
              .
            </p>
          </div>
        </div>
      );
    }
    // `coverEnabled` arranca con `true` (default optimista) o el último valor
    // conocido en localStorage. El primer render YA muestra la cortina, sin
    // pasar por loader blanco intermedio.
    if (coverEnabled) return <ComingSoonCoverPage />;
    return <LandingPage />;
  }
  if (user.role === 'administrador') return <Navigate to="/portal" replace />;
  if (user.role === 'partner') return <Navigate to="/partner" replace />;
  return <Navigate to="/gerencia" replace />;
}

function Protected({
  allow,
  children,
}: {
  allow: Role[];
  children: ReactNode;
}) {
  const { loading, user, session, profileMissing, profileLoadFailed, accesoRevocado } = useAuth();
  const location = useLocation();
  if (loading) return <BrandLoaderScreen />;
  // DGG-238 (2a) · Guardamos el destino intentado (path + query + hash) para
  // que el login lo restaure tras autenticar. Sin esto, un cliente deslogueado
  // que abre el deep-link del mail de engagement (…/portal/perfil?origen=engagement)
  // perdía la ruta Y la query: el guard rebotaba a /ingresar sin memoria y el
  // login terminaba en /portal (home), nunca en la tarjeta de push. El estado
  // viaja por router (no por URL) → no es inyectable (anti open-redirect).
  if (!user) {
    // DGG-238 §6 (A#1) · Ventana post-login: hay `session` válida pero el
    // profile todavía hidrata (loadProfile es async por red; getAuthAal es
    // decode local e instantáneo, así que navigate() dispara antes de que
    // `user` esté seteado). En un deep-link DIRECTO a ruta protegida, sin esta
    // gracia el guard rebotaría a /ingresar y dejaría al usuario VARADO con
    // sesión activa. Replicamos la gracia de RoleHomeOrLanding: mientras no
    // haya un estado de error de profile, mostramos el loader y esperamos a
    // que el profile resuelva (entonces re-renderiza con `user` y entra).
    if (session && !profileMissing && !profileLoadFailed && !accesoRevocado) {
      return <BrandLoaderScreen />;
    }
    return <Navigate to="/ingresar" replace state={{ from: location }} />;
  }
  if (!allow.includes(user.role)) return <Navigate to="/" replace />;
  return <>{children}</>;
}

// DGG-238 §6 (B#15) · Captura de intención de engagement. Cuando CUALQUIER URL
// trae ?origen=engagement, la persistimos en sessionStorage apenas monta esa
// location — antes de que el guard (si el cliente está deslogueado) rebote al
// login. Es el fallback de `state.from` para flujos de login NO directos
// (reload de /ingresar, re-navegación manual): el login la consume si el
// router-state se perdió. Totalmente inerte sin ?origen=engagement.
function CaptureEngagementIntent() {
  const location = useLocation();
  useEffect(() => {
    try {
      if (new URLSearchParams(location.search).get('origen') === 'engagement') {
        sessionStorage.setItem(
          'gg.engagement.from',
          location.pathname + location.search + location.hash,
        );
      }
    } catch {
      /* sessionStorage no disponible (modo privado / bloqueado) → sin fallback */
    }
  }, [location.pathname, location.search, location.hash]);
  return null;
}

export function App() {
  // E-GG-24 follow-up: el splash de index.html sólo se ocultaba cuando
  // RoleHomeOrLanding montaba (rutas `/` y `/inicio`). Si el usuario entra
  // por `/ingresar`, `/portal`, etc., el splash quedaba pegado. Acá
  // universalizamos el signal: en cuanto React monta el App, marcamos
  // ready. El splash transiciona out con 220ms y se quita del DOM.
  useEffect(() => {
    document.documentElement.setAttribute('data-app-ready', '1');
    // PWA heartbeat: si la app corre en display-mode standalone (PWA instalada),
    // reportamos al backend para telemetría del panel Configuración → Usuarios.
    try {
      const isStandalone =
        window.matchMedia?.('(display-mode: standalone)').matches ||
        // iOS Safari legacy
        (window.navigator as unknown as { standalone?: boolean }).standalone === true;
      if (isStandalone) {
        void import('@/services/api/usuarios').then(({ reportarPwa }) => reportarPwa(true));
      }
    } catch {
      // no crítico
    }
  }, []);

  return (
    <BrowserRouter>
      {/* Reset de scroll al cambio de ruta. Sin esto, navegar desde la mitad
          de una página larga (landing, listado) a un destino nuevo deja al
          usuario en la mitad del nuevo route — el header queda oculto. */}
      <ScrollToTopOnRouteChange />
      <CaptureEngagementIntent />
      {/* DGG-242 · PageView + eventos del píxel de Meta (sólo público/anónimo/consentido). */}
      <MetaPixel />
      {/* Boundary que captura "Failed to fetch dynamically imported module"
          (típico tras un deploy nuevo cuando el bundle viejo aún está abierto
          en el browser) y fuerza un reload duro automático en vez de dejar
          la pantalla en blanco. Reportado por el usuario 2026-06-02. */}
      <ChunkErrorBoundary>
      <Suspense fallback={<BrandLoaderScreen />}>
      <Routes>
        <Route path="/" element={<RoleHomeOrLanding />} />
        {/* `/inicio` también usa el mismo guard que `/` (cortina vs landing). */}
        <Route path="/inicio" element={<RoleHomeOrLanding />} />
        <Route path="/ingresar" element={<LoginPage />} />
        {/* DGG-93 (JL #5) · Pantalla destino del link de recuperación de contraseña. */}
        <Route path="/restablecer" element={<RestablecerPage />} />
        <Route path="/health" element={<HealthPage />} />
        <Route path="/baja" element={<BajaPublicaPage />} />
        {/* DGG-242 · política de privacidad (incluye el párrafo del píxel de Meta). */}
        <Route path="/privacidad" element={<PrivacidadPage />} />
        <Route path="/formulario/:slug" element={<FormularioPublicoPage />} />
        {/* F6 (DGG-63) · Inscripción condicional a eventos (branded ó texto).
            /eventos es el nombre nuevo (online/presencial/mixto · DGG-99);
            /webinars se mantiene como alias para no romper links viejos. */}
        <Route path="/eventos" element={<WebinarInscripcionPublicaPage />} />
        <Route path="/webinars" element={<WebinarInscripcionPublicaPage />} />
        {/* E-GG-32 (Jose Luis): CTAs "Conocer/Probar la plataforma" del landing
            apuntan acá hasta que se lance la plataforma SaaS para administradores
            externos. La página NO revela el nombre interno (que cambiará). */}
        <Route path="/plataforma" element={<PlataformaMuyProntoPage />} />
        <Route path="/externo/:token" element={<AccesoExternoPage />} />
        <Route
          path="/partner"
          element={
            <Protected allow={['partner']}>
              <PartnerPortalPage />
            </Protected>
          }
        />
        <Route path="/verificar/:codigo" element={<VerificarCertificadoPage />} />
        {/* DGG-244 F3 · web pública de LexPH (gateada por flag lexph_publico_activo + noindex) */}
        <Route path="/lexph" element={<LexphIndexPage />} />
        <Route path="/lexph/confirmar" element={<LexphSuscripcionPage modo="confirmar" />} />
        <Route path="/lexph/baja" element={<LexphSuscripcionPage modo="baja" />} />
        <Route path="/lexph/tema/:tag" element={<LexphTagPage />} />
        {/* /lexph/editorial ANTES de /lexph/:slug: ruta estática no debe caer como slug (E-GG). */}
        <Route path="/lexph/editorial" element={<LexphEditorialPage />} />
        <Route path="/lexph/:slug" element={<LexphArticuloPublicoPage />} />
        <Route path="/webinar/:token" element={<WebinarPublicoPage />} />
        {/* G2 · wrapper Campus (DGG-15): mismo magic-link pero shell premium del Campus. */}
        <Route path="/campus/webinar/:token" element={<CampusWebinarPage />} />

        <Route
          path="/gerencia"
          element={
            <Protected allow={['gerente', 'operador']}>
              <GerenciaLayout />
            </Protected>
          }
        >
          <Route index element={<GerenciaHome />} />
          <Route path="clientes" element={<AdministracionesListPage />} />
          <Route path="clientes/:id" element={<AdministracionDetailPage />} />
          <Route path="facturacion" element={<ComprobantesListPage />} />
          <Route path="facturacion/pagos-informados" element={<PagosInformadosPage />} />
          <Route path="facturacion/:id" element={<ComprobanteDetailPage />} />
          <Route path="solicitudes" element={<SolicitudesListPage />} />
          <Route path="solicitudes/:id" element={<SolicitudDetailPage />} />
          {/* DGG-282 · Presupuestos (Captación) */}
          <Route path="presupuestos" element={<PresupuestosListPage />} />
          <Route path="presupuestos/nuevo" element={<PresupuestoWizardPage />} />
          <Route path="presupuestos/:id" element={<PresupuestoWizardPage />} />
          <Route path="tramites" element={<TramitesListPage />} />
          <Route path="tramites/kanban" element={<TramitesKanbanPage />} />
          {/* 7.A · ruta legacy `/gerencia/tramites/:id` redirige al
              TrackingDetail nuevo (cierre de ciclo, alarmas, recurrencia).
              El listado y kanban legacy quedan accesibles, pero el
              detalle siempre es el nuevo. */}
          <Route
            path="tramites/:id"
            element={<TramiteLegacyRedirect />}
          />
          <Route path="trackings/:id" element={<TrackingDetailPage />} />
          {/* F4 (DGG-66) · bandeja de moderación de aportes del gestor */}
          <Route path="moderacion" element={<ModeracionPage />} />
          <Route path="agenda" element={<AgendaPage />} />
          {/* Tab "Vencimientos" anidado en la Agenda (unificación temporal). */}
          <Route path="agenda/vencimientos" element={<AgendaPage initialTab="vencimientos" />} />
          <Route path="servicios" element={<ServiciosListPage />} />
          <Route path="servicios/:id" element={<ServicioDetailPage />} />
          <Route path="vencimientos" element={<VencimientosListPage />} />
          <Route path="vencimientos/configuracion" element={<VencimientosConfigPage />} />
          <Route path="cuenta-corriente" element={<CtaCteListPage />} />
          <Route path="cuenta-corriente/:adminId" element={<CtaCteDetailPage />} />
          <Route path="recupero" element={<RecuperoListPage />} />
          <Route path="recupero/morosos" element={<MorososPage />} />
          <Route path="recupero/configuracion" element={<RecuperoConfigPage />} />
          <Route path="recupero/plantillas" element={<RecuperoPlantillasPage />} />
          <Route path="partners" element={<PartnersListPage />} />
          <Route path="partners/:id" element={<PartnerDetailPage />} />
          <Route path="partners/:partnerId/rendiciones/:id" element={<RendicionDetailPage />} />
          <Route path="formularios" element={<FormulariosAdminListPage />} />
          <Route path="formularios/webinars" element={<WebinarsListPage />} />
          <Route path="formularios/webinars/:id" element={<WebinarDetailPage />} />
          <Route path="formularios/prospectos" element={<ProspectosListPage />} />
          <Route path="formularios/prospectos/captacion" element={<ProspectosCaptacionPage />} />
          <Route path="formularios/prospectos/captacion-federal" element={<CaptacionFederalPage />} />
          <Route path="formularios/:id" element={<FormularioBuilderPage />} />
          <Route path="formularios/:id/versiones" element={<FormularioVersionesPage />} />
          <Route path="finanzas" element={<FinanzasDashboardPage />} />
          <Route path="finanzas/conciliacion" element={<ConciliacionPage />} />
          <Route path="finanzas/admin" element={<FinanzasAdminPage />} />
          <Route path="finanzas/reportes" element={<FinanzasReportesPage />} />
          <Route path="finanzas/importar" element={<FinanzasImportarPage />} />
          <Route path="finanzas/obligaciones" element={<ObligacionesPage />} />
          <Route path="finanzas/proveedores" element={<ProveedoresPage />} />
          <Route path="campus" element={<CampusListPage />} />
          <Route path="campus/sandbox" element={<CertificadoSandboxPage />} />
          <Route path="campus/plantillas" element={<CertificadoPlantillasPage />} />
          <Route path="campus/plantillas-constancia" element={<ConstanciaPlantillasPage />} />
          <Route path="campus/:id" element={<CursoEditorPage />} />
          {/* DGG-281 · Emisión de Notas institucionales (aditivo) */}
          <Route path="notas/fundplata" element={<NotasPage membrete="fundplata" />} />
          <Route path="notas/gestion-global" element={<NotasPage membrete="gestion_global" />} />
          <Route path="reportes" element={<ReportesHubPage />} />
          <Route path="reportes/importador" element={<ImportadorPage />} />
          <Route path="analitica" element={<AnaliticaPage />} />
          <Route path="analitica/marketing" element={<ReporteMarketingPage />} />
          <Route path="comunicaciones" element={<ComunicacionesPage />} />
          {/* DGG-244 · LexPH — CMS editorial (staff-only; aún sin superficie pública) */}
          <Route path="contenidos" element={<LexphArticulosPage />} />
          <Route path="contenidos/edicion" element={<LexphEdicionPage />} />
          <Route path="contenidos/nuevo" element={<LexphArticuloEditorPage />} />
          <Route path="contenidos/etiquetas" element={<LexphTagsPage />} />
          <Route path="contenidos/suscriptores" element={<LexphSuscriptoresPage />} />
          <Route path="contenidos/:id" element={<LexphArticuloEditorPage />} />
          <Route path="configuracion" element={<ConfiguracionLayout />}>
            <Route index element={<Navigate to="emisores" replace />} />
            <Route path="emisores" element={<EmisoresPage />} />
            {/* DGG-31 · redirect legacy /configuracion/arca → /emisores. */}
            <Route path="arca" element={<Navigate to="../emisores" replace />} />
            <Route path="arca/cola" element={<ArcaQueuePage />} />
            <Route path="emails/templates" element={<EmailTemplatesPage />} />
            <Route path="plantillas-tracking" element={<TrackingPlantillasPage />} />
            <Route path="usuarios" element={<UsuariosPage />} />
            <Route path="generacion-cj" element={<GeneracionCjPage />} />
            <Route path="emails/cola" element={<EmailQueuePage />} />
            <Route path="emails/suprimidos" element={<CorreosSuprimidosPage />} />
            <Route path="auditoria" element={<AuditoriaPage />} />
            <Route path="errores" element={<ErroresRuntimePage />} />
            <Route path="salud-sistema" element={<SaludSistemaPage />} />
            <Route path="cierre-automatico" element={<AgenteCierrePage />} />
            <Route path="encuestas-cm" element={<EncuestasCmPage />} />
            {/* Auditoría 2026-09 (A7) · redirect de compat: el push/banner de salud
                y la fn DB health_flow_record_run apuntaban a /configuracion/salud
                (ruta inexistente → 404 en plena alerta). El redirect lo tolera. */}
            <Route path="salud" element={<Navigate to="../salud-sistema" replace />} />
          </Route>
          <Route path="perfil" element={<PerfilPage />} />
        </Route>

        <Route
          path="/portal"
          element={
            <Protected allow={['administrador']}>
              <PortalLayout />
            </Protected>
          }
        >
          <Route index element={<PortalHome />} />
          <Route path="gestiones" element={<PortalGestionesPage />} />
          <Route path="gestiones/:id" element={<PortalGestionDetailPage />} />
          <Route path="webinars" element={<PortalWebinarsPage />} />
          <Route path="eventos/:id" element={<PortalEventoDetallePage />} />
          <Route path="nuevo" element={<PortalNuevoServicioPage />} />
          <Route path="comprobantes" element={<PortalComprobantesPage />} />
          <Route
            path="comprobantes/:id"
            element={<PortalComprobanteDetailPage />}
          />
          <Route path="cuenta-corriente" element={<PortalCtaCtePage />} />
          <Route path="mi-cuenta" element={<PortalMiCuentaPage />} />
          <Route path="mi-ficha" element={<PortalFichaRegulatoriaPage />} />
          <Route path="ddjj" element={<PortalDdjjPage />} />
          <Route path="consorcios" element={<PortalConsorciosPage />} />
          <Route path="campus" element={<MisCursosPage />} />
          <Route path="campus/:slug" element={<CursoDetalleAlumnoPage />} />
          <Route path="perfil" element={<PerfilPage />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
      </ChunkErrorBoundary>
      {/* DGG-242 · aviso de cookies/medición (condiciona la carga del píxel). */}
      <CookieConsent />
    </BrowserRouter>
  );
}
