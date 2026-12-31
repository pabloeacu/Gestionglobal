// ============================================================================
// DGG-295 · "Composición de costos por rubro".
//
// Muestra DÓNDE se fue la plata del período (en totales 100%): honorarios
// docentes, publicidad, infraestructura, gestión. 100% presentacional / aditivo:
// agrupa las líneas de costo ya existentes vía clasificador transparente
// (rubroCosto.ts). El total coincide con el "Total de costos" del resumen.
// Estilos inline → idéntico en pantalla y en el PDF.
// ============================================================================

import { fmtMoneda, type AtribucionListItem } from '@/services/api/partners';
import {
  clasificarRubro,
  RUBRO_COLOR,
  RUBRO_LABEL,
  RUBRO_ORDER,
  type RubroCosto,
} from '../lib/rubroCosto';

const COLOR = {
  ink: '#0f172a',
  muted: '#64748b',
  line: '#e2e8f0',
  paper: '#f8fafc',
};

interface Props {
  atribuciones: AtribucionListItem[];
  variant?: 'screen' | 'pdf';
}

function detalleDe(a: AtribucionListItem): string {
  return a.egreso_resumen ?? a.comprobante_resumen ?? a.movimiento_resumen ?? '';
}

export function RendicionCostosRubro({ atribuciones, variant = 'screen' }: Props) {
  const costos = atribuciones.filter((a) => a.tipo === 'costo');
  if (costos.length === 0) return null;

  const acc: Record<RubroCosto, { monto: number; count: number }> = {
    honorarios: { monto: 0, count: 0 },
    publicidad: { monto: 0, count: 0 },
    infraestructura: { monto: 0, count: 0 },
    gestion: { monto: 0, count: 0 },
    otros: { monto: 0, count: 0 },
  };
  for (const a of costos) {
    const r = clasificarRubro(detalleDe(a));
    acc[r].monto += Number(a.monto_base ?? 0);
    acc[r].count += 1;
  }
  const total = RUBRO_ORDER.reduce((s, r) => s + acc[r].monto, 0);
  if (total <= 0) return null;

  // Orden de presentación: por monto desc, saltando rubros vacíos.
  const filas = RUBRO_ORDER
    .map((r) => ({ rubro: r, ...acc[r], pct: (acc[r].monto / total) * 100 }))
    .filter((f) => f.monto > 0)
    .sort((a, b) => b.monto - a.monto);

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

  return (
    <section style={wrapStyle}>
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: COLOR.muted, margin: '0 0 12px 0' }}>
        Composición de costos por rubro
      </p>

      {/* Barra apilada por rubro */}
      <div style={{ display: 'flex', height: 22, borderRadius: 7, overflow: 'hidden', border: `1px solid ${COLOR.line}`, marginBottom: 14 }}>
        {filas.map((f) => (
          <div
            key={f.rubro}
            style={{ width: `${f.pct}%`, background: RUBRO_COLOR[f.rubro], minWidth: 0 }}
            title={`${RUBRO_LABEL[f.rubro]} · ${fmtMoneda(f.monto)}`}
          />
        ))}
      </div>

      {/* Tabla rubro / # / monto / % */}
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <tbody>
          {filas.map((f) => (
            <tr key={f.rubro} style={{ borderTop: `1px solid ${COLOR.line}` }}>
              <td style={{ padding: '7px 4px' }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: RUBRO_COLOR[f.rubro], flex: '0 0 auto' }} />
                  <span style={{ color: COLOR.ink }}>
                    {RUBRO_LABEL[f.rubro]}
                    <span style={{ color: COLOR.muted }}> · {f.count}</span>
                  </span>
                </span>
              </td>
              <td style={{ padding: '7px 4px', textAlign: 'right', color: COLOR.muted, fontVariantNumeric: 'tabular-nums', width: 54 }}>
                {Math.round(f.pct)}%
              </td>
              <td style={{ padding: '7px 4px', textAlign: 'right', fontWeight: 700, color: COLOR.ink, fontVariantNumeric: 'tabular-nums', width: 130 }}>
                {fmtMoneda(f.monto)}
              </td>
            </tr>
          ))}
          <tr style={{ borderTop: `2px solid ${COLOR.line}` }}>
            <td style={{ padding: '8px 4px', fontWeight: 700, color: COLOR.ink }}>Total de costos</td>
            <td />
            <td style={{ padding: '8px 4px', textAlign: 'right', fontWeight: 700, color: COLOR.ink, fontVariantNumeric: 'tabular-nums' }}>
              {fmtMoneda(total)}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}
