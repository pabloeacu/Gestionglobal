// presupuestoRender · PDF premium multipágina del Presupuesto (DGG-282).
//
// Clona el pipeline PROBADO de notas/lib/notaRender.ts (NO reinventar):
//   · urlToDataUrl vía <img>+canvas (no fetch → evita 403 del checkpoint Vercel)
//   · host offscreen opacity:0 + data-gg-classic (identidad clásica en el PDF)
//   · esperar fonts + imgs; polling con setTimeout, nunca rAF (E-GG-95)
//   · toPng skipFonts:true + pixelRatio 3 + retry; jsPDF A4 portrait
//
// Extensión propia: documento MULTIPÁGINA de bloque único. El motor `composePages`
// MIDE la altura real de cada ficha y las EMPAQUETA en páginas A4 con cortes
// determinísticos (nunca a media ficha). La MISMA función alimenta el preview
// (WYSIWYG) y el export → preview y PDF jamás divergen.
//
// Tipografía: igual que notaRender, el raster con skipFonts:true NO captura las
// webfonts GG (Oswald/Archivo) de forma confiable → se usa un stack de sistema y
// el "display" se logra con MAYÚSCULAS + tracking + peso (determinista en raster).

import jsPDF from 'jspdf';
import { toPng } from 'html-to-image';
import type {
  Presupuesto, PresupuestoLinea, PresupuestoSnapshot, PresupuestoSeccion,
} from '@/services/api/presupuestos';
import { sanitizeSeccionHtml, seccionPlainText } from './sanitizeRich';
import { normalizarVisibilidad } from './narrativas';
import { iconSvgForLinea } from './servicioIconosSvg';

export const PW = 794; // A4 @ 96dpi
export const PH = 1123;

// Logo apilado (isologo arriba + letras abajo) en blanco, para la portada navy
// (pedido de Pablo · ronda 2). Era el horizontal chico; ahora el vertical grande.
const LOGO_WHITE = '/logo-white.png';

// Paleta de marca (hex, no var CSS — el raster necesita valores concretos).
const NAVY = '#0b1f33';
const INK = '#122230';
const CYAN = '#009eca';
const TEAL = '#159aa6';
const SLATE = '#5d7284';
const PAPER = '#f7fafc';
const BORDER = 'rgba(11,31,51,.14)';
const FONT = "'Archivo','Inter',system-ui,-apple-system,'Segoe UI',sans-serif";

// Geometría de las páginas de cuerpo (fichas).
const PADX = 64;
const CONTENT_W = PW - PADX * 2; // 666
const BODY_TOP = 104; // inicio del área de fichas (bajo la cabecera)
const BODY_BOTTOM = PH - 58; // tope inferior (sobre el pie)
const BODY_AVAIL = BODY_BOTTOM - BODY_TOP; // alto útil
// Margen de seguridad del empaque: la medición corre con la webfont cargada
// (Archivo/Inter) pero el raster usa skipFonts:true (stack de sistema) → el wrap
// real puede diferir unos px. Reservar aire evita que una ficha roce el pie (C#5).
const PACK_AVAIL = BODY_AVAIL - 16;
const FICHA_GAP = 20; // separación vertical entre fichas

