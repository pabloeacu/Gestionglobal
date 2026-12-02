// ============================================================================
// AlarmasHoyWidget · Bloque A (obs 5)
//
// Muestra las alarmas de tracking que vencen hoy o están vencidas. Con botón
// "Postergar" rápido (3 / 5 / 10 días hábiles) para reprogramar in-line sin
// salir del dashboard.
// ============================================================================
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, Clock, AlertTriangle, ChevronRight, Loader2, Eye, Send } from 'lucide-react';
import { Skeleton } from '@/components/common';
import { EmailPreviewModal } from '@/components/common/EmailPreviewModal';
import { toast } from '@/lib/toast';
import { humanizeError } from '@/lib/errors';
import { listarAlarmasHoy } from '@/services/api/dashboard';
import { postergarAlarmaLinea, getUltimoEnvioClienteId } from '@/services/api/trackings';
import { InsistirClienteModal } from '@/modules/trackings/components/InsistirClienteModal';
import { PremiumBanner } from '@/modules/portal/components/premiumBanner';

interface AlarmaHoy {
  linea_id: string;
  tramite_id: string;
  tramite_codigo: string;
  tramite_titulo: string;
  categoria: string;
  descripcion: string;
  alerta_en: string;
  vencida: boolean;
  postergada_veces: number;
}

