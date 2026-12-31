// ============================================================================
// DGG-295 · Clasificación transparente de un costo de rendición por RUBRO.
//
// 100% presentacional / aditivo: NO toca contabilidad ni asientos. Sólo agrupa
// las líneas de costo ya existentes para que el partner lea "dónde se fue la
// plata". El mapeo es explícito y auditable (un solo lugar): si una línea cae
// en 'otros', se revisa acá. Keyword-match sobre el texto de detalle que ya
// arma el backend (egreso_resumen / comprobante_resumen / movimiento_resumen).
// ============================================================================

export type RubroCosto =
  | 'honorarios'
  | 'publicidad'
  | 'infraestructura'
  | 'gestion'
  | 'otros';

export const RUBRO_LABEL: Record<RubroCosto, string> = {
  honorarios: 'Honorarios docentes',
  publicidad: 'Publicidad y difusión',
  infraestructura: 'Infraestructura y plataforma',
  gestion: 'Gestión y administración',
  otros: 'Otros',
};

// Orden de presentación estable (no depende del monto).
export const RUBRO_ORDER: RubroCosto[] = [
  'honorarios',
  'publicidad',
  'infraestructura',
  'gestion',
  'otros',
];

// Paleta marca-nativa (hex inline → se ve idéntico en pantalla y en el PDF).
export const RUBRO_COLOR: Record<RubroCosto, string> = {
  honorarios: '#0e9bc8', // cyan
  publicidad: '#f59e0b', // amber
  infraestructura: '#10b981', // emerald
  gestion: '#6366f1', // indigo
  otros: '#94a3b8', // slate
};

// Reglas en orden de prioridad: la primera que matchea gana. Transparente a
// propósito — editar acá si Pablo quiere otros rubros / otras palabras clave.
const REGLAS: Array<{ rubro: RubroCosto; re: RegExp }> = [
  { rubro: 'publicidad', re: /facebook|consorciando|elevenlabs|publicidad|sponsoreo|espacio publicitario/i },
  { rubro: 'infraestructura', re: /zoom|supabase|vercel|hosting|base de datos/i },
  { rubro: 'gestion', re: /gastos administrativos|administrativos y de gesti[oó]n/i },
  { rubro: 'honorarios', re: /dictado de clase|servicios prestados|clase sincr[oó]nica/i },
];

export function clasificarRubro(detalle: string | null | undefined): RubroCosto {
  const s = (detalle ?? '').toString();
  for (const r of REGLAS) {
    if (r.re.test(s)) return r.rubro;
  }
  return 'otros';
}