// --------------------------------------------------------------------------
// Utilidades
// --------------------------------------------------------------------------
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export function fechaLargaEs(d: Date): string {
  return `${d.getDate()} de ${MESES[d.getMonth()]} de ${d.getFullYear()}`;
}
function fechaCortaEs(d: Date): string {
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getFullYear()}`;
}
export function fmtMoney(n: number): string {
  return (Number(n) || 0).toLocaleString('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  });
}
function escapeHtml(s: string): string {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
function nl2br(s: string): string {
  return escapeHtml(s).replace(/\r?\n/g, '<br/>');
}

// Renderiza el cuerpo HTML enriquecido de una sección (negrita/itálica/subrayado/
// color + viñetas, del editor TipTap) a markup raster-safe: sanea, estiliza los
// párrafos, y convierte cada <li> en una fila con el diamante de marca (span real,
// NO pseudo-elemento ::before → confiable en el raster de html-to-image). Preserva
// el formato inline de cada ítem (strong/em/u/span[color]).
function richSectionBody(html: string): string {
  const safe = sanitizeSeccionHtml(html);
  if (typeof document === 'undefined') return safe;
  const root = document.createElement('div');
  root.innerHTML = safe;

  // Listas → columna flex con diamante por ítem.
  root.querySelectorAll('ul, ol').forEach((list) => {
    const wrap = document.createElement('div');
    wrap.setAttribute('style', 'display:flex;flex-direction:column;gap:8px;margin:2px 0 10px');
    list.querySelectorAll(':scope > li').forEach((li) => {
      // Desenvolver <p> interno (TipTap envuelve el contenido del li en <p>).
      li.querySelectorAll('p').forEach((p) => p.replaceWith(...Array.from(p.childNodes)));
      const row = document.createElement('div');
      row.setAttribute('style', 'display:flex;gap:10px;align-items:flex-start');
      const dot = document.createElement('span');
      dot.setAttribute('style', `flex:0 0 auto;width:7px;height:7px;margin-top:5px;background:${TEAL};transform:rotate(45deg)`);
      const content = document.createElement('span');
      content.setAttribute('style', `font-size:12.5px;line-height:1.5;color:${INK}`);
      content.innerHTML = li.innerHTML;
      row.appendChild(dot);
      row.appendChild(content);
      wrap.appendChild(row);
    });
    list.replaceWith(wrap);
  });

  // Párrafos (los que quedan tras mover las listas) → estilo prosa premium.
  root.querySelectorAll('p').forEach((p) => {
    if (!p.textContent?.trim() && !p.querySelector('br')) { p.remove(); return; }
    p.setAttribute('style', `font-size:12.5px;line-height:1.62;color:${INK};margin:0 0 9px`);
  });

  return root.innerHTML;
}

// Bloque de una sección de presentación (Quiénes somos / Beneficios / Libre). Se
// mide y empaqueta como una ficha más (corte determinístico, nunca a media
// sección). `imgDataUrl` = banner premium ya resuelto a data URL (o null).
function seccionHtml(s: PresupuestoSeccion, index: number, imgDataUrl: string | null): string {
  const cuerpo = richSectionBody(s.texto);
  const titulo = escapeHtml(s.titulo);

  if (imgDataUrl) {
    // Banner premium: foto a sangre + scrim navy + título blanco encima.
    return `
    <div data-seccion="${index}" style="position:relative;background:#fff;border:1px solid ${BORDER};overflow:hidden;
         clip-path:polygon(0 0,calc(100% - 14px) 0,100% 14px,100% 100%,0 100%);box-sizing:border-box">
      <div style="position:relative;height:120px">
        <img src="${imgDataUrl}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block" />
        <div style="position:absolute;inset:0;background:linear-gradient(90deg,rgba(11,31,51,.82) 0%,rgba(11,31,51,.45) 52%,rgba(11,31,51,.12) 100%)"></div>
        <div style="position:absolute;left:24px;right:24px;bottom:16px">
          ${titulo ? `<div style="font-size:20px;font-weight:800;letter-spacing:.3px;color:#fff;line-height:1.15;text-shadow:0 1px 6px rgba(0,0,0,.35)">${titulo}</div>
          <div style="margin-top:7px;width:48px;height:3px;background:${CYAN}"></div>` : ''}
        </div>
      </div>
      <div style="position:relative;padding:16px 24px 20px">${cuerpo}</div>
    </div>`;
  }

  // Sin banner: cabecera clásica (franja teal + título navy).
  return `
  <div data-seccion="${index}" style="position:relative;background:#fff;border:1px solid ${BORDER};border-top:3px solid ${TEAL};
       clip-path:polygon(0 0,calc(100% - 14px) 0,100% 14px,100% 100%,0 100%);padding:20px 24px 22px;box-sizing:border-box">
    ${triangles(96, CYAN, [0.08, 0.06, 0.04, 0.06, 0.03], 'top:-10px;right:-6px')}
    <div style="position:relative">
      ${titulo ? `<div style="font-size:19px;font-weight:800;letter-spacing:.3px;color:${NAVY};line-height:1.2">${titulo}</div>
      <div style="margin-top:6px;width:48px;height:3px;background:${CYAN}"></div>` : ''}
      <div style="margin-top:${titulo ? '14px' : '0'}">${cuerpo}</div>
    </div>
  </div>`;
}

// Una sección aparece si tiene cuerpo real O un banner (el título solo no basta).
function seccionTieneContenido(s: PresupuestoSeccion): boolean {
  return seccionPlainText(s.texto).length > 0 || !!s.imagen;
}

// Cluster triangular de marca (TrianglesAccent · viewBox 0 0 200 200).
const TRI = ['M40 10 L90 10 L40 60 Z', 'M100 10 L150 10 L100 60 Z', 'M40 70 L90 70 L40 120 Z', 'M155 30 L185 30 L155 60 Z', 'M105 75 L135 75 L105 105 Z'];
function triangles(size: number, color: string, ops: number[], style: string): string {
  const paths = TRI.map((d, i) => `<path d="${d}" opacity="${ops[i]}" />`).join('');
  return `<svg aria-hidden="true" viewBox="0 0 200 200" width="${size}" height="${size}" fill="${color}" style="position:absolute;${style}"><g>${paths}</g></svg>`;
}

// --------------------------------------------------------------------------
// Vista resuelta del presupuesto (lo que se renderiza)
// --------------------------------------------------------------------------
export interface PresupuestoDocData {
  numero: string;
  fecha: Date;
  dest_nombre: string;
  dest_cuit: string | null;
  dest_email: string | null;
  dest_bloque: string | null;
  snapshot: PresupuestoSnapshot;
}

/** Deriva la vista de documento desde una fila o desde el borrador del wizard. */
export function toDocData(
  p: Pick<Presupuesto, 'numero' | 'dest_nombre' | 'dest_cuit' | 'dest_email' | 'dest_bloque' | 'snapshot'> & {
    created_at?: string | null;
  },
): PresupuestoDocData {
  return {
    numero: p.numero,
    fecha: p.created_at ? new Date(p.created_at) : new Date(),
    dest_nombre: p.dest_nombre,
    dest_cuit: p.dest_cuit ?? null,
    dest_email: p.dest_email ?? null,
    dest_bloque: p.dest_bloque ?? null,
    snapshot: p.snapshot,
  };
}

// --------------------------------------------------------------------------
// Bloques de contenido (sin envoltorio de página)
// --------------------------------------------------------------------------
// Singular correcto de los rótulos de unidad conocidos (app-controlados en
// `unidadLabelPorModo`). Un `.replace(/s$/,'')` ingenuo rompía el rótulo de dos
// palabras ("unidades funcionales" → "unidades funcionale"); acá mapeamos los
// 3 casos reales y dejamos el strip ingenuo como fallback para rótulos futuros.
const UNIDAD_SINGULAR: Record<string, string> = {
  consorcios: 'consorcio',
  'unidades funcionales': 'unidad funcional',
  'trámites': 'trámite',
};
function cantidadLabel(l: PresupuestoLinea): string | null {
  if (!l.unidad_label) return null;
  if (l.cantidad <= 1) {
    const sing = UNIDAD_SINGULAR[l.unidad_label] ?? l.unidad_label.replace(/s$/, '');
    return `1 ${sing}`;
  }
  return `${l.cantidad} ${l.unidad_label}`;
}

function fichaHtml(l: PresupuestoLinea, index: number): string {
  const kicker = [l.categoria, cantidadLabel(l)].filter(Boolean).join(' · ');
  const bullets =
    l.mostrar_incluye && l.incluye.length > 0
      ? `<div style="margin-top:14px">
           <div style="font-size:10px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:${CYAN};margin-bottom:8px">Qué incluye</div>
           <div style="display:flex;flex-wrap:wrap;gap:7px 20px">
             ${l.incluye
               .map(
                 (b) =>
                   `<div style="display:flex;align-items:flex-start;gap:8px;width:calc(50% - 10px);box-sizing:border-box">
                      <span style="flex:0 0 auto;width:6px;height:6px;margin-top:6px;background:${TEAL};transform:rotate(45deg)"></span>
                      <span style="font-size:11.5px;line-height:1.4;color:${INK}">${escapeHtml(b)}</span>
                    </div>`,
               )
               .join('')}
           </div>
         </div>`
      : '';

  // Tarjeta de precio: mostramos "unitario × cantidad" SÓLO si cantidad > 1
  // (para cantidad 1 el subtotal = unitario, y "× 1 trámites" sería redundante
  // y con plural incorrecto). El kicker ya indica la unidad singularizada.
  const multi = l.cantidad > 1;
  const priceDetail = multi
    ? `<div style="font-size:11px;color:${SLATE};text-align:right;line-height:1.5">
         ${fmtMoney(l.precio_unitario)} <span style="color:#9aa7b2">×</span> ${l.cantidad}${l.unidad_label ? ` ${escapeHtml(l.unidad_label)}` : ''}
       </div>`
    : '';

  // Ícono lucide del servicio en un chip de marca (idéntico al del wizard).
  const iconChip = `<span style="flex:0 0 auto;width:38px;height:38px;background:rgba(0,158,202,.10);display:inline-flex;align-items:center;justify-content:center;color:${CYAN};
       clip-path:polygon(0 0,calc(100% - 6px) 0,100% 6px,100% 100%,0 100%)">${iconSvgForLinea(l, { size: 20, color: CYAN })}</span>`;

  return `
  <div data-ficha="${index}" style="position:relative;background:#fff;border:1px solid ${BORDER};border-left:3px solid ${CYAN};
       clip-path:polygon(0 0,calc(100% - 14px) 0,100% 14px,100% 100%,0 100%);padding:20px 22px 20px 24px;box-sizing:border-box">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:20px">
      <div style="display:flex;gap:13px;flex:1 1 auto;min-width:0">
        ${iconChip}
        <div style="flex:1 1 auto;min-width:0">
          <div style="font-size:10px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:${SLATE}">${escapeHtml(kicker)}</div>
          <div style="margin-top:4px;font-size:18px;font-weight:700;letter-spacing:.2px;color:${NAVY};line-height:1.2">${escapeHtml(l.nombre)}</div>
          ${l.resumen ? `<div style="margin-top:7px;font-size:12.5px;line-height:1.55;color:${INK}">${escapeHtml(l.resumen)}</div>` : ''}
        </div>
      </div>
      <div style="flex:0 0 auto;text-align:right">
        ${priceDetail}
        <div style="margin-top:4px;font-size:20px;font-weight:800;letter-spacing:.3px;color:${NAVY};font-variant-numeric:tabular-nums">${fmtMoney(l.subtotal)}</div>
      </div>
    </div>
    ${bullets}
  </div>`;
}

