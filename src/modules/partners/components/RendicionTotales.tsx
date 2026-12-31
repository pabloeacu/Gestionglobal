// ============================================================================
// DGG-295 · "Resumen en totales (100%) + Puente de utilidad".
//
// Pedido de Pablo: mostrar los TOTALES, no sólo los parciales al 50%. Expone el
// camino completo del negocio FunPlata: Total ingresos − Total costos = Utilidad,
// y recién después el reparto 50/50 — que llega a la MISMA cifra que la rendición
// ya calcula línea por línea (neto). 100% presentacional / aditivo: deriva de
// campos ya guardados (total_ingresos_brutos / total_costos_brutos / neto) +
// resumen devengado (pagado/pendiente bruto). Estilos inline → idéntico en
// pantalla y en el PDF (html2canvas). Sin dependencias de charting.
// ============================================================================

import {
  fmtMoneda,
  type PartnerRendicionRow,
  type RendicionResumenPago,
} from '@/services/api/partners';

const COLOR = {
  cyan: '#0e9bc8',
  cyanText: '#0b7ea3',
  cyanSoft: '#e6f6fb',
  amber: '#f59e0b',
  amberText: '#b45309',
  emerald: '#10b981',
  emeraldText: '#047857',
  rose: '#e11d48',
  roseText: '#be123c',
  ink: '#0f172a',
  muted: '#64748b',
  line: '#e2e8f0',
  paper: '#f8fafc',
  indigo: '#6366f1',
  indigoText: '#4338ca',
};

interface Props {
  /** Sólo se leen estos 3 campos → el portal del partner puede pasar un objeto mínimo. */
  rendicion: Pick<
    PartnerRendicionRow,
    'total_ingresos_brutos' | 'total_costos_brutos' | 'neto'
  >;
  /** Resumen devengado (para la línea pagado/adeudado del costo total). Opcional. */
  resumen?: RendicionResumenPago | null;
  /** Nombre del partner para la tarjeta de su parte. */
  partnerNombre?: string | null;
  /** 'screen' agrega tarjeta con sombra suave; 'pdf' va plano para html2canvas. */
  variant?: 'screen' | 'pdf';
}

