// NotasPage · emisión de notas institucionales (DGG-281).
// Una sola página parametrizada por `membrete` sirve a las dos subsecciones
// (FUNDPLATA · Gestión Global). Clona la UX de Generación CJ: header + grilla
// de historial + drawer con form (izq) y preview en vivo del PDF (der).
//
// Citas: regla 4 (queries en services/), regla 13 (DialogProvider, sin
// window.confirm/alert).

import { useEffect, useMemo, useState } from 'react';
import {
  FileSignature, PlusCircle, Download, Mail, Pencil, Trash2, Loader2, Save,
  Tag, Eye, CheckCircle2, Send, BookUser, Star,
} from 'lucide-react';
import {
  Drawer, Field, Input, Textarea, Select, Button, Skeleton, useConfirm, usePrompt,
} from '@/components/common';
import { TrianglesAccent } from '@/components/brand/TrianglesAccent';
import { IllustratedEmpty } from '@/components/brand/IllustratedEmpty';
import { toast } from '@/lib/toast';
import { humanizeError } from '@/lib/errors';
import {
  listarNotas, getNota, crearNota, actualizarNota, eliminarNota,
  subirPdfYMarcar, descargarPdf, enviarPdfPorEmail,
  listarDestinatarios, crearDestinatario, eliminarDestinatario,
  type Nota, type NotaListItem, type NotaInput, type NotaMembrete, type NotaDestinatario,
} from '@/services/api/notas';
import { MEMBRETES, renderNotaPdfBlob, descargarBlob } from '../lib/notaRender';
import { NotaPreview } from '../components/NotaPreview';

const FILE_SAFE = (s: string) => s.replace(/[^a-zA-Z0-9]+/g, '-').replace(/-+/g, '-').slice(0, 60) || 'nota';

