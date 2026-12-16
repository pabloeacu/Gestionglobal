import { ChevronRight, Copy, Rocket } from 'lucide-react';
import { Modal } from '@/components/common';
import { cn } from '@/lib/cn';

// DGG-283 · Selector de modo de copia. Un único botón "Copiar" en la tarjeta
// del curso abre este modal, que ofrece las dos funciones con su descripción:
//   1) Duplicar curso completo (copia borrador, sin alumnos)
//   2) Duplicar para preventa  (sin videos, no visible, auto-publica por fecha)
// Elegir "preventa" abre el wizard con los datos extra a completar.
export function CopiarCursoModal({
  open,
  curso,
  onClose,
  onCompleto,
  onPreventa,
}: {
  open: boolean;
  curso: { id: string; titulo: string } | null;
  onClose: () => void;
  onCompleto: () => void;
  onPreventa: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      kicker="Campus"
      title="Copiar curso"
      icon={<Copy size={18} />}
      width={540}
    >
      <div className="space-y-3">
        {curso && (
          <p className="text-sm text-brand-muted">
            Elegí cómo querés copiar{' '}
            <strong className="text-brand-ink">“{curso.titulo}”</strong>.
          </p>
        )}
        <OpcionCopia
          icon={<Copy size={18} />}
          titulo="Duplicar curso completo"
          descripcion="Copia borrador y sin alumnos. Queda no visible para que la edites y la publiques cuando quieras."
          onClick={onCompleto}
        />
        <OpcionCopia
          icon={<Rocket size={18} />}
          titulo="Duplicar para preventa"
          descripcion="Sin videos y no visible, con examen candado y auto-publicación por fecha. Para abrir la preventa del año que viene."
          destacado
          onClick={onPreventa}
        />
      </div>
    </Modal>
  );
}

function OpcionCopia({
  icon,
  titulo,
  descripcion,
  onClick,
  destacado = false,
}: {
  icon: React.ReactNode;
  titulo: string;
  descripcion: string;
  onClick: () => void;
  destacado?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'group flex w-full items-start gap-3 rounded-xl border p-4 text-left transition',
        destacado
          ? 'border-brand-cyan/40 bg-brand-cyan/5 hover:border-brand-cyan hover:bg-brand-cyan/10'
          : 'border-slate-200 bg-white hover:border-brand-cyan hover:bg-brand-cyan/5',
      )}
    >
      <span
        className={cn(
          'mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-lg transition',
          destacado
            ? 'bg-brand-cyan/15 text-brand-cyan'
            : 'bg-slate-100 text-brand-ink group-hover:bg-brand-cyan/10 group-hover:text-brand-cyan',
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-display text-sm font-semibold text-brand-ink">
          {titulo}
        </span>
        <span className="mt-0.5 block text-xs leading-relaxed text-brand-muted">
          {descripcion}
        </span>
      </span>
      <ChevronRight
        size={16}
        className="mt-1 shrink-0 text-slate-300 transition group-hover:text-brand-cyan"
      />
    </button>
  );
}
