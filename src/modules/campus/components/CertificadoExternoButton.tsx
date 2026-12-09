// ============================================================================
// CertificadoExternoButton · DGG-279 (pedido de Pablo)
//
// Acción de gerencia para cursos cuyo certificado lo emite un TERCERO (p.ej.
// GESTAR), no Gestión Global. Es la MISMA acción detrás de las 3 "puertas"
// (banner de egresados, trámite, pestaña Alumnos): sube el PDF del diploma y
// llama a cert_externo_entregar(), que registra la entrega reusando todo el
// circuito (banner, 30 días de gracia, cierre automático del trámite) sin
// falsificar un certificado de marca GG.
//
// Un clic: elegir PDF → confirmar → subir + registrar. La RPC además deja la
// línea de tracking 'diploma_emitido' con el PDF si el trámite no la tiene.
// ============================================================================
import { useRef, useState, type ChangeEvent } from 'react';
import { Loader2, UploadCloud } from 'lucide-react';
import { useConfirm } from '@/components/common/DialogProvider';
import { toast } from '@/lib/toast';
import { certExternoEntregar } from '@/services/api/campus';
import { humanizeError } from '@/lib/errors';
import { cn } from '@/lib/cn';

interface Props {
  matriculaId: string;
  /** Nombre de la entidad emisora (p.ej. 'GESTAR'), sólo para el copy del diálogo. */
  emisor?: string | null;
  alumnoNombre?: string;
  /** ISO. Default hoy. Para backfill se pasaría la fecha real de entrega. */
  fechaEntrega?: string;
  onDone?: () => void;
  className?: string;
  label?: string;
}

export function CertificadoExternoButton({
  matriculaId,
  emisor,
  alumnoNombre,
  fechaEntrega,
  onDone,
  className,
  label,
}: Props) {
  const confirm = useConfirm();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // permite re-elegir el mismo archivo
    if (!file) return;
    if (file.type && file.type !== 'application/pdf') {
      toast.error('El certificado tiene que ser un PDF');
      return;
    }
    const entidad = emisor?.trim() || 'la entidad certificante';
    const ok = await confirm({
      title: 'Registrar entrega del certificado',
      message: `Vas a registrar la entrega del certificado emitido por ${entidad}${
        alumnoNombre ? ` a ${alumnoNombre}` : ''
      }. Esto adjunta el diploma, lo publica en "Mis certificados" del alumno, arranca los 30 días de acceso al campus y habilita el cierre del trámite. ¿Confirmás?`,
      confirmLabel: 'Registrar entrega',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await certExternoEntregar(matriculaId, file, fechaEntrega);
      if (!r.ok) {
        toast.error(`No se pudo registrar la entrega: ${humanizeError(r.error)}`);
        return;
      }
      toast.success('Certificado entregado ✓');
      onDone?.();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf"
        className="hidden"
        onChange={(e) => void onFile(e)}
      />
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={busy}
        className={cn('inline-flex items-center gap-1.5', className)}
      >
        {busy ? <Loader2 size={14} className="animate-spin" /> : <UploadCloud size={14} />}
        {label ?? 'Certificado entregado'}
      </button>
    </>
  );
}