// =========================================================================
export function NotasPage({ membrete }: { membrete: NotaMembrete }) {
  const confirm = useConfirm();
  const cfg = MEMBRETES[membrete];
  const [rows, setRows] = useState<NotaListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Nota | 'new' | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    const res = await listarNotas(membrete);
    setLoading(false);
    if (!res.ok) { toast.error('No pudimos cargar el historial', { description: humanizeError(res.error) }); return; }
    setRows(res.data);
  }
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [membrete]);

  async function openExisting(id: string) {
    setBusyId(id);
    const res = await getNota(id);
    setBusyId(null);
    if (!res.ok) { toast.error('No pudimos abrir la nota', { description: humanizeError(res.error) }); return; }
    setEditing(res.data);
  }

  async function handleDescargar(row: NotaListItem) {
    setBusyId(row.id);
    try {
      if (!row.pdf_storage_path) {
        const full = await getNota(row.id);
        if (!full.ok) { toast.error('No pudimos cargar la nota'); return; }
        const blob = await renderNotaPdfBlob(toRenderContent(full.data), membrete);
        const upload = await subirPdfYMarcar(row.id, blob);
        if (!upload.ok) { toast.error('No pudimos guardar el PDF', { description: humanizeError(upload.error) }); return; }
        descargarBlob(blob, `Nota-${FILE_SAFE(row.asunto)}.pdf`);
        toast.success('PDF generado y descargado');
        await load();
        return;
      }
      const dl = await descargarPdf(row.pdf_storage_path);
      if (!dl.ok) { toast.error('No pudimos descargar el PDF', { description: humanizeError(dl.error) }); return; }
      descargarBlob(dl.data, `Nota-${FILE_SAFE(row.asunto)}.pdf`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleEnviar(row: NotaListItem) {
    if (!row.destinatario_email) {
      toast.error('El destinatario no tiene email', { description: 'Editá la nota para agregar uno.' });
      return;
    }
    setBusyId(row.id);
    try {
      if (!row.pdf_storage_path) {
        const full = await getNota(row.id);
        if (!full.ok) { toast.error('No pudimos cargar la nota'); return; }
        const blob = await renderNotaPdfBlob(toRenderContent(full.data), membrete);
        const upload = await subirPdfYMarcar(row.id, blob);
        if (!upload.ok) { toast.error('No pudimos guardar el PDF', { description: humanizeError(upload.error) }); return; }
      }
      const send = await enviarPdfPorEmail(row.id);
      if (!send.ok) { toast.error('No pudimos enviar el email', { description: humanizeError(send.error) }); return; }
      toast.success('Enviada', { description: `PDF enviado a ${row.destinatario_email}` });
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function handleEliminar(row: NotaListItem) {
    const ok = await confirm({
      title: '¿Eliminar nota?',
      message: `Vas a eliminar la nota "${row.asunto}" y su PDF. Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    setBusyId(row.id);
    const res = await eliminarNota(row.id);
    setBusyId(null);
    if (!res.ok) { toast.error('No pudimos eliminar', { description: humanizeError(res.error) }); return; }
    toast.success('Nota eliminada');
    await load();
  }

  return (
    <div className="relative space-y-5 pb-12">
      <TrianglesAccent position="top-right" size={200} tone="cyan" density="soft" className="opacity-30" />

      <section className="card-premium relative overflow-hidden">
        <div className="relative flex flex-col gap-4 p-5 sm:flex-row sm:items-end sm:justify-between sm:p-6">
          <div>
            <p className="kicker text-brand-cyan">EMISIÓN DE NOTAS · {cfg.label.toUpperCase()}</p>
            <h1 className="font-display text-3xl font-bold text-brand-ink">
              Notas {cfg.label}
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-brand-muted">
              Componé notas institucionales con el membrete de {cfg.label} y exportalas como PDF
              listo para enviar. Sólo cargás destinatario, asunto y cuerpo: el resto se arma solo.
            </p>
          </div>
          <Button onClick={() => setEditing('new')}>
            <PlusCircle size={15} /> Nueva nota
          </Button>
        </div>
      </section>

      {loading ? (
        <div className="space-y-2">{[0,1,2].map((i) => <Skeleton key={i} className="h-16 w-full rounded-2xl" />)}</div>
      ) : rows.length === 0 ? (
        <IllustratedEmpty
          illustration="lista"
          title="Sin notas generadas"
          description={`Cuando crees tu primera nota ${cfg.label} aparecerá acá.`}
          action={<Button onClick={() => setEditing('new')}><PlusCircle size={15} /> Crear la primera</Button>}
        />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-brand-muted">
              <tr>
                <th className="px-4 py-2.5 w-[140px]">Fecha</th>
                <th className="px-4 py-2.5">Asunto</th>
                <th className="px-4 py-2.5 w-[260px]">Destinatario</th>
                <th className="px-4 py-2.5 text-right w-[200px]">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const isBusy = busyId === r.id;
                return (
                  <tr key={r.id} className="border-t border-slate-100 hover:bg-brand-zebra/30">
                    <td className="px-4 py-3 text-brand-muted tabular text-xs">
                      {new Date(r.created_at).toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: '2-digit' })}
                      <div className="text-[10px] text-brand-muted/70">
                        {new Date(r.created_at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <button type="button" onClick={() => void openExisting(r.id)}
                        className="text-left font-medium text-brand-ink transition hover:text-brand-cyan">
                        {r.asunto}
                      </button>
                      <div className="mt-1 flex gap-1.5 text-[10px]">
                        {r.pdf_generated_at && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
                            <CheckCircle2 size={9} /> PDF
                          </span>
                        )}
                        {r.last_emailed_at && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-brand-cyan-pale px-1.5 py-0.5 font-semibold text-brand-cyan ring-1 ring-inset ring-brand-cyan/30">
                            <Send size={9} /> enviado
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-brand-ink">{r.destinatario_nombre}</p>
                      {r.destinatario_email && <p className="text-[11px] text-brand-muted">{r.destinatario_email}</p>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        <ActionBtn onClick={() => void openExisting(r.id)} disabled={isBusy} title="Editar nota" tone="neutral"><Pencil size={13} /></ActionBtn>
                        <ActionBtn onClick={() => void handleDescargar(r)} disabled={isBusy} title="Descargar PDF" tone="neutral">
                          {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                        </ActionBtn>
                        <ActionBtn onClick={() => void handleEnviar(r)} disabled={isBusy || !r.destinatario_email}
                          title={r.destinatario_email ? 'Enviar por email' : 'Sin email destinatario'} tone="cyan"><Mail size={13} /></ActionBtn>
                        <ActionBtn onClick={() => void handleEliminar(r)} disabled={isBusy} title="Eliminar" tone="danger"><Trash2 size={13} /></ActionBtn>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {editing !== null && (
        <NotaEditorDrawer
          membrete={membrete}
          initial={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load(); }}
        />
      )}
    </div>
  );
}

function toRenderContent(n: Nota) {
  // Fecha PINNEADA a la emisión (created_at): re-descargar/regenerar una nota
  // vieja debe reimprimir su fecha original, no la de hoy (C#2 · DGG-281).
  return {
    lugar: n.lugar, destinatarioBloque: n.destinatario_bloque, asunto: n.asunto,
    cuerpo: n.cuerpo, fecha: new Date(n.created_at),
  };
}

// =========================================================================
function ActionBtn({ children, onClick, disabled, title, tone }: {
  children: React.ReactNode; onClick: () => void; disabled?: boolean; title: string; tone: 'neutral' | 'cyan' | 'danger';
}) {
  const cls = { neutral: 'text-brand-ink hover:bg-slate-100', cyan: 'text-brand-cyan hover:bg-brand-cyan-pale/50', danger: 'text-rose-600 hover:bg-rose-50' }[tone];
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title} aria-label={title}
      className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition disabled:opacity-30 disabled:cursor-not-allowed ${cls}`}>
      {children}
    </button>
  );
}

// =========================================================================
// Drawer de edición (form + preview)
// =========================================================================
function NotaEditorDrawer({ membrete, initial, onClose, onSaved }: {
  membrete: NotaMembrete; initial: Nota | null; onClose: () => void; onSaved: () => void;
}) {
  const confirm = useConfirm();
  const prompt = usePrompt();
  const cfg = MEMBRETES[membrete];

  const [destBloque, setDestBloque] = useState(initial?.destinatario_bloque ?? '');
  const [destNombre, setDestNombre] = useState(initial?.destinatario_nombre ?? '');
  const [destEmail, setDestEmail] = useState(initial?.destinatario_email ?? '');
  const [asunto, setAsunto] = useState(initial?.asunto ?? '');
  const [lugar, setLugar] = useState(initial?.lugar ?? 'Buenos Aires');
  const [cuerpo, setCuerpo] = useState(initial?.cuerpo ?? '');

  const [usuales, setUsuales] = useState<NotaDestinatario[]>([]);
  const [selUsual, setSelUsual] = useState('');
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);

  const isEdit = !!initial;

  useEffect(() => { void (async () => {
    const res = await listarDestinatarios();
    if (res.ok) setUsuales(res.data);
  })(); }, []);

  function applyUsual(id: string) {
    setSelUsual(id);
    const u = usuales.find((x) => x.id === id);
    if (!u) return;
    setDestBloque(u.bloque);
    setDestNombre(u.nombre);
    if (u.email) setDestEmail(u.email);
  }

  async function guardarUsual() {
    if (!destBloque.trim() || !destNombre.trim()) {
      toast.error('Completá el destinatario antes de guardarlo como usual.');
      return;
    }
    const label = await prompt({
      title: 'Guardar destinatario usual',
      message: 'Etiqueta para reconocerlo después',
      defaultValue: destNombre.trim(),
      placeholder: 'RPAC · Lic. Capasso',
      confirmLabel: 'Guardar',
    });
    if (label === null) return;
    const res = await crearDestinatario(label.trim() || destNombre.trim(), destBloque, destEmail.trim() || null);
    if (!res.ok) { toast.error('No pudimos guardar el destinatario', { description: humanizeError(res.error) }); return; }
    toast.success('Destinatario guardado');
    const list = await listarDestinatarios();
    if (list.ok) setUsuales(list.data);
    setSelUsual(res.data.id);
  }

  async function quitarUsual() {
    const u = usuales.find((x) => x.id === selUsual);
    if (!u) { toast.error('Elegí primero un destinatario usual de la lista.'); return; }
    const ok = await confirm({ title: '¿Quitar de la lista?', message: `Se quitará "${u.nombre}" de los destinatarios usuales.`, confirmLabel: 'Quitar', danger: true });
    if (!ok) return;
    const res = await eliminarDestinatario(u.id);
    if (!res.ok) { toast.error('No pudimos quitarlo', { description: humanizeError(res.error) }); return; }
    toast.success('Destinatario quitado');
    setSelUsual('');
    const list = await listarDestinatarios();
    if (list.ok) setUsuales(list.data);
  }

  function buildInput(): NotaInput {
    return {
      membrete,
      destinatario_bloque: destBloque.trim(),
      destinatario_nombre: destNombre.trim(),
      destinatario_email: destEmail.trim() || null,
      asunto: asunto.trim(),
      cuerpo: cuerpo.trim(),
      lugar: lugar.trim() || 'Buenos Aires',
    };
  }

  function validate(): string | null {
    if (!destBloque.trim()) return 'Falta el bloque del destinatario (lo que se imprime arriba).';
    if (!destNombre.trim()) return 'Falta el nombre del destinatario (para la grilla y el email).';
    if (!asunto.trim()) return 'Falta el asunto.';
    if (!cuerpo.trim()) return 'Falta el cuerpo de la nota.';
    return null;
  }

  async function handleGuardar(): Promise<Nota | null> {
    const err = validate();
    if (err) { toast.error(err); return null; }
    setSaving(true);
    const input = buildInput();
    const res = isEdit ? await actualizarNota(initial!.id, input) : await crearNota(input);
    setSaving(false);
    if (!res.ok) { toast.error('No pudimos guardar', { description: humanizeError(res.error) }); return null; }
    toast.success(isEdit ? 'Nota actualizada' : 'Nota creada');
    return res.data;
  }

  async function handleGuardarSolo() {
    const saved = await handleGuardar();
    if (saved) onSaved();
  }

  async function handleGenerarPdf() {
    const saved = await handleGuardar();
    if (!saved) return;
    setGenerating(true);
    try {
      const blob = await renderNotaPdfBlob(toRenderContent(saved), membrete);
      const upload = await subirPdfYMarcar(saved.id, blob);
      if (!upload.ok) { toast.error('PDF generado pero no se pudo guardar', { description: humanizeError(upload.error) }); return; }
      descargarBlob(blob, `Nota-${FILE_SAFE(saved.asunto)}.pdf`);
      toast.success('PDF generado y descargado');
      onSaved();
    } catch (e) {
      toast.error('Error generando PDF', { description: humanizeError(e) });
    } finally {
      setGenerating(false);
    }
  }

  const previewContent = useMemo(
    () => ({
      lugar,
      destinatarioBloque: destBloque || '(destinatario)',
      asunto: asunto || '(asunto)',
      cuerpo: cuerpo || '(cuerpo de la nota)',
      // En edición, el preview muestra la fecha de emisión original (coherente con
      // el PDF); en una nota nueva queda la de hoy (= su futura created_at).
      fecha: initial ? new Date(initial.created_at) : undefined,
    }),
    [lugar, destBloque, asunto, cuerpo, initial],
  );

  return (
    <Drawer
      open
      onClose={onClose}
      kicker={isEdit ? 'EDITANDO NOTA' : `NUEVA NOTA · ${cfg.label.toUpperCase()}`}
      title={asunto || (isEdit ? initial!.asunto : 'Sin asunto')}
      icon={<FileSignature size={18} />}
      width={1280}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-brand-muted">
            {isEdit && initial?.pdf_storage_path
              ? <span className="text-amber-600">«Guardar» sólo actualiza el texto — usá «Generar PDF» para refrescar el PDF.</span>
              : destEmail ? `Se podrá mailear a ${destEmail}` : 'Sin email destinatario — sólo PDF'}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" onClick={onClose}>Cancelar</Button>
            <Button variant="ghost" onClick={() => void handleGuardarSolo()} disabled={saving || generating}>
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Guardar
            </Button>
            <Button onClick={() => void handleGenerarPdf()} disabled={saving || generating}>
              {generating ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Generar PDF
            </Button>
          </div>
        </div>
      }
    >
      <div className="grid gap-5 lg:grid-cols-2">
        {/* Form */}
        <div className="space-y-4">
          <section className="card-premium p-5">
            <p className="kicker mb-3 flex items-center gap-1.5 text-brand-muted"><BookUser size={11} /> DESTINATARIO</p>
            <div className="space-y-3">
              <div className="flex items-end gap-2">
                <Field label="Destinatarios usuales" className="flex-1">
                  <Select value={selUsual} onChange={(e) => applyUsual(e.target.value)}>
                    <option value="">— Elegir de la lista —</option>
                    {usuales.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
                  </Select>
                </Field>
                <Button variant="ghost" type="button" onClick={() => void guardarUsual()} title="Guardar el destinatario actual como usual">
                  <Star size={13} /> Guardar
                </Button>
                {selUsual && (
                  <Button variant="ghost" type="button" onClick={() => void quitarUsual()} title="Quitar de usuales">
                    <Trash2 size={13} />
                  </Button>
                )}
              </div>
              <Field label="Bloque del destinatario (se imprime tal cual)" required
                hint="Una línea por renglón. Ej: cargo, organismo, nombre, 'S_____/_____D'.">
                <Textarea value={destBloque} onChange={(e) => setDestBloque(e.target.value)} rows={6}
                  placeholder={'Responsable Ejecutivo\nde la Unidad de Coordinación\n…\nLic. Carlos Capasso\nS____________/____________D'} />
              </Field>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Nombre (grilla / email)" required>
                  <Input value={destNombre} onChange={(e) => setDestNombre(e.target.value)} placeholder="RPAC · Lic. Capasso" />
                </Field>
                <Field label="Email (opcional)">
                  <Input type="email" value={destEmail} onChange={(e) => setDestEmail(e.target.value)} placeholder="destinatario@ejemplo.com" />
                </Field>
              </div>
            </div>
          </section>

          <section className="card-premium p-5">
            <p className="kicker mb-3 flex items-center gap-1.5 text-brand-muted"><Tag size={11} /> CONTENIDO</p>
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label="Lugar" className="sm:col-span-1">
                  <Input value={lugar} onChange={(e) => setLugar(e.target.value)} placeholder="Buenos Aires" />
                </Field>
                <Field label="Asunto" required className="sm:col-span-2">
                  <Input value={asunto} onChange={(e) => setAsunto(e.target.value)} placeholder="Propuesta de cinco becas semestrales…" />
                </Field>
              </div>
              <Field label="Cuerpo" required
                hint="Separá párrafos con una línea en blanco. Resaltá con **texto** para negrita.">
                <Textarea value={cuerpo} onChange={(e) => setCuerpo(e.target.value)} rows={14}
                  placeholder={'Nos dirigimos a ustedes…\n\nSegundo párrafo…'} style={{ minHeight: 320 }} />
              </Field>
            </div>
          </section>
        </div>

        {/* Preview */}
        <div className="space-y-3 lg:sticky lg:top-4 lg:self-start">
          <p className="kicker flex items-center gap-1.5 text-brand-cyan"><Eye size={11} /> PREVIEW EN VIVO · PDF</p>
          <div className="rounded-2xl bg-slate-100/60 p-3 ring-1 ring-slate-200">
            <NotaPreview content={previewContent} membrete={membrete} />
          </div>
        </div>
      </div>
    </Drawer>
  );
}
