import { useEffect, useState } from 'react';
import { CalendarClock, Rocket } from 'lucide-react';
import { Button, Drawer, Field, Input } from '@/components/common';
import { toast } from '@/lib/toast';
import { duplicarCursoPreventa } from '@/services/api/campus';
import { humanizeError } from '@/lib/errors';

// DGG-283 · Wizard de "Duplicar para preventa". Toma un curso base y abre la
// preventa del año siguiente: clona el esqueleto íntegro SIN videos, con el
// examen "candado" y auto-publicación por fecha. Los alumnos se pueden matricular
// desde ya (card de expectativa) y entran recién cuando el curso se publica.
// Argentina no tiene DST → el offset es fijo -03:00; convertimos la fecha
// (YYYY-MM-DD) a las 00:00 hora Argentina.
function toIsoAR(dateStr: string): string {
  return `${dateStr}T00:00:00-03:00`;
}

export function DuplicarPreventaWizard({
  open,
  curso,
  onClose,
  onCreated,
}: {
  open: boolean;
  curso: { id: string; titulo: string } | null;
  onClose: () => void;
  onCreated: (newId: string) => void;
}) {
  const [titulo, setTitulo] = useState('');
  const [publicar, setPublicar] = useState('');
  const [examen, setExamen] = useState('');
  const [fin, setFin] = useState('');
  const [programaFile, setProgramaFile] = useState<File | null>(null);
  const [bannerFile, setBannerFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  // Al abrir, precargamos el título base (Pablo le agrega el año) y limpiamos.
  useEffect(() => {
    if (open && curso) {
      setTitulo(curso.titulo);
      setPublicar('');
      setExamen('');
      setFin('');
      setProgramaFile(null);
      setBannerFile(null);
      setSaving(false);
    }
  }, [open, curso]);

  async function crear() {
    if (!curso) return;
    const t = titulo.trim();
    if (!t) return toast.error('Poné un título para el curso de preventa.');
    if (!publicar) return toast.error('Falta la fecha de inicio / publicación.');
    if (!examen) return toast.error('Falta la fecha de habilitación del examen.');
    if (!fin) return toast.error('Falta la fecha de fin del curso.');
    if (new Date(fin) <= new Date(publicar)) {
      return toast.error('La fecha de fin debe ser posterior a la de inicio.');
    }
    if (new Date(examen) < new Date(publicar)) {
      return toast.error('La fecha del examen no puede ser anterior al inicio del curso.');
    }

    setSaving(true);
    const res = await duplicarCursoPreventa({
      cursoId: curso.id,
      titulo: t,
      publicarAt: toIsoAR(publicar),
      fechaExamen: toIsoAR(examen),
      despublicarAt: toIsoAR(fin),
      programaFile,
      bannerFile,
    });
    setSaving(false);
    if (!res.ok) {
      toast.error(`No pudimos crear la preventa: ${humanizeError(res.error)}`);
      return;
    }
    if (res.data.uploadWarning) toast.warning(res.data.uploadWarning);
    toast.success('Curso de preventa creado. Abriendo para que lo revises…');
    onCreated(res.data.id);
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      kicker="Campus · Preventa"
      title="Duplicar para preventa"
      description={
        curso
          ? `Abrí la preventa a partir de “${curso.titulo}”.`
          : 'Abrí la preventa de un curso.'
      }
      icon={<Rocket size={18} />}
      width={600}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={crear} loading={saving}>
            <Rocket size={14} /> Crear curso de preventa
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Qué va a hacer — expectativa clara antes de crear. */}
        <div className="rounded-xl border border-brand-cyan/30 bg-brand-cyan/5 p-3 text-xs leading-relaxed text-brand-ink">
          <p className="mb-1 flex items-center gap-1.5 font-semibold text-brand-cyan">
            <CalendarClock size={13} /> Qué crea este asistente
          </p>
          Una copia íntegra del programa (módulos, clases, examen, condiciones,
          bibliografía, material y encuesta) <strong>sin los videos</strong> (se
          graban nuevos), <strong>sin alumnos</strong> y{' '}
          <strong>no visible</strong>: podés matricular en preventa desde ya, pero
          los alumnos entran recién cuando el curso se publica en la fecha de
          inicio. El examen queda con habilitación futura (candado) hasta que le
          pongas la fecha real.
        </div>

        <Field label="Título del curso" hint="Acordate de agregar el año (ej. “… 2027”).">
          <Input
            value={titulo}
            onChange={(e) => setTitulo(e.target.value)}
            placeholder="Curso Integral… 2027"
            autoFocus
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field
            label="Fecha de inicio"
            hint="Día en que se publica y los matriculados pueden entrar."
          >
            <Input type="date" value={publicar} onChange={(e) => setPublicar(e.target.value)} />
          </Field>
          <Field
            label="Fecha del examen"
            hint="Habilitación del examen (podés ajustarla después)."
          >
            <Input type="date" value={examen} onChange={(e) => setExamen(e.target.value)} />
          </Field>
          <Field label="Fecha de fin" hint="Día en que finaliza el curso.">
            <Input type="date" value={fin} onChange={(e) => setFin(e.target.value)} />
          </Field>
        </div>

        <Field
          label="Programa (PDF) — opcional"
          hint="Si no lo subís ahora, lo cargás después desde el editor del curso."
        >
          <input
            type="file"
            accept="application/pdf"
            onChange={(e) => setProgramaFile(e.target.files?.[0] ?? null)}
            className="block w-full text-sm text-brand-muted file:mr-3 file:rounded-lg file:border-0 file:bg-brand-cyan/10 file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-brand-cyan hover:file:bg-brand-cyan/20"
          />
        </Field>

        <Field
          label="Banner / flyer — opcional"
          hint="Si no lo subís ahora, lo cargás después desde el editor del curso."
        >
          <input
            type="file"
            accept="image/*"
            onChange={(e) => setBannerFile(e.target.files?.[0] ?? null)}
            className="block w-full text-sm text-brand-muted file:mr-3 file:rounded-lg file:border-0 file:bg-brand-cyan/10 file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-brand-cyan hover:file:bg-brand-cyan/20"
          />
        </Field>
      </div>
    </Drawer>
  );
}
