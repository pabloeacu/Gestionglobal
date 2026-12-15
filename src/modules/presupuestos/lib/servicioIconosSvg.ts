// servicioIconosSvg · ícono lucide COMO SVG inline para el render del PDF
// (DGG-282 · ronda 2). El wizard usa lucide-react (componentes); el motor del
// PDF (presupuestoRender) arma HTML como string y rasteriza con html-to-image,
// así que no puede montar componentes React. Acá replicamos el MISMO set de
// íconos que `servicioIconos.ts` como markup SVG estático (path data exacta de
// lucide-react v1.47) → el ícono sale idéntico en pantalla y en el PDF.
//
// Mantener en sincronía con servicioIconos.ts: mismos códigos, mismos fallbacks.

// Inner markup (children) de cada ícono — path data EXACTA de lucide v1.47.
const NODE: Record<string, string> = {
  'user-plus':
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="22" x2="16" y1="11" y2="11"/>',
  'rotate-cw':
    '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  award:
    '<path d="m15.477 12.89 1.515 8.526a.5.5 0 0 1-.81.47l-3.58-2.687a1 1 0 0 0-1.197 0l-3.586 2.686a.5.5 0 0 1-.81-.469l1.514-8.526"/><circle cx="12" cy="8" r="6"/>',
  'clipboard-list':
    '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
  'monitor-play':
    '<path d="M15.033 9.44a.647.647 0 0 1 0 1.12l-4.065 2.352a.645.645 0 0 1-.968-.56V7.648a.645.645 0 0 1 .967-.56z"/><path d="M12 17v4"/><path d="M8 21h8"/><rect x="2" y="3" width="20" height="14" rx="2"/>',
  'graduation-cap':
    '<path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>',
  'book-open-check':
    '<path d="M12 5v16"/><path d="m16 12 2 2 4-4"/><path d="M22 6V5a2 2 0 0 0-1.999-2L16 3.002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2 5 5 0 0 1 4-2h4.001A2 2 0 0 0 22 17v-1.344"/>',
  'building-2':
    '<path d="M10 12h4"/><path d="M10 8h4"/><path d="M14 21v-3a2 2 0 0 0-4 0v3"/><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"/><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/>',
  scale:
    '<path d="M12 3v18"/><path d="m19 8 3 8a5 5 0 0 1-6 0zV7"/><path d="M3 7h1a17 17 0 0 0 8-2 17 17 0 0 0 8 2h1"/><path d="m5 8 3 8a5 5 0 0 1-6 0zV7"/><path d="M7 21h10"/>',
  users:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><path d="M16 3.128a4 4 0 0 1 0 7.744"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/>',
  'file-text':
    '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
};

// Mapa por código de servicio (espejo de POR_CODIGO en servicioIconos.ts).
const POR_CODIGO: Record<string, string> = {
  rpac_inscripcion: 'user-plus',
  rpac_inscripcion_juridica: 'user-plus',
  rpac_renovacion: 'rotate-cw',
  rpac_certificado: 'award',
  rpac_ddjj: 'clipboard-list',
  rpa_actualizacion: 'monitor-play',
  curso_formacion_rpac: 'graduation-cap',
  curso_actualizacion_rpac: 'book-open-check',
  administracion_global: 'building-2',
  juridico_consulta: 'scale',
  capacitacion_gratuita: 'users',
};

function porModo(modo: string | null | undefined): string | null {
  switch (modo) {
    case 'por_unidad_funcional':
      return 'building-2';
    case 'por_tramite':
      return 'scale';
    case 'por_consorcio':
      return 'clipboard-list';
    default:
      return null;
  }
}

/** Nombre del ícono lucide para una línea (espejo de iconForServicio). */
function iconNameForLinea(l: { codigo?: string | null; precio_modo?: string | null }): string {
  if (l.codigo && POR_CODIGO[l.codigo]) return POR_CODIGO[l.codigo]!;
  return porModo(l.precio_modo) ?? 'file-text';
}

/**
 * SVG inline del ícono de una línea, con el look lucide (stroke, sin relleno).
 * `color` se aplica a stroke explícito (currentColor no es confiable en el
 * raster de html-to-image → mejor un hex concreto).
 */
export function iconSvgForLinea(
  l: { codigo?: string | null; precio_modo?: string | null },
  opts: { size?: number; color?: string } = {},
): string {
  const size = opts.size ?? 18;
  const color = opts.color ?? 'currentColor';
  const inner = NODE[iconNameForLinea(l)] ?? NODE['file-text']!;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">${inner}</svg>`;
}
