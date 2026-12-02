// HealthFlowsBanner · DGG-32
// Banner sticky en el layout de gerencia. Polea las alertas activas del
// health check de flujos críticos. Si hay una crítica → banner rojo arriba
// de todo el panel. Si hay warning → naranja más sutil.
//
// El usuario puede ir a Salud del sistema para ver detalle y cerrar la
// alerta manualmente. Por ahora no se puede "cerrar el banner" — solo se
// cierra cuando la alerta se resuelve (en BD).

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertOctagon, AlertTriangle, ArrowRight, ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/cn';
import {
  listHealthFlowActiveAlerts,
  labelDeCheck,
  type HealthFlowActiveAlert,
} from '@/services/api/healthFlows';

const POLL_MS = 5 * 60 * 1000; // refresh cada 5 minutos

export function HealthFlowsBanner() {
  const [alerts, setAlerts] = useState<HealthFlowActiveAlert[]>([]);

  useEffect(() => {
    let active = true;
    async function load() {
      const res = await listHealthFlowActiveAlerts();
      if (!active) return;
      if (res.ok) setAlerts(res.data);
    }
    void load();
    const id = window.setInterval(() => { void load(); }, POLL_MS);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);

  if (alerts.length === 0) return null;

  const hasCritical = alerts.some((a) => a.severity === 'critical');
  const severity = hasCritical ? 'critical' : 'warning';
  const Icon = hasCritical ? AlertOctagon : AlertTriangle;

  const message =
    alerts.length === 1
      ? `${labelDeCheck(alerts[0]!.check_key)}: ${alerts[0]!.last_error ?? 'flujo afectado'}`
      : `${alerts.length} flujos del sistema con problemas`;

  return (
    // DGG-278 · tira premium full-width (sticky del layout): degradé navy→acento
    // de la familia PremiumBanner (tonos 'urgente'/'alto'), no card chamfer porque
    // es una barra de ancho completo. Semántica por el acento (rose vs amber).
    <div
      role="alert"
      className={cn(
        'border-b border-white/10 bg-gradient-to-r text-white',
        severity === 'critical'
          ? 'from-[#2b0f18] via-brand-night to-[#6d2233]'
          : 'from-[#2a1c06] via-brand-night to-[#7a5212]',
      )}
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-3">
          <Icon
            size={18}
            className={cn('shrink-0', severity === 'critical' ? 'text-rose-200' : 'text-amber-200')}
          />
          <div className="min-w-0 text-sm text-white/90">
            <span
              className={cn(
                'font-display text-xs uppercase tracking-wider',
                severity === 'critical' ? 'text-rose-200' : 'text-amber-200',
              )}
            >
              {severity === 'critical' ? 'Alerta crítica · ' : 'Aviso del sistema · '}
            </span>
            {message}
          </div>
        </div>
        <Link
          to="/gerencia/configuracion/salud-sistema"
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 gg-chamfer-sm px-4 py-2 font-display text-xs uppercase tracking-wider transition',
            severity === 'critical'
              ? 'bg-rose-500 text-white hover:bg-rose-400'
              : 'bg-amber-400 text-brand-ink hover:bg-amber-300',
          )}
        >
          <ShieldCheck size={12} />
          Revisar Salud
          <ArrowRight size={12} />
        </Link>
      </div>
    </div>
  );
}