export function RendicionTotales({ rendicion, resumen, partnerNombre, variant = 'screen' }: Props) {
  const ingresos = Number(rendicion.total_ingresos_brutos ?? 0);
  const costos = Number(rendicion.total_costos_brutos ?? 0);
  const utilidad = ingresos - costos;
  const partnerShare = Number(rendicion.neto ?? 0);
  const ggShare = utilidad - partnerShare;

  const hayUtilidad = utilidad > 0;
  // clamp [0,100]: robusto para convenios no-50/50 donde la parte podría exceder la utilidad.
  const partnerPct = hayUtilidad
    ? Math.min(100, Math.max(0, Math.round((partnerShare / utilidad) * 100)))
    : null;
  const ggPct = partnerPct !== null ? 100 - partnerPct : null;

  const costoPct = ingresos > 0 ? (costos / ingresos) * 100 : 0;
  const utilPct = ingresos > 0 ? Math.max(0, (utilidad / ingresos) * 100) : 0;
  const mostrarBarra = ingresos > 0 && utilidad >= 0;

  const pagadoBruto = resumen ? Number(resumen.costo_pagado_bruto ?? 0) : null;
  const pendienteBruto = resumen ? Number(resumen.costo_pendiente_bruto ?? 0) : null;

  const wrapStyle: React.CSSProperties =
    variant === 'screen'
      ? {
          border: `1px solid ${COLOR.line}`,
          borderRadius: 14,
          background: '#ffffff',
          padding: 20,
          boxShadow: '0 1px 2px rgba(15,23,42,0.04)',
        }
      : { border: `1px solid ${COLOR.line}`, background: '#ffffff', padding: 16 };

  const utilTone = utilidad >= 0;

  // En PDF la grilla es fija (contenedor 794px, overflow:hidden → siempre entra);
  // en pantalla usa breakpoints de viewport para no desbordar en mobile (las media
  // queries de Tailwind seguirían al viewport, no al contenedor, y romperían el PDF
  // en un teléfono → por eso el PDF va con grilla inline fija).
  const grid3Props =
    variant === 'pdf'
      ? { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 16 } as React.CSSProperties }
      : { className: 'grid grid-cols-1 sm:grid-cols-3 gap-2.5 mb-4' };
  const grid2Props =
    variant === 'pdf'
      ? { style: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 } as React.CSSProperties }
      : { className: 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' };

  return (
    <section style={wrapStyle}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 14 }}>
        <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: COLOR.cyan, margin: 0 }}>
          Resumen del período · en totales (100%)
        </p>
      </div>

      {/* Puente: ingresos − costos = utilidad */}
      <div {...grid3Props}>
        <TotalCard label="Total de ingresos" value={fmtMoneda(ingresos)} />
        <TotalCard label="(−) Total de costos" value={fmtMoneda(costos)} />
        <TotalCard
          label="(=) Utilidad del período"
          value={fmtMoneda(utilidad)}
          bg={utilTone ? COLOR.cyanSoft : '#fff1f2'}
          color={utilTone ? COLOR.ink : COLOR.roseText}
          labelColor={utilTone ? COLOR.cyanText : COLOR.roseText}
        />
      </div>

      {/* Barra: cómo se compone cada $100 de ingresos */}
      {mostrarBarra && (
        <div style={{ marginBottom: pagadoBruto !== null ? 12 : 4 }}>
          <p style={{ fontSize: 11, color: COLOR.muted, margin: '0 0 7px 0' }}>Cómo se compone cada $100 de ingresos</p>
          <div style={{ display: 'flex', height: 28, borderRadius: 8, overflow: 'hidden', border: `1px solid ${COLOR.line}` }}>
            <div style={{ width: `${costoPct}%`, background: COLOR.amber, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 600, color: '#ffffff', minWidth: 0 }}>
              {costoPct >= 12 ? `Costos ${fmtPctN(costoPct)}` : ''}
            </div>
            <div style={{ width: `${utilPct}%`, background: COLOR.cyan, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 600, color: '#ffffff', minWidth: 0 }}>
              {utilPct >= 12 ? `Utilidad ${fmtPctN(utilPct)}` : ''}
            </div>
          </div>
        </div>
      )}

      {/* D-lite · del costo total, cuánto desembolsó GG y cuánto adeuda (100%) */}
      {pagadoBruto !== null && pendienteBruto !== null && (pagadoBruto > 0 || pendienteBruto > 0) && (
        <p style={{ fontSize: 11.5, color: COLOR.muted, margin: '0 0 2px 0', lineHeight: 1.5 }}>
          Del costo total, Gestión Global ya desembolsó{' '}
          <b style={{ color: COLOR.emeraldText }}>{fmtMoneda(pagadoBruto)}</b>
          {pendienteBruto > 0 && (
            <>
              {' '}y adeuda <b style={{ color: COLOR.amberText }}>{fmtMoneda(pendienteBruto)}</b>
            </>
          )}
          . Tu participación es sobre el costo total incurrido.
        </p>
      )}

      <div style={{ height: 1, background: COLOR.line, margin: '14px 0 13px 0' }} />

      {/* Reparto de la utilidad */}
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: COLOR.muted, margin: '0 0 10px 0' }}>
        {hayUtilidad ? 'Reparto de la utilidad' : 'Resultado del período'}
      </p>
      <div {...grid2Props}>
        <ShareCard
          dot={COLOR.emerald}
          nombre={partnerNombre || 'El partner'}
          pct={partnerPct}
          value={fmtMoneda(partnerShare)}
        />
        <ShareCard
          dot={COLOR.cyan}
          nombre="Gestión Global"
          pct={ggPct}
          value={fmtMoneda(ggShare)}
        />
      </div>

      {hayUtilidad && (
        <p style={{ fontSize: 10.5, color: COLOR.muted, margin: '10px 0 0 0', lineHeight: 1.5 }}>
          Es la misma cifra ({fmtMoneda(partnerShare)}) a la que la rendición ya llega repartiendo
          cada línea al 50% — acá se muestra el camino completo: ingresos − costos = utilidad, y
          recién después el reparto.
        </p>
      )}
    </section>
  );
}

function fmtPctN(n: number): string {
  return `${Math.round(n)}%`;
}

function TotalCard({
  label,
  value,
  bg,
  color,
  labelColor,
}: {
  label: string;
  value: string;
  bg?: string;
  color?: string;
  labelColor?: string;
}) {
  return (
    <div style={{ border: `1px solid ${COLOR.line}`, borderRadius: 10, background: bg ?? COLOR.paper, padding: '11px 13px' }}>
      <p style={{ fontSize: 11, color: labelColor ?? COLOR.muted, margin: '0 0 5px 0', lineHeight: 1.25 }}>{label}</p>
      <p style={{ fontSize: 19, fontWeight: 700, color: color ?? COLOR.ink, margin: 0, fontVariantNumeric: 'tabular-nums' }}>
        {value}
      </p>
    </div>
  );
}

function ShareCard({
  dot,
  nombre,
  pct,
  value,
}: {
  dot: string;
  nombre: string;
  pct: number | null;
  value: string;
}) {
  return (
    <div style={{ border: `1px solid ${COLOR.line}`, borderRadius: 10, background: '#ffffff', padding: '11px 13px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 5 }}>
        <span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: dot }} />
        <span style={{ fontSize: 12, color: COLOR.muted }}>
          {nombre}
          {pct !== null ? ` · ${pct}%` : ''}
        </span>
      </div>
      <p style={{ fontSize: 18, fontWeight: 700, color: COLOR.ink, margin: 0, fontVariantNumeric: 'tabular-nums' }}>{value}</p>
    </div>
  );
}