function totalsHtml(snap: PresupuestoSnapshot, doc: PresupuestoDocData): string {
  const rows: string[] = [];
  rows.push(
    `<div style="display:flex;justify-content:space-between;font-size:13px;color:${INK};padding:5px 0">
       <span>Subtotal</span><span style="font-variant-numeric:tabular-nums">${fmtMoney(snap.subtotal)}</span>
     </div>`,
  );
  if (snap.descuento_modo !== 'none' && snap.descuento_calculado > 0) {
    const etq =
      snap.descuento_modo === 'porcentaje'
        ? `Descuento (${snap.descuento_valor}%)`
        : 'Descuento';
    rows.push(
      `<div style="display:flex;justify-content:space-between;font-size:13px;color:${TEAL};padding:5px 0">
         <span>${etq}</span><span style="font-variant-numeric:tabular-nums">− ${fmtMoney(snap.descuento_calculado)}</span>
       </div>`,
    );
  }

  // Ojito por campo (ronda 2): un campo oculto NO aparece aunque tenga valor.
  const vis = normalizarVisibilidad(snap.vis);
  const validez =
    vis.validez && snap.validez_dias && snap.validez_dias > 0
      ? (() => {
          const hasta = new Date(doc.fecha);
          hasta.setDate(hasta.getDate() + snap.validez_dias);
          return `Presupuesto válido por ${snap.validez_dias} días · hasta el ${fechaCortaEs(hasta)}`;
        })()
      : null;

  const condiciones = [
    validez ? { k: 'Validez', v: validez } : null,
    vis.forma_pago && snap.forma_pago ? { k: 'Forma de pago', v: snap.forma_pago } : null,
    vis.notas && snap.notas ? { k: 'Notas', v: snap.notas } : null,
  ].filter(Boolean) as Array<{ k: string; v: string }>;

  const condHtml = condiciones.length
    ? `<div style="margin-top:22px;display:flex;flex-direction:column;gap:10px">
         ${condiciones
           .map(
             (c) =>
               `<div>
                  <div style="font-size:10px;font-weight:700;letter-spacing:1.3px;text-transform:uppercase;color:${CYAN};margin-bottom:3px">${escapeHtml(c.k)}</div>
                  <div style="font-size:12.5px;line-height:1.5;color:${INK};white-space:pre-line">${nl2br(c.v)}</div>
                </div>`,
           )
           .join('')}
       </div>`
    : '';

  return `
  <div data-totals style="position:relative">
    <div style="font-size:11px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase;color:${SLATE};margin-bottom:10px">Resumen de la propuesta</div>
    <div style="background:${PAPER};border:1px solid ${BORDER};clip-path:polygon(0 0,calc(100% - 14px) 0,100% 14px,100% 100%,0 100%);padding:18px 22px">
      <div style="border-bottom:1px solid ${BORDER};padding-bottom:6px;margin-bottom:6px">${rows.join('')}</div>
      <div style="position:relative;overflow:hidden;background:linear-gradient(100deg,${NAVY} 0%,${TEAL} 100%);
           clip-path:polygon(0 0,calc(100% - 16px) 0,100% 16px,100% 100%,0 100%);padding:16px 22px;margin-top:10px;
           display:flex;justify-content:space-between;align-items:center">
        ${triangles(120, '#ffffff', [0.1, 0.07, 0.05, 0.08, 0.04], 'top:-14px;right:-6px')}
        <span style="font-size:14px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#fff">Total</span>
        <span style="font-size:28px;font-weight:800;letter-spacing:.4px;color:#fff;font-variant-numeric:tabular-nums">${fmtMoney(snap.total)}</span>
      </div>
    </div>
    ${condHtml}
    <div style="margin-top:18px;padding-top:12px;border-top:1px dashed ${BORDER};font-size:10.5px;line-height:1.5;color:${SLATE}">
      * Los valores son netos, en pesos argentinos. Comprobante simple (tipo X) · no discrimina IVA.
      Esta propuesta no constituye factura. Precios sujetos a la vigencia indicada.
    </div>
  </div>`;
}

