// DGG-284 · Modal de gerencia para prender/apagar el "modo próximamente" de un
// formulario y, opcionalmente, personalizar el copy de la pantalla de espera.
//
// Con el modo activado, la página pública del formulario muestra una pantalla
// "próximamente" con captura de email (los interesados quedan guardados y reciben
// confirmación). El formulario NO se desactiva: al apagar el modo, vuelve a
// funcionar normalmente — y los que se anotaron reciben el aviso de reapertura
// (Fase A2).

import { useEffect, useState } from 'react';
import { BellRing, Eye, Loader2, Users, Mail, CheckCircle2, Clock3 } from 'lucide-react';
import { Button, Modal } from '@/components/common';
import {
  listarInteresados,
  setModoProximamente,
  type FormularioInteresadoRow,
} from '@/services/api/formularios-admin';
import type { FormularioRow } from '@/services/api/formularios';
import { humanizeError } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/cn';

function fechaCorta(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('es-AR', {
      day: '2-digit', month: '2-digit', year: '2-digit',
    });
  } catch {
    return '';
  }
}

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

  // DGG-284 A2 · lista de interesados que dejaron su email en la pantalla de espera.
  const [interesados, setInteresados] = useState<FormularioInteresadoRow[] | null>(null);

  useEffect(() => {
    let vivo = true;
    void (async () => {
      const res = await listarInteresados(formulario.id);
      if (vivo) setInteresados(res.ok ? res.data : []);
    })();
    return () => {
      vivo = false;
    };
  }, [formulario.id]);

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
      // Honesto (E-GG-347 GAP #5): sólo prometemos el aviso si realmente hay pendientes.
      // Al reabrir forzamos activo=true, así que el form queda alcanzable si es público.
      const pendientes = (interesados ?? []).filter((i) => !i.avisado_at).length;
      toast.success('Inscripciones reabiertas', {
        description:
          formulario.publico && pendientes > 0
            ? `Avisamos por email a ${pendientes} ${pendientes === 1 ? 'persona anotada' : 'personas anotadas'}.`
            : 'El formulario público vuelve a aceptar inscripciones.',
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

        {/* DGG-284 A2 · interesados anotados para el aviso de reapertura */}
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-brand-ink">
              <Users size={13} className="text-brand-cyan" />
              Anotados para el aviso
            </span>
            {interesados === null ? (
              <Loader2 size={13} className="animate-spin text-brand-muted" />
            ) : (
              <span className="text-xs font-semibold text-brand-muted tabular-nums">
                {interesados.length}
              </span>
            )}
          </div>
          {interesados === null ? (
            <p className="px-4 py-3 text-xs text-brand-muted">Cargando…</p>
          ) : interesados.length === 0 ? (
            <p className="px-4 py-3 text-xs text-brand-muted">
              Todavía nadie dejó su correo. Cuando pauses las inscripciones, quienes se anoten en la
              pantalla de espera aparecerán acá — y recibirán un email automático al reabrir.
            </p>
          ) : (
            <ul className="max-h-48 divide-y divide-slate-50 overflow-y-auto">
              {interesados.map((it) => (
                <li key={it.id} className="flex items-center gap-2.5 px-4 py-2 text-xs">
                  <Mail size={12} className="shrink-0 text-brand-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-brand-ink">{it.email}</span>
                    {it.nombre && (
                      <span className="block truncate text-brand-muted">{it.nombre}</span>
                    )}
                  </span>
                  <span className="shrink-0 text-right text-brand-muted tabular-nums">
                    {fechaCorta(it.created_at)}
                  </span>
                  {it.avisado_at ? (
                    <span
                      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-700"
                      title={`Avisado el ${fechaCorta(it.avisado_at)}`}
                    >
                      <CheckCircle2 size={10} /> Avisado
                    </span>
                  ) : (
                    <span
                      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-700"
                      title="Recibirá el aviso automático al reabrir las inscripciones"
                    >
                      <Clock3 size={10} /> Pendiente
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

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
