// DGG-284 · Modal de gerencia para prender/apagar el "modo próximamente" de un
// formulario y, opcionalmente, personalizar el copy de la pantalla de espera.
//
// Con el modo activado, la página pública del formulario muestra una pantalla
// "próximamente" con captura de email (los interesados quedan guardados y reciben
// confirmación). El formulario NO se desactiva: al apagar el modo, vuelve a
// funcionar normalmente — y los que se anotaron reciben el aviso de reapertura
// (Fase A2).

import { useState } from 'react';
import { BellRing, Eye, Loader2 } from 'lucide-react';
import { Button, Modal } from '@/components/common';
import { setModoProximamente } from '@/services/api/formularios-admin';
import type { FormularioRow } from '@/services/api/formularios';
import { humanizeError } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/cn';

const PH_TITULO = 'Las inscripciones abren en breve';
const phCuerpo = (titulo: string) =>
  `Estamos preparando la próxima edición de «${titulo}». Dejanos tu correo y vas a ser de los primeros en enterarte en cuanto se habiliten las inscripciones.`;

export function ModoProximamenteModal({
  formulario,
  onClose,
  onSaved,
}: {
  formulario: FormularioRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [activo, setActivo] = useState<boolean>(formulario.modo_proximamente ?? false);
  const [titulo, setTitulo] = useState(formulario.proximamente_titulo ?? '');
  const [cuerpo, setCuerpo] = useState(formulario.proximamente_cuerpo ?? '');
  const [guardando, setGuardando] = useState(false);

  const yaEstaba = formulario.modo_proximamente ?? false;

  async function guardar() {
    setGuardando(true);
    const res = await setModoProximamente(formulario.id, {
      modo_proximamente: activo,
      proximamente_titulo: titulo.trim() || null,
      proximamente_cuerpo: cuerpo.trim() || null,
    });
    setGuardando(false);
    if (!res.ok) {
      toast.error('No pudimos guardar', { description: humanizeError(res.error) });
      return;
    }
    if (activo && !yaEstaba) {
      toast.success('Inscripciones pausadas', {
        description: 'La página pública ahora muestra la pantalla de espera con captura de email.',
      });
    } else if (!activo && yaEstaba) {
      toast.success('Inscripciones reabiertas', {
        description: 'Se avisará por email a quienes se anotaron.',
      });
    } else {
      toast.success('Cambios guardados');
    }
    onSaved();
  }

  return (
    <Modal
      open
      onClose={onClose}
      kicker="Formularios"
      title="Modo próximamente"
      icon={<BellRing size={18} />}
      width={560}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={guardando}>
            Cancelar
          </Button>
          <Button onClick={guardar} disabled={guardando}>
            {guardando ? <Loader2 size={14} className="animate-spin" /> : null}
            Guardar
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-brand-muted">
          Pausá las inscripciones de{' '}
          <strong className="text-brand-ink">“{formulario.titulo}”</strong> sin desactivar el
          formulario. Mientras esté en modo próximamente, la página pública muestra una pantalla
          de espera con captura de email en vez del formulario.
        </p>

        {/* Switch prender/apagar */}
        <button
          type="button"
          onClick={() => setActivo((v) => !v)}
          className={cn(
            'flex w-full items-center justify-between gap-3 rounded-xl border p-3.5 text-left transition',
            activo
              ? 'border-brand-cyan bg-brand-cyan-pale/40'
              : 'border-slate-300 bg-white hover:bg-slate-50',
          )}
        >
          <span className="flex items-center gap-2.5">
            <span
              className={cn(
                'grid h-9 w-9 place-items-center rounded-lg',
                activo ? 'bg-brand-cyan text-white' : 'bg-slate-100 text-brand-muted',
              )}
            >
              <BellRing size={17} />
            </span>
            <span>
              <span className="block text-sm font-semibold text-brand-ink">
                {activo ? 'Inscripciones pausadas' : 'Inscripciones abiertas'}
              </span>
              <span className="block text-xs text-brand-muted">
                {activo
                  ? 'La gente deja su email y la avisamos al reabrir.'
                  : 'El formulario público funciona normalmente.'}
              </span>
            </span>
          </span>
          <span
            className={cn(
              'relative h-6 w-11 shrink-0 rounded-full transition',
              activo ? 'bg-brand-cyan' : 'bg-slate-300',
            )}
          >
            <span
              className={cn(
                'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all',
                activo ? 'left-[22px]' : 'left-0.5',
              )}
            />
          </span>
        </button>

        {/* Copy opcional (sólo relevante si está activo) */}
        {activo && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-brand-zebra/40 p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-brand-cyan">
              Textos de la pantalla (opcional)
            </p>
            <div>
              <label htmlFor="prox-mod-titulo" className="mb-1 block text-xs font-semibold text-brand-ink">
                Título
              </label>
              <input
                id="prox-mod-titulo"
                type="text"
                value={titulo}
                onChange={(e) => setTitulo(e.target.value)}
                placeholder={PH_TITULO}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-brand-ink outline-none transition focus:border-brand-cyan focus:ring-2 focus:ring-brand-cyan/20"
              />
            </div>
            <div>
              <label htmlFor="prox-mod-cuerpo" className="mb-1 block text-xs font-semibold text-brand-ink">
                Cuerpo
              </label>
              <textarea
                id="prox-mod-cuerpo"
                value={cuerpo}
                onChange={(e) => setCuerpo(e.target.value)}
                rows={3}
                placeholder={phCuerpo(formulario.titulo)}
                className="w-full resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm text-brand-ink outline-none transition focus:border-brand-cyan focus:ring-2 focus:ring-brand-cyan/20"
              />
            </div>
            <p className="text-xs text-brand-muted">
              Si los dejás vacíos, se usa el texto por defecto.
            </p>
          </div>
        )}

        <a
          href={`/formulario/${formulario.slug}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-cyan hover:underline"
        >
          <Eye size={13} /> Ver la página pública
        </a>
      </div>
    </Modal>
  );
}