// --------------------------------------------------------------------------
// Portada (página 1, A4 completa)
// --------------------------------------------------------------------------
function coverHtml(doc: PresupuestoDocData, logoWhite: string | null, pageTotal: number): string {
  const topH = Math.round(PH * 0.5); // 50/50 → ni carátula vacía ni banda sobrante
  const vis = normalizarVisibilidad(doc.snapshot.vis);
  const serviciosN = doc.snapshot.lineas.length;
  const destBloque = doc.dest_bloque ? `<div style="font-size:13.5px;color:${SLATE};margin-top:4px">${escapeHtml(doc.dest_bloque)}</div>` : '';
  const destMeta = [
    doc.dest_cuit ? `CUIT ${escapeHtml(doc.dest_cuit)}` : null,
    doc.dest_email ? escapeHtml(doc.dest_email) : null,
  ].filter(Boolean);
  const destMetaHtml = destMeta.length
    ? `<div style="margin-top:8px;font-size:12.5px;color:${SLATE};display:flex;gap:16px;flex-wrap:wrap">${destMeta
        .map((m) => `<span>${m}</span>`)
        .join('')}</div>`
    : '';
  // Mensaje de portada: sólo si está visible (ojito) y tiene texto. Clamp a 6
  // líneas (C-H3): evita derrame sobre las tarjetas de metadatos.
  const mensaje = vis.mensaje && doc.snapshot.mensaje
    ? `<div style="margin-top:18px;font-size:13.5px;line-height:1.65;color:${INK};white-space:pre-line;max-width:600px;display:-webkit-box;-webkit-line-clamp:6;-webkit-box-orient:vertical;overflow:hidden">${nl2br(doc.snapshot.mensaje)}</div>`
    : '';
  // Logo apilado GRANDE, pineado arriba-izquierda (pedido de Pablo · ronda 3).
  // Mismo tamaño que la ronda 2 (150px), pero flush-left. Fallback texto.
  const logo = logoWhite
    ? `<img src="${logoWhite}" style="height:150px;width:auto;object-fit:contain;display:block" />`
    : `<div style="font-size:46px;font-weight:800;letter-spacing:1px;color:#fff;text-align:left">Gestión Global</div>`;

  // Tarjetas de metadatos (llenan la mitad inferior con info, no aire).
  const validez = vis.validez && doc.snapshot.validez_dias && doc.snapshot.validez_dias > 0 ? doc.snapshot.validez_dias : null;
  const cards = [
    { k: 'Número', v: escapeHtml(doc.numero) },
    { k: 'Fecha', v: fechaLargaEs(doc.fecha) },
    { k: 'Servicios', v: `${serviciosN} ${serviciosN === 1 ? 'servicio' : 'servicios'}` },
    validez ? { k: 'Validez', v: `${validez} días` } : null,
  ].filter(Boolean) as Array<{ k: string; v: string }>;
  const cardsHtml = cards
    .map(
      (c) =>
        `<div style="flex:1 1 0;min-width:0;background:${PAPER};border:1px solid ${BORDER};
            clip-path:polygon(0 0,calc(100% - 10px) 0,100% 10px,100% 100%,0 100%);padding:12px 14px">
           <div style="font-size:9.5px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:${CYAN}">${c.k}</div>
           <div style="margin-top:4px;font-size:13px;font-weight:600;color:${NAVY};font-variant-numeric:tabular-nums;line-height:1.25">${c.v}</div>
         </div>`,
    )
    .join('');

  return `
  <div id="page" style="width:${PW}px;height:${PH}px;background:#fff;position:relative;overflow:hidden;font-family:${FONT};color:${INK}">
    <!-- mitad superior navy: logo arriba-izquierda, título anclado abajo-izquierda -->
    <div style="position:absolute;top:0;left:0;width:${PW}px;height:${topH}px;overflow:hidden;background:linear-gradient(135deg,${NAVY} 0%,#0e2a44 55%,${TEAL} 155%);
         display:flex;flex-direction:column;align-items:flex-start;justify-content:space-between;text-align:left;padding:${PADX}px ${PADX}px;box-sizing:border-box">
      ${triangles(360, '#ffffff', [0.08, 0.06, 0.045, 0.07, 0.03], 'top:-54px;right:-60px')}
      ${triangles(220, CYAN, [0.16, 0.11, 0.07, 0.12, 0.05], `bottom:24px;left:-36px`)}
      <div style="position:relative">${logo}</div>
      <div style="position:relative">
        <div style="font-size:12px;font-weight:600;letter-spacing:2.4px;text-transform:uppercase;color:#9cc7e4">Servicios para administradores de consorcios</div>
        <div style="margin:24px 0 0;width:64px;height:3px;background:${CYAN}"></div>
        <div style="margin-top:22px;font-size:13px;font-weight:700;letter-spacing:5px;text-transform:uppercase;color:${CYAN}">Propuesta comercial</div>
        <div style="margin-top:8px;font-size:58px;font-weight:800;letter-spacing:3px;text-transform:uppercase;color:#fff;line-height:1">Presupuesto</div>
      </div>
    </div>
    <!-- banda de marca -->
    <div style="position:absolute;top:${topH - 6}px;left:0;width:${PW}px;height:6px;background:linear-gradient(90deg,${CYAN} 0%,${CYAN} 55%,${TEAL} 100%)"></div>
    <!-- mitad inferior clara: bloque "preparado para" centrado verticalmente -->
    <div style="position:absolute;top:${topH}px;left:0;width:${PW}px;height:${PH - topH}px;background:#fff;overflow:hidden">
      ${triangles(230, TEAL, [0.06, 0.05, 0.035, 0.05, 0.03], `bottom:52px;right:-30px`)}
      <div style="position:absolute;top:0;left:${PADX}px;right:${PADX}px;bottom:96px;display:flex;flex-direction:column;justify-content:center">
        <div style="font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:${CYAN}">Preparado para</div>
        <div style="margin-top:8px;font-size:26px;font-weight:800;color:${NAVY};line-height:1.2">${escapeHtml(doc.dest_nombre)}</div>
        ${destBloque}${destMetaHtml}
        ${mensaje}
      </div>
      <!-- tarjetas de metadatos, ancladas sobre el pie -->
      <div style="position:absolute;left:${PADX}px;right:${PADX}px;bottom:62px;display:flex;gap:12px">${cardsHtml}</div>
    </div>
    <!-- pie -->
    <div style="position:absolute;bottom:0;left:0;width:${PW}px;height:40px;background:#fff;display:flex;align-items:center;justify-content:space-between;padding:0 ${PADX}px;box-sizing:border-box">
      <span style="font-size:9.5px;color:#94a3b8">Emitido por <span style="font-weight:600;color:${SLATE}">Gestión Global</span> · gestionglobal.ar</span>
      <span style="font-size:9.5px;color:#94a3b8;font-family:ui-monospace,Menlo,monospace">${escapeHtml(doc.numero)} · Página 1 de ${pageTotal}</span>
    </div>
  </div>`;
}

