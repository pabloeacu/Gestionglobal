// ============================================================================
// EmailsRebotadosWidget · Dashboard gerencia (DGG-117, caso Nogueira)
//
// Banner en el Inicio cuando hay emails REBOTADOS (o con queja de spam) en los
// últimos 7 días: el cliente NO recibió lo que le mandamos (bienvenida,
// avances, cta cte) y alguien tiene que actuar (verificar la casilla o
// corregir el mail de acceso desde su ficha). Mismo patrón que
// PagosInformadosWidget, tono ROSA (alerta de entregabilidad).
//   · Vacío/cargando → no renderiza nada.
//   · Cada rebote linkea a la ficha del cliente (o a Comunicaciones si el
//     envío no tiene administración asociada).
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MailX, ChevronRight, Ban, ArrowRight } from 'lucide-react';
import { PremiumBanner, premiumCtaClass } from '@/modules/portal/components/premiumBanner';
import { listarRebotesRecientes, descartarEmail, type ReboteReciente } from '@/services/api/emails';
import { clasificarCausaRebote } from '@/lib/rebotes';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { useCardDismiss } from '@/hooks/useCardDismiss';
import { useConfirm } from '@/components/common';
import { toast } from '@/lib/toast';
import { humanizeError } from '@/lib/errors';

export function EmailsRebotadosWidget({ limit = 5 }: { limit?: number }) {
  const [items, setItems] = useState<ReboteReciente[]>([]);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);
  const confirm = useConfirm();

  const load = useCallback(async () => {
    const res = await listarRebotesRecientes();
    if (!mountedRef.current) return;
    setLoading(false);
    if (res.ok) setItems(res.data);
  }, []);

  // DGG-224 · Descartar una casilla muerta (rebote de casilla inexistente):
  // la suprime "hard" → no se gastan más envíos en ella (ni de servicio ni de
  // novedades). Para un typo recuperable, en cambio, el gerente entra a la ficha
  // (el link de la fila) y corrige el mail. Reactivable desde Correos suprimidos.
  const handleDescartar = useCallback(
    async (email: string) => {
      const okc = await confirm({
        title: 'Descartar casilla',
        message: `¿Dejar de enviar correos a ${email}? Es una casilla que rebota (muchas veces inexistente); no gastaremos más envíos en ella — ni de servicio ni de novedades. Si fue un error de tipeo, mejor corregí el mail desde la ficha. Podés reactivarla luego en Configuración → Correos suprimidos.`,
        confirmLabel: 'Descartar',
        danger: true,
      });
      if (!okc) return;
      const res = await descartarEmail(email);
      if (!res.ok) {
        toast.error('No pudimos descartar la casilla', { description: humanizeError(res.error) });
        return;
      }
      toast.success('Casilla descartada · no le enviaremos más');
      void load();
    },
    [confirm, load],
  );

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  // El harvester marca rebotes cada 30 min; refrescamos si sent_emails cambia
  // (si la tabla no está en la publicación realtime, el load inicial alcanza).
  useRealtimeRefresh(['sent_emails'], load);

  // E-GG-158 · la X oculta el card hasta que aparezca un rebote NUEVO
  // (posterior al descarte). El gerente decide cuándo dejar de verlo.
  const { dismissedAt, dismiss } = useCardDismiss('gg.dismiss.rebotes');
  // Usamos evento_at (= COALESCE(bounced_at, enviado_at) en la RPC, siempre
  // no-nulo) en vez de bounced_at: las quejas de spam ('complained') llegan con
  // bounced_at NULL y, con el criterio viejo, quedaban silenciadas del banner
  // para siempre (0 > dismissedAt = false). Hallazgo de la auditoría §6.
  const nuevos = items.filter((r) => Date.parse(r.evento_at) > dismissedAt);

  if (loading || nuevos.length === 0) return null;

  const total = nuevos.length;
  const visibles = nuevos.slice(0, limit);

  return (
    <PremiumBanner
      tone="urgente"
      icon={<MailX size={20} />}
      kicker="Emails rebotados · últimos 7 días"
      ariaLabel="Emails rebotados"
      title={
        <>
          <span key={total} className="tabular-nums">{total}</span>{' '}
          {total === 1 ? 'email no llegó a destino' : 'emails no llegaron a destino'}
        </>
      }
      onDismiss={dismiss}
      dismissLabel="Ocultar hasta que haya rebotes nuevos"
      actions={
        <Link to="/gerencia/configuracion/emails/cola" className={premiumCtaClass('urgente')}>
          Ver todos los envíos{total > visibles.length ? ` (${total}${total >= 20 ? '+' : ''})` : ''}
          <ArrowRight size={14} />
        </Link>
      }
    >
      <p className="text-white/80">
        El cliente no recibió lo que le enviamos. Verificá su casilla o corregí su
        mail de acceso desde la ficha.
      </p>
      <ul className="mt-3 space-y-1.5">
        {visibles.map((r) => {
          const causa = clasificarCausaRebote(r.error_msg, r.estado);
          return (
            <li key={r.id} className="flex items-start gap-2 gg-chamfer-sm bg-white/5 p-1.5 ring-1 ring-white/10">
              <Link
                to={r.administracion_id ? `/gerencia/clientes/${r.administracion_id}` : '/gerencia/configuracion/emails/cola'}
                title="Ir a la ficha para verificar o corregir el mail"
                className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded px-1 py-1 transition hover:bg-white/10"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-white">
                    {r.administracion_nombre ?? r.to_email}
                    {r.estado === 'complained' && (
                      <span className="ml-1.5 rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-rose-100">
                        queja de spam
                      </span>
                    )}
                  </p>
                  <p className="truncate text-xs text-white/60">
                    {r.to_email}
                    {r.asunto ? ` · ${r.asunto}` : ''}
                  </p>
                  <p className="mt-0.5 text-[11px] leading-snug text-rose-100/90">
                    {r.estado === 'complained' ? (
                      <span className="text-white/60">{causa.probable}</span>
                    ) : (
                      <>
                        <span className="font-semibold text-rose-100">{causa.etiqueta}</span>
                        <span className="text-white/60"> · {causa.probable}</span>
                      </>
                    )}
                  </p>
                </div>
                <ChevronRight
                  size={16}
                  className="shrink-0 text-white/50 transition group-hover:translate-x-0.5 group-hover:text-white"
                />
              </Link>
              <button
                type="button"
                onClick={() => void handleDescartar(r.to_email)}
                title="Descartar: dejar de enviar a esta casilla (inexistente / rebota)"
                className="inline-flex shrink-0 items-center gap-1 gg-chamfer-sm border border-white/25 bg-white/5 px-2 py-1 text-[11px] font-semibold text-white/90 transition hover:bg-white/15"
              >
                <Ban size={12} /> Descartar
              </button>
            </li>
          );
        })}
      </ul>
    </PremiumBanner>
  );
}
