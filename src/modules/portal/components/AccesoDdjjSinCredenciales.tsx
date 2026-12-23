// ============================================================================
// AccesoDdjjSinCredenciales · DGG-293 — cuadro de acceso para el cliente PBA que
// TODAVÍA no tiene cargadas sus credenciales del Portal de DDJJ.
//
// Pablo (caso Lopreiato): al pasar de solapa el cliente sin credenciales no veía
// ningún botón ni pista → experiencia confusa. Mostrar los botones de acceso
// directo tampoco sirve: el Portal de DDJJ es un prestador EXTERNO con credenciales
// DISTINTAS a las de Gestión Global; si ve un login puede repetir las de GG y
// recibir error. La solución: un cuadro premium con DOS caminos claros —
//   A) "Todavía no las tenés" → completá el formulario de DDJJ (ya precargado
//      porque sos cliente) para que preparemos tu acceso.
//   B) "Ya las tenés" → cargalas vos mismo en un modal → quedan guardadas en la
//      MISMA tabla cifrada (una sola fuente) → el launcher aparece al instante.
// Con una nota de ecosistema (con estilo y sutileza) que aclara que el acceso al
// Portal de DDJJ NO es el mismo que el de Gestión Global, sin que parezca "otro lado".
//
// Escribe por `autocargarCredencialDdjj` (RPC owner-gated, R12): el cliente sólo
// puede cargar las de su propia administración. No se auto-avisa (la RPC sella los
// avisos). Al éxito, `onCargada()` dispara el re-fetch del padre → estado 'asignada'.
// ============================================================================
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  KeyRound, ArrowRight, Check, Sparkles, Lock, Loader2, Info,
} from 'lucide-react';
import { Button, Modal, Field, Input, PasswordRevealInput } from '@/components/common';
import { TrianglesAccent } from '@/components/brand/TrianglesAccent';
import { toast } from '@/lib/toast';
import { humanizeError } from '@/lib/errors';
import { autocargarCredencialDdjj, type DdjjPeriodo } from '@/services/api/ddjj';

interface Props {
  adminId: string;
  /** Período activo (lengüeta) — para nombrar el host del portal en el copy. */
  periodo: DdjjPeriodo;
  /** El cliente ya tiene historial de DDJJ presentadas (ajusta el encabezado). */
  yaCliente: boolean;
  /** Se llama tras cargar con éxito → el padre re-fetchea y aparece el launcher. */
  onCargada: () => void;
}

export function AccesoDdjjSinCredenciales({ adminId, periodo, yaCliente, onCargada }: Props) {
  const [modalOpen, setModalOpen] = useState(false);

  return (
    <>
      <section className="relative overflow-hidden rounded-2xl border-2 border-brand-cyan/30 bg-gradient-to-br from-brand-cyan-pale/40 via-white to-white p-5 shadow-sm">
        <TrianglesAccent position="top-right" size={120} tone="cyan" density="soft" className="opacity-20" />
        <div className="relative">
          <p className="kicker inline-flex items-center gap-1.5 text-brand-teal">
            <KeyRound size={13} /> Tu acceso al Portal de DDJJ
          </p>
          <h2 className="mt-1 font-display text-xl font-bold text-brand-ink">
            {yaCliente ? 'Activá tu acceso al Portal de DDJJ' : 'Empecemos con tu Declaración Jurada'}
          </h2>
          <p className="mt-2 text-sm text-brand-ink/85">
            Para presentar tu DDJJ ante el RPAC usás el <strong>Portal de Declaraciones Juradas</strong>{' '}
            (<strong className="text-brand-ink">{periodo.portalHost}</strong>), que tiene su propio usuario y
            contraseña. Elegí por dónde seguir y te acompañamos en todo el camino.
          </p>

          {/* DOS CAMINOS */}
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* A · todavía no tiene credenciales → formulario de DDJJ (precargado) */}
            <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-4">
              <p className="kicker inline-flex items-center gap-1.5 text-brand-cyan">
                <Sparkles size={13} /> Todavía no las tenés
              </p>
              <p className="mt-1.5 flex-1 text-sm text-brand-ink/85">
                Completá el <strong>formulario de DDJJ</strong> y nosotros preparamos tu acceso al Portal.
                Como ya sos cliente, <strong>viene con tus datos precargados</strong>.
              </p>
              <a
                href="/formulario/ddjj-anual?origen=portal"
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3"
              >
                <Button variant="primary" className="w-full justify-center">
                  Completar el formulario <ArrowRight size={15} />
                </Button>
              </a>
            </div>

            {/* B · ya tiene credenciales → cargalas acá (modal) */}
            <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-4">
              <p className="kicker inline-flex items-center gap-1.5 text-brand-teal">
                <KeyRound size={13} /> Ya las tenés
              </p>
              <p className="mt-1.5 flex-1 text-sm text-brand-ink/85">
                Si ya recibiste tu usuario y contraseña del Portal de DDJJ, <strong>cargalos acá</strong> y
                activás el acceso directo al instante.
              </p>
              <Button
                variant="secondary"
                className="mt-3 w-full justify-center"
                onClick={() => setModalOpen(true)}
              >
                <KeyRound size={14} /> Cargar mis credenciales
              </Button>
            </div>
          </div>

          {/* Nota de ecosistema: el acceso al Portal de DDJJ ≠ el de Gestión Global */}
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-brand-cyan/15 bg-brand-cyan-pale/25 p-3">
            <Info size={15} className="mt-0.5 shrink-0 text-brand-cyan" />
            <p className="text-[13px] leading-relaxed text-brand-ink/80">
              Un detalle: el acceso al <strong>Portal de DDJJ</strong> es propio de ese sistema y{' '}
              <strong>no es el mismo</strong> que usás para entrar a Gestión Global. Es una pieza más de tu
              ecosistema — y la tenés toda a mano desde acá.
            </p>
          </div>

          {!yaCliente && (
            <>
              <ul className="mt-4 space-y-1.5 text-sm text-brand-ink/85">
                <li className="flex items-start gap-2"><Check size={15} className="mt-0.5 shrink-0 text-brand-cyan" /> Carga acompañada y revisión paso a paso.</li>
                <li className="flex items-start gap-2"><Check size={15} className="mt-0.5 shrink-0 text-brand-cyan" /> Avisos antes del vencimiento para no llegar tarde.</li>
              </ul>
              {/* Cross-sell (restaurado de SinServicio tras auditoría R15-adyacente). */}
              <Link
                to="/portal/nuevo"
                className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-brand-cyan hover:underline"
              >
                Ver todos los servicios <ArrowRight size={14} />
              </Link>
            </>
          )}
        </div>
      </section>

      <CargarMisCredencialesModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        adminId={adminId}
        periodo={periodo}
        onCargada={onCargada}
      />
    </>
  );
}