// --------------------------------------------------------------------------
// Página de cuerpo (fichas y/o totales) — A4 completa
// --------------------------------------------------------------------------
function bodyPageHtml(innerBlocks: string, doc: PresupuestoDocData, pageNum: number, pageTotal: number): string {
  return `
  <div id="page" style="width:${PW}px;height:${PH}px;background:#fff;position:relative;overflow:hidden;font-family:${FONT};color:${INK}">
    <div style="position:absolute;top:0;left:0;width:${PW}px;height:6px;background:linear-gradient(90deg,${CYAN} 0%,${CYAN} 55%,${TEAL} 100%)"></div>
    <!-- cabecera corredera -->
    <div style="position:absolute;top:34px;left:${PADX}px;right:${PADX}px;display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px solid ${BORDER};padding-bottom:12px">
      <span style="font-size:15px;font-weight:800;letter-spacing:2px;text-transform:uppercase;color:${NAVY}">Presupuesto</span>
      <span style="font-size:11px;color:${SLATE};font-variant-numeric:tabular-nums">${escapeHtml(doc.numero)} · ${escapeHtml(doc.dest_nombre)}</span>
    </div>
    <!-- área de contenido -->
    <div style="position:absolute;top:${BODY_TOP}px;left:${PADX}px;width:${CONTENT_W}px;display:flex;flex-direction:column;gap:${FICHA_GAP}px">
      ${innerBlocks}
    </div>
    <!-- pie -->
    <div style="position:absolute;bottom:0;left:0;width:${PW}px;height:40px;display:flex;align-items:center;justify-content:space-between;padding:0 ${PADX}px;box-sizing:border-box">
      <span style="font-size:9.5px;color:#94a3b8">Emitido por <span style="font-weight:600;color:${SLATE}">Gestión Global</span> · gestionglobal.ar</span>
      <span style="font-size:9.5px;color:#94a3b8;font-family:ui-monospace,Menlo,monospace">${escapeHtml(doc.numero)} · Página ${pageNum} de ${pageTotal}</span>
    </div>
  </div>`;
}

