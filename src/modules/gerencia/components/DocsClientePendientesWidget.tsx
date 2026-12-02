// ============================================================================
// DocsClientePendientesWidget · Dashboard gerencia (#4, reporte JL docx2)
//
// "Cuando el cliente envía documentación no nos aparece aviso en el Inicio del
//  panel" (sí en la campanita y en el trámite). El Inicio son widgets sobre
// tablas de dominio; la gestoría ya tiene el suyo (AportesGestoriaWidget). Este
// es el espejo para la doc del cliente: banner EN VIVO cuando hay pedidos de
// documentación abiertos con archivos/datos subidos esperando revisión.
//   · Keyea por item 'subido' (no por "enviado a revisión") → también muestra
//     la subida PARCIAL / en tandas (#5), sin depender del botón del cliente.
//   · Vacío → no renderiza nada. Tono cian para distinguirlo del violeta gestoría.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileCheck2, ChevronRight, ArrowRight } from 'lucide-react';
import { fetchDocsClientePendientes, type DocPendienteCliente } from '@/services/api/trackings';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { useCardDismiss } from '@/hooks/useCardDismiss';
import { PremiumBanner, premiumCtaClass } from '@/modules/portal/components/premiumBanner';

export function DocsClientePendientesWidget({ limit = 5 }: { limit?: number }) {
  const [items, setItems] = useState<DocPendienteCliente[]>([]);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    const res = await fetchDocsClientePendientes();
    if (!mountedRef.current) return;
    setLoading(false);
    if (res.ok) setItems(res.data);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  // Tiempo real: cambios en pedidos/items de documentación re-fetchean.
  useRealtimeRefresh(['tramite_pedidos_doc', 'tramite_pedidos_doc_items'], load);

  // E-GG-158 · la X oculta el card hasta que haya documentación NUEVA subida.
  const { dismissedAt, dismiss } = useCardDismiss('gg.dismiss.docsCliente');
  const nuevos = items.filter((d) => Date.parse(d.creado_at) > dismissedAt);

  if (loading || nuevos.length === 0) return null;

  const total = nuevos.length;
  const visibles = nuevos.slice(0, limit);

  return (
    <PremiumBanner
      tone="info"
      icon={<FileCheck2 size={20} />}
      kicker="Documentación del cliente · en vivo"
      ariaLabel="Documentación del cliente"
      title={
        <>
          <span key={total} className="tabular-nums">{total}</span>{' '}
          {total === 1 ? 'envío para revisar' : 'envíos para revisar'}
        </>
      }
      onDismiss={dismiss}
      dismissLabel="Ocultar hasta que haya documentación nueva"
      actions={
        <Link to="/gerencia/tramites" className={premiumCtaClass('info')}>
          Ir a Trámites{total > visibles.length ? ` (${total})` : ''}
          <ArrowRight size={14} />
        </Link>
      }
    >
      <p className="text-white/80">
        Un cliente subió documentación. Revisá y aprobá para que el trámite siga.
      </p>
      <ul className="mt-3 space-y-1.5">
        {visibles.map((d) => (
          <li key={d.pedido_id} className="flex items-start gap-2 gg-chamfer-sm bg-white/5 p-1.5 ring-1 ring-white/10">
            <Link
              to={`/gerencia/trackings/${d.tramite_id}`}
              className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded px-1 py-1 transition hover:bg-white/10"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">
                  {d.cliente_nombre ?? d.tramite_codigo}
                </p>
                <p className="truncate text-xs text-white/60">
                  {d.descripcion}
                  {d.items_subidos > 0
                    ? ` · ${d.items_subidos} archivo(s) para revisar`
                    : ''}
                </p>
              </div>
              <ChevronRight
                size={16}
                className="shrink-0 text-white/50 transition group-hover:translate-x-0.5 group-hover:text-white"
              />
            </Link>
          </li>
        ))}
      </ul>
    </PremiumBanner>
  );
}