// ───────────────────────── Modal de auto-carga (cliente) ─────────────────────────
function CargarMisCredencialesModal({
  open, onClose, adminId, periodo, onCargada,
}: {
  open: boolean;
  onClose: () => void;
  adminId: string;
  periodo: DdjjPeriodo;
  onCargada: () => void;
}) {
  const [usuario, setUsuario] = useState('');
  const [password, setPassword] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [tocado, setTocado] = useState(false);

  const usuarioVacio = usuario.trim().length === 0;
  const passwordVacio = password.length === 0;
  const invalido = usuarioVacio || passwordVacio;

  function resetYCerrar() {
    setUsuario(''); setPassword(''); setTocado(false);
    onClose();
  }

  async function guardar() {
    setTocado(true);
    if (invalido) return;
    setGuardando(true);
    const r = await autocargarCredencialDdjj({ administracionId: adminId, usuario, password });
    setGuardando(false);
    if (!r.ok) {
      toast.error('No pudimos guardar tus credenciales', { description: humanizeError(r.error) });
      return;
    }
    toast.success('¡Listo! Tus credenciales quedaron cargadas');
    // limpiar antes de cerrar (no dejar el secreto en memoria del form)
    setUsuario(''); setPassword(''); setTocado(false);
    onClose();
    onCargada(); // el padre re-fetchea → aparece el launcher con el acceso directo
  }

  return (
    <Modal
      open={open}
      onClose={resetYCerrar}
      kicker="Portal de DDJJ"
      icon={<KeyRound size={18} />}
      title="Cargá tus credenciales del Portal de DDJJ"
      width={460}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={resetYCerrar} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={() => void guardar()} disabled={guardando}>
            {guardando ? <><Loader2 size={15} className="animate-spin" /> Guardando…</> : <><Check size={15} /> Aceptar</>}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Aclaración de ecosistema, dentro del modal (con sutileza) */}
        <div className="flex items-start gap-2 rounded-xl border border-brand-cyan/15 bg-brand-cyan-pale/25 p-3">
          <Info size={15} className="mt-0.5 shrink-0 text-brand-cyan" />
          <p className="text-[13px] leading-relaxed text-brand-ink/80">
            Son el usuario y la contraseña del <strong>Portal de DDJJ</strong>{' '}
            (<strong className="text-brand-ink">{periodo.portalHost}</strong>) —{' '}
            <strong>no</strong> los de tu cuenta de Gestión Global.
          </p>
        </div>

        <Field label="Usuario del Portal de DDJJ" required error={tocado && usuarioVacio ? 'Completá el usuario.' : null}>
          <Input
            value={usuario}
            onChange={(e) => setUsuario(e.target.value)}
            placeholder="Tu usuario del Portal"
            aria-label="Usuario del Portal de DDJJ"
            autoComplete="off"
            spellCheck={false}
            invalid={tocado && usuarioVacio}
            disabled={guardando}
          />
        </Field>

        <Field label="Contraseña del Portal de DDJJ" required error={tocado && passwordVacio ? 'Completá la contraseña.' : null}>
          <PasswordRevealInput
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Tu contraseña del Portal"
            aria-label="Contraseña del Portal de DDJJ"
            invalid={tocado && passwordVacio}
            disabled={guardando}
          />
        </Field>

        <p className="flex items-center gap-1.5 text-[11px] text-brand-muted">
          <Lock size={11} /> Se guardan cifradas. Sólo vos y Gestión Global pueden verlas.
        </p>
      </div>
    </Modal>
  );
}

export default AccesoDdjjSinCredenciales;
