// ============================================================================
// ReporteMensualBanner · banner inteligente "Generá tu reporte mensual"
//   (P2-#25)
//
// Aparece en el home de gerencia los primeros días del mes nuevo,
// proponiendo generar el reporte del mes anterior. Se descarta por sesión
// o por mes (con localStorage flag "gg.reporteBanner.YYYY-MM").
//
// Comportamiento:
//   • Días 1-10 de cada mes: aparece el banner del mes anterior.
//   • Después del día 10: oculto.
//   • Si el user ya generó o descartó el reporte del mes, no vuelve a
//     aparecer hasta el mes siguiente.
//
// Filosofía: NO genera automáticamente. Sólo INVITA con un CTA atractivo.
// El usuario decide si lo arma y a quién se lo manda.
// ============================================================================

import { useEffect, useState } from 'react';
import { Sparkles, ArrowRight, BarChart3, FileText } from 'lucide-react';
import { Link } from 'react-router-dom';
import { PremiumBanner, premiumCtaClass, premiumGhostCtaClass } from '@/modules/portal/components/premiumBanner';

const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

interface ReporteMensualBannerProps {
  /** Día límite del mes (default 10). Después no se muestra. */
  diaLimite?: number;
}

function getStorageKey(mesAnterior: { y: number; m: number }): string {
  return `gg.reporteBanner.${mesAnterior.y}-${String(mesAnterior.m).padStart(2, '0')}`;
}

export function ReporteMensualBanner({ diaLimite = 10 }: ReporteMensualBannerProps) {
  const [hidden, setHidden] = useState(true);
  const [mesAnteriorLabel, setMesAnteriorLabel] = useState('');
  const [storageKey, setStorageKey] = useState('');

  useEffect(() => {
    const hoy = new Date();
    const dia = hoy.getDate();
    if (dia > diaLimite) return;

    // Mes anterior (1-12)
    const mesActual0 = hoy.getMonth();        // 0..11
    const anioActual = hoy.getFullYear();
    const mesAnt0 = mesActual0 === 0 ? 11 : mesActual0 - 1;
    const anioAnt = mesActual0 === 0 ? anioActual - 1 : anioActual;
    const label = `${MESES[mesAnt0]} ${anioAnt}`;
    const key = getStorageKey({ y: anioAnt, m: mesAnt0 + 1 });

    // Si el usuario ya lo descartó para ese mes, ocultar.
    try {
      const v = localStorage.getItem(key);
      if (v === 'dismissed' || v === 'done') return;
    } catch { /* ignore */ }

    setMesAnteriorLabel(label);
    setStorageKey(key);
    setHidden(false);
  }, [diaLimite]);

  function dismiss() {
    try {
      if (storageKey) localStorage.setItem(storageKey, 'dismissed');
    } catch { /* ignore */ }
    setHidden(true);
  }

  function markDone() {
    try {
      if (storageKey) localStorage.setItem(storageKey, 'done');
    } catch { /* ignore */ }
    setHidden(true);
  }

  if (hidden) return null;

  return (
    // DGG-278 · piel premium (PremiumBanner, tono 'brand'), igual que el portal.
    <PremiumBanner
      tone="brand"
      icon={<Sparkles size={20} />}
      kicker="Nuevo mes · reporte recomendado"
      ariaLabel="Reporte del mes pasado"
      title={<>¿Cerrás {mesAnteriorLabel}?</>}
      onDismiss={dismiss}
      dismissLabel="Ocultar hasta el próximo mes"
      actions={
        <>
          <Link to="/gerencia/cuenta-corriente" onClick={markDone} className={premiumCtaClass('brand')}>
            <BarChart3 size={14} /> Cuenta corriente <ArrowRight size={13} />
          </Link>
          <Link to="/gerencia/facturacion" onClick={markDone} className={premiumGhostCtaClass}>
            <FileText size={14} /> Facturación
          </Link>
          <Link to="/gerencia/vencimientos" onClick={markDone} className={premiumGhostCtaClass}>
            Vencimientos
          </Link>
        </>
      }
    >
      Es un buen momento para generar el reporte mensual: cuenta corriente,
      facturación y vencimientos del mes pasado, todo en PDF o XLS branded.
      <span className="mt-2 block text-[10.5px] text-white/50">
        Cada pantalla tiene su botón "Exportar PDF/XLS" con branding y filtros vivos.
        Te lo recordamos sólo los primeros 10 días del mes.
      </span>
    </PremiumBanner>
  );
}