// --------------------------------------------------------------------------
// Medición + empaque (motor único: alimenta preview y PDF)
// --------------------------------------------------------------------------
async function decodeImgs(host: HTMLElement): Promise<void> {
  const imgs = Array.from(host.querySelectorAll('img'));
  await Promise.all(
    imgs.map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            img.addEventListener('load', () => resolve(), { once: true });
            img.addEventListener('error', () => resolve(), { once: true });
          }),
    ),
  );
}

/** Mide el alto de un fragmento HTML renderizado a ancho de contenido. */
function measureBlock(host: HTMLElement, html: string): number {
  const probe = document.createElement('div');
  probe.style.position = 'absolute';
  probe.style.left = '0';
  probe.style.top = '0';
  probe.style.width = `${CONTENT_W}px`;
  probe.style.visibility = 'hidden';
  probe.style.fontFamily = FONT;
  probe.innerHTML = html;
  host.appendChild(probe);
  const h = probe.getBoundingClientRect().height;
  host.removeChild(probe);
  return h;
}

/**
 * Compone el documento completo en páginas A4 (portada + fichas empaquetadas +
 * totales). Devuelve el HTML de cada página con su "Página N de M" correcto.
 * El host debe estar en el DOM (no hace falta visible).
 */
export async function composePages(
  host: HTMLElement,
  doc: PresupuestoDocData,
  logoWhite: string | null,
): Promise<string[]> {
  try {
    if (document.fonts?.ready) await document.fonts.ready;
  } catch {
    /* noop */
  }

  // 1) Armar el stream ORDENADO de bloques del cuerpo:
  //    secciones 'inicio' → fichas de servicio → totales → secciones 'final'.
  //    (Default: Quiénes somos al inicio, Beneficios al final; Libre según se
  //    configure.) Cada uno se mide y empaqueta igual → un solo motor, sin
  //    cortes a media ficha/sección. Las imágenes de banner se resuelven a data
  //    URL (fiables en el raster, sin tainting del canvas).
  const sec = doc.snapshot.secciones;
  const secList: PresupuestoSeccion[] = sec
    ? ([sec.quienes_somos, sec.beneficios, sec.libre].filter(Boolean) as PresupuestoSeccion[])
    : [];
  const visibles = secList.filter((s) => s && s.visible && seccionTieneContenido(s));
  const imgs = await Promise.all(visibles.map((s) => resolveSeccionImg(s.imagen)));
  let seccIdx = 0;
  const inicioHtml: string[] = [];
  const finalHtml: string[] = [];
  visibles.forEach((s, i) => {
    const html = seccionHtml(s, seccIdx++, imgs[i] ?? null);
    (s.posicion === 'inicio' ? inicioHtml : finalHtml).push(html);
  });

  const stream: string[] = [
    ...inicioHtml,
    ...doc.snapshot.lineas.map((l, i) => fichaHtml(l, i)),
    totalsHtml(doc.snapshot, doc),
    ...finalHtml,
  ];

  // 2) Medir cada bloque a ancho de contenido.
  const blocks = stream.map((html) => ({ html, h: measureBlock(host, html) }));

  // 3) Empaquetar en páginas de cuerpo (corte determinístico; gap uniforme).
  const pages: string[][] = []; // cada página = lista de bloques HTML
  let cur: string[] = [];
  let curH = 0;
  for (const b of blocks) {
    const add = (cur.length === 0 ? 0 : FICHA_GAP) + b.h;
    if (cur.length > 0 && curH + add > PACK_AVAIL) {
      pages.push(cur);
      cur = [];
      curH = 0;
    }
    cur.push(b.html);
    curH += cur.length === 1 ? b.h : add;
  }
  if (cur.length > 0) pages.push(cur);
  if (pages.length === 0) pages.push([]); // sin bloques (no debería)

  // 4) Construir el HTML final de cada página con numeración correcta.
  const pageTotal = 1 + pages.length; // +1 portada
  const out: string[] = [coverHtml(doc, logoWhite, pageTotal)];
  pages.forEach((bl, i) => out.push(bodyPageHtml(bl.join(''), doc, i + 2, pageTotal)));
  return out;
}