export function AlarmasHoyWidget() {
  const [items, setItems] = useState<AlarmaHoy[]>([]);
  const [loading, setLoading] = useState(true);
  const [postergandoId, setPostergandoId] = useState<string | null>(null);
  // DGG-133 · poder de insistencia: ojito (último mail al cliente) + avioncito
  // (recordatorio visible con texto libre) directo desde la alarma.
  const [previewEnvioId, setPreviewEnvioId] = useState<string | null>(null);
  const [insistir, setInsistir] = useState<AlarmaHoy | null>(null);
  const [buscandoMailId, setBuscandoMailId] = useState<string | null>(null);

  async function verUltimoMail(a: AlarmaHoy) {
    setBuscandoMailId(a.linea_id);
    const res = await getUltimoEnvioClienteId(a.tramite_id);
    setBuscandoMailId(null);
    if (!res.ok) {
      toast.error('No pudimos buscar el último mail', { description: humanizeError(res.error) });
      return;
    }
    if (!res.data) {
      toast.info('Este trámite todavía no tiene mails enviados al cliente.');
      return;
    }
    setPreviewEnvioId(res.data);
  }

  async function cargar() {
    setLoading(true);
    const res = await listarAlarmasHoy();
    setLoading(false);
    if (!res.ok) {
      console.warn('alarmas_hoy', res.error.message);
      return;
    }
    setItems(res.data as unknown as AlarmaHoy[]);
  }

  useEffect(() => {
    void cargar();
  }, []);

  async function postergar(lineaId: string, dias: number) {
    setPostergandoId(lineaId);
    const res = await postergarAlarmaLinea(lineaId, dias);
    setPostergandoId(null);
    if (!res.ok) {
      toast.error('No pudimos postergar', { description: humanizeError(res.error) });
      return;
    }
    toast.success(`Postergada +${dias} días hábiles`);
    void cargar();
  }

  if (loading) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <Skeleton className="mb-3 h-6 w-40 rounded" />
        <div className="space-y-2">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-12 rounded-lg" />
          ))}
        </div>
      </section>
    );
  }

  const vencidas = items.filter((i) => i.vencida).length;
  const hoy = items.length - vencidas;

  if (items.length === 0) {
    return (
      <section data-gg-alarm className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <header className="mb-3 flex items-center justify-between"><span data-gg-secico className="hidden" aria-hidden><Bell size={21} strokeWidth={1.7} /></span>
          <div>
            <p className="kicker text-brand-cyan">Alarmas de hoy</p>
            <h3 className="font-display text-lg font-bold text-brand-ink">
              Sin pendientes para hoy
            </h3>
          </div>
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-emerald-50 text-emerald-600">
            <Bell size={18} />
          </span>
        </header>
        <p className="text-sm text-brand-muted">
          No hay seguimientos vencidos ni que cierren hoy.
        </p>
      </section>
    );
  }

  return (
    <>
      <PremiumBanner
        tone="urgente"
        icon={vencidas > 0 ? <AlertTriangle size={20} /> : <Bell size={20} />}
        kicker="Alarmas de hoy"
        ariaLabel="Alarmas de hoy"
        title={
          <>
            {vencidas > 0 ? `${vencidas} ${vencidas === 1 ? 'vencida' : 'vencidas'}` : ''}
            {vencidas > 0 && hoy > 0 ? ' · ' : ''}
            {hoy > 0 ? `${hoy} ${hoy === 1 ? 'para hoy' : 'para hoy'}` : ''}
          </>
        }
      >
        <p className="text-white/80">Postergá o entrá al trámite a resolverlas.</p>
        <ul className="mt-3 space-y-1.5">
          {items.map((a) => (
            <li key={a.linea_id} className="gg-chamfer-sm bg-white/5 p-1.5 ring-1 ring-white/10">
              <div className="flex items-start justify-between gap-3">
                <Link
                  to={`/gerencia/trackings/${a.tramite_id}`}
                  className="group min-w-0 flex-1 rounded px-1 py-1 transition hover:bg-white/10"
                >
                  <div className="flex items-center gap-1.5">
                    {a.vencida && (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-white/15 px-1.5 py-0.5 text-[10px] font-bold uppercase text-rose-100">
                        <Clock size={9} /> Vencida
                      </span>
                    )}
                    <p className="truncate text-sm font-medium text-white">
                      {a.tramite_titulo}
                    </p>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-white/60">
                    <span className="font-mono">{a.tramite_codigo}</span> ·{' '}
                    {a.descripcion.slice(0, 100)}
                    {a.descripcion.length > 100 ? '…' : ''}
                    {a.postergada_veces > 0 && (
                      <span className="ml-1 italic text-amber-100">
                        · postergada {a.postergada_veces}x
                      </span>
                    )}
                  </p>
                </Link>
                <div className="flex shrink-0 items-center gap-1">
                  {postergandoId === a.linea_id ? (
                    <Loader2 className="h-3 w-3 animate-spin text-white/60" />
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void verUltimoMail(a)}
                        disabled={buscandoMailId === a.linea_id}
                        className="grid h-6 w-6 place-items-center gg-chamfer-sm border border-white/25 bg-white/5 text-white/90 transition hover:bg-white/15 disabled:opacity-40"
                        title="Ver el último mail enviado al cliente"
                      >
                        {buscandoMailId === a.linea_id
                          ? <Loader2 size={11} className="animate-spin" />
                          : <Eye size={11} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => setInsistir(a)}
                        className="grid h-6 w-6 place-items-center gg-chamfer-sm border border-white/25 bg-white/5 text-white/90 transition hover:bg-white/15"
                        title="Insistir al cliente (recordatorio con email + tracking)"
                      >
                        <Send size={11} />
                      </button>
                      {[3, 5, 10].map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => void postergar(a.linea_id, d)}
                          className="gg-chamfer-sm border border-white/25 bg-white/5 px-2 py-1 text-[11px] font-semibold text-white/90 transition hover:bg-white/15"
                          title={`Postergar ${d} días hábiles`}
                        >
                          +{d}d
                        </button>
                      ))}
                    </>
                  )}
                  <ChevronRight size={12} className="ml-0.5 shrink-0 text-white/50" />
                </div>
              </div>
            </li>
          ))}
        </ul>
      </PremiumBanner>

      <EmailPreviewModal
        open={previewEnvioId !== null}
        envioId={previewEnvioId}
        onClose={() => setPreviewEnvioId(null)}
      />
      {insistir && (
        <InsistirClienteModal
          open
          onClose={() => setInsistir(null)}
          tramiteId={insistir.tramite_id}
          tramiteTitulo={insistir.tramite_titulo}
          alarmaLineaId={insistir.linea_id}
          onDone={() => void cargar()}
        />
      )}
    </>
  );
}
