// PresupuestosListPage · grilla/historial de presupuestos (Captación · DGG-282).
// Grilla server-side (paginado 50 + rango de fechas + búsqueda · DGG-124). El
// contador es el count del universo filtrado que devuelve la RPC (R19: no se
// deriva de un array parcial). Acciones por fila con spinner por-id.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from '@/lib/toast';
import { Plus, Download, Mail, Pencil, Trash2, Loader2, Search } from 'lucide-react';
import { Button, Input, Select, Paginador, PAGE_SIZE_DEFAULT, FiltroRangoFechas, useConfirm, type RangoFechas } from '@/components/common';
import {
  listPresupuestos, eliminarPresupuesto, descargarPdf, enviarPdfPorEmail,
  getPresupuesto, subirPdfYMarcar,
  type PresupuestoListItem, type PresupuestoEstado,
} from '@/services/api/presupuestos';
import { renderPresupuestoPdfBlob, descargarBlob, fmtMoney } from '../lib/presupuestoRender';

export function PresupuestosListPage() {
  const navigate = useNavigate();
  const confirm = useConfirm();

  const [rows, setRows] = useState<PresupuestoListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [searchDebounced, setSearchDebounced] = useState('');
  const [estado, setEstado] = useState<PresupuestoEstado | ''>('');
  const [rango, setRango] = useState<RangoFechas>({ desde: null, hasta: null });
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setSearchDebounced(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => { setPage(1); }, [searchDebounced, estado, rango.desde, rango.hasta]);

  const cargar = useCallback(async () => {
    setLoading(true);
    const res = await listPresupuestos({
      search: searchDebounced || null,
      estado: estado || null,
      desde: rango.desde,
      hasta: rango.hasta,
      limit: PAGE_SIZE_DEFAULT,
      offset: (page - 1) * PAGE_SIZE_DEFAULT,
    });
    if (res.ok) { setRows(res.data.rows); setTotal(res.data.total); }
    else toast.error('No se pudieron cargar los presupuestos');
    setLoading(false);
  }, [searchDebounced, estado, rango.desde, rango.hasta, page]);

  useEffect(() => { void cargar(); }, [cargar]);

  const descargar = async (r: PresupuestoListItem) => {
    setBusyId(r.id);
    try {
      if (r.pdf_storage_path) {
        const dl = await descargarPdf(r.pdf_storage_path);
        if (dl.ok) { descargarBlob(dl.data, `${r.numero}.pdf`); return; }
      }
      // Sin PDF en Storage (borrador nuevo) → generar al vuelo desde el snapshot.
      const full = await getPresupuesto(r.id);
      if (!full.ok) { toast.error('No se pudo cargar el presupuesto'); return; }
      const blob = await renderPresupuestoPdfBlob({
        numero: full.data.numero, fecha: new Date(full.data.created_at),
        dest_nombre: full.data.dest_nombre, dest_cuit: full.data.dest_cuit,
        dest_email: full.data.dest_email, dest_bloque: full.data.dest_bloque,
        snapshot: full.data.snapshot,
      });
      await subirPdfYMarcar(r.id, blob);
      descargarBlob(blob, `${r.numero}.pdf`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se pudo generar el PDF');
    } finally {
      setBusyId(null);
    }
  };

  const enviar = async (r: PresupuestoListItem) => {
    if (!r.dest_email) { toast.error('Este presupuesto no tiene email de destinatario'); return; }
    const ok = await confirm({
      title: 'Enviar por email',
      message: `Enviar ${r.numero} a ${r.dest_email}?`,
      confirmLabel: 'Enviar',
    });
    if (!ok) return;
    setBusyId(r.id);
    try {
      // Asegurar PDF en Storage antes de enviar (la edge lo adjunta desde ahí).
      if (!r.pdf_storage_path) {
        const full = await getPresupuesto(r.id);
        if (!full.ok) { toast.error('No se pudo cargar el presupuesto'); return; }
        const blob = await renderPresupuestoPdfBlob({
          numero: full.data.numero, fecha: new Date(full.data.created_at),
          dest_nombre: full.data.dest_nombre, dest_cuit: full.data.dest_cuit,
          dest_email: full.data.dest_email, dest_bloque: full.data.dest_bloque,
          snapshot: full.data.snapshot,
        });
        const up = await subirPdfYMarcar(r.id, blob);
        if (!up.ok) { toast.error('No se pudo subir el PDF'); return; }
      }
      const sent = await enviarPdfPorEmail(r.id);
      if (!sent.ok) { toast.error(sent.error.message || 'No se pudo enviar'); return; }
      toast.success(`Enviado a ${r.dest_email}`);
      void cargar();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Error al enviar');
    } finally {
      setBusyId(null);
    }
  };

  const eliminar = async (r: PresupuestoListItem) => {
    const ok = await confirm({
      title: 'Eliminar presupuesto',
      message: `Se eliminará ${r.numero} y su PDF. Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    setBusyId(r.id);
    try {
      const res = await eliminarPresupuesto(r.id);
      if (!res.ok) { toast.error('No se pudo eliminar'); return; }
      toast.success(`${r.numero} eliminado`);
      void cargar();
    } finally {
      setBusyId(null);
    }
  };

  const fmtFecha = (iso: string) => new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });

  const hayFiltros = useMemo(() => !!searchDebounced || !!estado || !!rango.desde || !!rango.hasta, [searchDebounced, estado, rango.desde, rango.hasta]);

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold uppercase tracking-wide text-brand-ink">Presupuestos</h1>
          <p className="text-sm text-brand-muted">{total} {total === 1 ? 'presupuesto' : 'presupuestos'}{hayFiltros ? ' (filtrados)' : ''}</p>
        </div>
        <Button variant="primary" onClick={() => navigate('/gerencia/presupuestos/nuevo')}>
          <Plus size={16} /> Nuevo presupuesto
        </Button>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search size={15} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-400" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por número, destinatario o email…" className="pl-8" />
        </div>
        <Select value={estado} onChange={(e) => setEstado(e.target.value as PresupuestoEstado | '')} className="w-auto">
          <option value="">Todos los estados</option>
          <option value="borrador">Borradores</option>
          <option value="emitido">Emitidos</option>
        </Select>
        <FiltroRangoFechas valor={rango} onChange={setRango} />
      </div>

      <div className="overflow-hidden rounded-sm border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-brand-muted">
              <th className="px-4 py-2.5 font-semibold">Número</th>
              <th className="px-4 py-2.5 font-semibold">Fecha</th>
              <th className="px-4 py-2.5 font-semibold">Destinatario</th>
              <th className="px-4 py-2.5 font-semibold">Servicios</th>
              <th className="px-4 py-2.5 text-right font-semibold">Total</th>
              <th className="px-4 py-2.5 font-semibold">Estado</th>
              <th className="px-4 py-2.5 text-right font-semibold">Acciones</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="px-4 py-16 text-center text-brand-muted"><Loader2 className="mx-auto animate-spin" size={20} /></td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-16 text-center text-brand-muted">
                {hayFiltros ? 'Sin resultados para el filtro.' : 'Todavía no hay presupuestos. Creá el primero.'}
              </td></tr>
            ) : (
              rows.map((r) => {
                const busy = busyId === r.id;
                return (
                  <tr key={r.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/60">
                    <td className="px-4 py-3 font-semibold tabular-nums text-brand-ink">{r.numero}</td>
                    <td className="px-4 py-3 tabular-nums text-brand-muted">{fmtFecha(r.created_at)}</td>
                    <td className="px-4 py-3">
                      <div className="text-brand-ink">{r.dest_nombre}</div>
                      {r.dest_email && <div className="text-xs text-brand-muted">{r.dest_email}</div>}
                    </td>
                    <td className="px-4 py-3 max-w-[220px]">
                      <div className="truncate text-brand-muted" title={r.servicios_resumen ?? ''}>{r.servicios_resumen ?? '—'}</div>
                      <div className="text-xs text-brand-muted">{r.cantidad_servicios} {r.cantidad_servicios === 1 ? 'ítem' : 'ítems'}</div>
                    </td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums text-brand-ink">{fmtMoney(Number(r.total))}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-block rounded-sm px-2 py-0.5 text-xs font-semibold uppercase tracking-wide ${r.estado === 'emitido' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                        {r.estado === 'emitido' ? 'Emitido' : 'Borrador'}
                      </span>
                      {r.last_emailed_at && <div className="mt-0.5 flex items-center gap-1 text-[11px] text-brand-muted"><Mail size={10} /> enviado</div>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        {busy ? (
                          <Loader2 className="animate-spin text-brand-muted" size={16} />
                        ) : (
                          <>
                            <IconBtn title="Editar" onClick={() => navigate(`/gerencia/presupuestos/${r.id}`)}><Pencil size={15} /></IconBtn>
                            <IconBtn title="Descargar PDF" onClick={() => descargar(r)}><Download size={15} /></IconBtn>
                            <IconBtn title="Enviar por email" onClick={() => enviar(r)} disabled={!r.dest_email}><Mail size={15} /></IconBtn>
                            <IconBtn title="Eliminar" onClick={() => eliminar(r)} danger><Trash2 size={15} /></IconBtn>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-4">
        <Paginador page={page} pageSize={PAGE_SIZE_DEFAULT} total={total} onPage={setPage} />
      </div>
    </div>
  );
}

function IconBtn({ children, title, onClick, disabled, danger }: { children: React.ReactNode; title: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-sm p-1.5 transition ${disabled ? 'cursor-not-allowed text-slate-300' : danger ? 'text-slate-500 hover:bg-red-50 hover:text-red-600' : 'text-slate-500 hover:bg-brand-cyan/10 hover:text-brand-cyan'}`}
    >
      {children}
    </button>
  );
}