// --------------------------------------------------------------------------
// Assets (logo → data URL, cacheado)
// --------------------------------------------------------------------------
interface ToDataUrlOpts {
  maxDim?: number; // downscalea el lado mayor a este máximo (px)
  mime?: 'image/png' | 'image/jpeg';
  quality?: number; // sólo jpeg
}
async function urlToDataUrl(url: string | null, opts: ToDataUrlOpts = {}): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith('data:')) return url; // ya resuelto (p. ej. imagen subida)
  const { maxDim, mime = 'image/png', quality = 0.85 } = opts;
  return new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), 5000);
    img.onload = () => {
      clearTimeout(timer);
      try {
        let w = img.naturalWidth;
        let h = img.naturalHeight;
        if (maxDim && Math.max(w, h) > maxDim) {
          const r = maxDim / Math.max(w, h);
          w = Math.round(w * r);
          h = Math.round(h * r);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(mime === 'image/jpeg' ? canvas.toDataURL('image/jpeg', quality) : canvas.toDataURL('image/png'));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

let _logoWhiteCache: string | null | undefined;
export async function resolveLogoWhite(): Promise<string | null> {
  if (_logoWhiteCache !== undefined) return _logoWhiteCache;
  _logoWhiteCache = await urlToDataUrl(LOGO_WHITE);
  return _logoWhiteCache;
}

// Banners de sección → data URL (cacheado por src). Las imágenes subidas ya vienen
// como data URL (passthrough); las de default (/presupuestos/*.jpg) se bajan a
// JPEG ≤1400px para un raster liviano y sin tainting del canvas.
const _seccionImgCache = new Map<string, string | null>();
async function resolveSeccionImg(src: string | null | undefined): Promise<string | null> {
  if (!src) return null;
  if (src.startsWith('data:')) return src;
  if (_seccionImgCache.has(src)) return _seccionImgCache.get(src) ?? null;
  const data = await urlToDataUrl(src, { maxDim: 1400, mime: 'image/jpeg', quality: 0.82 });
  _seccionImgCache.set(src, data);
  return data;
}

// --------------------------------------------------------------------------
// Export PDF (A4 portrait, multipágina)
// --------------------------------------------------------------------------
export async function renderPresupuestoPdfBlob(doc: PresupuestoDocData): Promise<Blob> {
  const logoWhite = await resolveLogoWhite();

  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '0';
  host.style.top = '0';
  host.style.width = `${PW}px`;
  host.style.height = `${PH}px`;
  host.style.opacity = '0';
  host.style.pointerEvents = 'none';
  host.style.zIndex = '-9999';
  host.style.overflow = 'hidden';
  host.setAttribute('data-gg-classic', ''); // identidad clásica en el PDF
  document.body.appendChild(host);

  try {
    const pagesHtml = await composePages(host, doc, logoWhite);
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const W = pdf.internal.pageSize.getWidth();
    const H = pdf.internal.pageSize.getHeight();

    const opts = {
      width: PW,
      height: PH,
      pixelRatio: 3,
      cacheBust: true,
      skipFonts: true,
      fetchRequestInit: { credentials: 'include' as RequestCredentials },
    };

    for (let i = 0; i < pagesHtml.length; i++) {
      host.innerHTML = pagesHtml[i]!;
      const target = host.querySelector('#page') as HTMLElement | null;
      if (!target || target.offsetWidth === 0 || target.offsetHeight === 0) {
        throw new Error('El presupuesto no se renderizó en el DOM. Recargá la página y reintentá.');
      }
      await decodeImgs(host);
      await new Promise((r) => setTimeout(r, 160)); // setTimeout, no rAF (E-GG-95)
      let dataUrl: string;
      try {
        dataUrl = await toPng(target, opts);
      } catch (e) {
        console.warn('[presupuesto-pdf] toPng falló, reintento:', e);
        await new Promise((r) => setTimeout(r, 300));
        dataUrl = await toPng(target, opts);
      }
      if (!dataUrl || !dataUrl.startsWith('data:image')) {
        throw new Error('La captura del presupuesto salió vacía.');
      }
      if (i > 0) pdf.addPage();
      pdf.addImage(dataUrl, 'PNG', 0, 0, W, H, undefined, 'FAST');
    }
    return pdf.output('blob');
  } finally {
    host.remove();
  }
}

export function descargarBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}
