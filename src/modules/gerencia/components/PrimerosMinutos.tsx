// PrimerosMinutos · checklist "Primeros 5 minutos" para nuevos gerentes (J1).
// Card colapsable en el dashboard. Se autocompleta al detectar la acción real
// (no requiere check manual obligatorio). Cliente puede hacer "ocultar" cuando
// quiera. Si vuelve, lo levanta del campo profiles.onboarding_checklist.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Circle,
  ChevronDown,
  ChevronUp,
  Users,
  Inbox,
  CalendarClock,
  Mail,
  Smartphone,
  X,
  Sparkles,
} from 'lucide-react';
import { TrianglesAccent } from '@/components/brand/TrianglesAccent';
import { cn } from '@/lib/cn';
import { toast } from '@/lib/toast';
import {
  getChecklist,
  setChecklistItem,
  type ChecklistKey,
  type ChecklistState,
} from '@/services/api/onboardingChecklist';
import { humanizeError } from '@/lib/errors';

interface Item {
  key: ChecklistKey;
  label: string;
  hint: string;
  to: string;
  icon: typeof Users;
}

const ITEMS: Item[] = [
  {
    key: 'crear_cliente',
    label: 'Crear tu primer cliente',
    hint: 'Una administración con su CUIT y datos fiscales.',
    to: '/gerencia/clientes',
    icon: Users,
  },
  {
    key: 'registrar_tramite',
    label: 'Registrar un trámite',
    hint: 'Matriculación, renovación RPAC, DDJJ — lo que tengas a mano.',
    to: '/gerencia/tramites',
    icon: Inbox,
  },
  {
    key: 'ver_agenda',
    label: 'Mirar tu agenda de hoy',
    hint: 'Vencimientos, trámites y compromisos en un solo panel.',
    to: '/gerencia/agenda',
    icon: CalendarClock,
  },
  {
    key: 'configurar_email',
    label: 'Configurar la casilla de email',
    hint: 'Vincular Google Workspace para envíos transaccionales.',
    to: '/gerencia/configuracion/emails/templates',
    icon: Mail,
  },
  {
    key: 'instalar_pwa',
    label: 'Instalar la plataforma en tu dispositivo',
    hint: 'Acceso rápido + notificaciones push desde el dock.',
    to: '/gerencia',
    icon: Smartphone,
  },
];

export function PrimerosMinutos() {
  const [state, setState] = useState<ChecklistState | null>(null);
  const [open, setOpen] = useState(true);

  useEffect(() => {
    void (async () => {
      const r = await getChecklist();
      if (r.ok) setState(r.data);
      else setState({});
    })();
  }, []);

  const completados = useMemo(() => {
    if (!state) return 0;
    return ITEMS.filter((i) => state[i.key]).length;
  }, [state]);

  const dismissed = state?.dismissed === true;
  const done = state && completados === ITEMS.length;

  const toggle = useCallback(
    async (key: ChecklistKey, value: boolean) => {
      setState((prev) => ({ ...(prev ?? {}), [key]: value }));
      const r = await setChecklistItem(key, value);
      if (!r.ok) {
        toast.error(`No se pudo guardar: ${humanizeError(r.error)}`);
      }
    },
    [],
  );

  const dismiss = useCallback(async () => {
    setState((prev) => ({ ...(prev ?? {}), dismissed: true }));
    await setChecklistItem('dismissed', true);
  }, []);

  if (state === null) return null;
  if (dismissed) return null;
  // Si ya completó los 5 ítems y no hizo dismiss, seguimos mostrándolo apenas
  // colapsado con el resumen "5/5 listo". Una sesión más y se oculta solo.

  return (
    // DGG-278 · piel premium (tono 'brand' navy→teal), igual que los banners del
    // portal. Es un hero colapsable con checklist: el shell va oscuro y los ítems
    // como filas "glass". Lógica (toggle/dismiss/colapso/autodetección) intacta.
    <section className="relative overflow-hidden gg-chamfer bg-gradient-to-br from-brand-night via-brand-night-2 to-brand-teal text-white motion-safe:animate-fade-up">
      <TrianglesAccent
        position="top-right"
        size={160}
        tone="cyan"
        density="rich"
        className="opacity-20"
      />
      <div aria-hidden className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-white/10 blur-2xl" />
      <div className="relative flex items-start justify-between gap-3 p-4 sm:p-5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex flex-1 items-start gap-3 text-left"
        >
          <div className="grid h-11 w-11 shrink-0 place-items-center gg-chamfer-sm bg-white/10 text-brand-cyan-light ring-1 ring-white/25">
            <Sparkles size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="kicker text-brand-cyan-light">Primeros 5 minutos</p>
            <h2 className="font-display text-base uppercase leading-tight tracking-tight sm:text-lg">
              {done ? '¡Listo! Ya conocés la plataforma.' : 'Bienvenida, dejame ayudarte a arrancar'}
            </h2>
            <p className="mt-0.5 text-xs text-white/70">
              {done
                ? `Completaste los 5 pasos. Podés ocultar este panel cuando quieras.`
                : `${completados}/${ITEMS.length} pasos completados · cada uno suma para sacarle el jugo a Gestión Global.`}
            </p>
          </div>
          <span className="rounded-lg p-1.5 text-white/60 hover:bg-white/10">
            {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </span>
        </button>
        <button
          type="button"
          onClick={() => void dismiss()}
          aria-label="Ocultar checklist"
          className="rounded-md p-1.5 text-white/60 transition hover:bg-white/10 hover:text-white"
          title="Ocultar para siempre"
        >
          <X size={16} />
        </button>
      </div>

      {open && (
        <div className="relative space-y-2 px-4 pb-4 sm:px-5 sm:pb-5">
          {ITEMS.map((it) => {
            const checked = !!state[it.key];
            const Icon = it.icon;
            return (
              <div
                key={it.key}
                className={cn(
                  'group flex items-start gap-3 gg-chamfer-sm bg-white/5 p-3 ring-1 transition',
                  checked ? 'ring-emerald-300/40' : 'ring-white/10 hover:ring-white/30',
                )}
              >
                <button
                  type="button"
                  onClick={() => void toggle(it.key, !checked)}
                  aria-label={checked ? 'Desmarcar' : 'Marcar como hecho'}
                  className="shrink-0"
                >
                  {checked ? (
                    <CheckCircle2 size={22} className="text-emerald-300" />
                  ) : (
                    <Circle size={22} className="text-white/30 transition group-hover:text-brand-cyan-light" />
                  )}
                </button>
                <Link
                  to={it.to}
                  className="flex min-w-0 flex-1 items-center gap-3"
                >
                  <Icon
                    size={18}
                    className={checked ? 'text-emerald-300' : 'text-brand-cyan-light'}
                  />
                  <div className="min-w-0">
                    <p
                      className={cn(
                        'text-sm font-semibold',
                        checked ? 'text-white/40 line-through' : 'text-white',
                      )}
                    >
                      {it.label}
                    </p>
                    <p className="text-xs text-white/60">{it.hint}</p>
                  </div>
                </Link>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
