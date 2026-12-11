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
import type { Presupuesto, PresupuestoLinea, PresupuestoSnapshot } from '@/services/api/presupuestos';

export const PW = 794; // A4 @ 96dpi
export const PH = 1123;

const LOGO_WHITE = '/logo-h-white.png';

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
function cantidadLabel(l: PresupuestoLinea): string | null {
  if (!l.unidad_label) return null;
  if (l.cantidad <= 1) return `1 ${l.unidad_label.replace(/s$/, '')}`;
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

  return `
  <div data-ficha="${index}" style="position:relative;background:#fff;border:1px solid ${BORDER};border-left:3px solid ${CYAN};
       clip-path:polygon(0 0,calc(100% - 14px) 0,100% 14px,100% 100%,0 100%);padding:20px 22px 20px 24px;box-sizing:border-box">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:20px">
      <div style="flex:1 1 auto;min-width:0">
        <div style="font-size:10px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:${SLATE}">${escapeHtml(kicker)}</div>
        <div style="margin-top:4px;font-size:18px;font-weight:700;letter-spacing:.2px;color:${NAVY};line-height:1.2">${escapeHtml(l.nombre)}</div>
        ${l.resumen ? `<div style="margin-top:7px;font-size:12.5px;line-height:1.55;color:${INK}">${escapeHtml(l.resumen)}</div>` : ''}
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

  const validez =
    snap.validez_dias && snap.validez_dias > 0
      ? (() => {
          const hasta = new Date(doc.fecha);
          hasta.setDate(hasta.getDate() + snap.validez_dias);
          return `Presupuesto válido por ${snap.validez_dias} días · hasta el ${fechaCortaEs(hasta)}`;
        })()
      : null;

  const condiciones = [
    validez ? { k: 'Validez', v: validez } : null,
    snap.forma_pago ? { k: 'Forma de pago', v: snap.forma_pago } : null,
    snap.notas ? { k: 'Notas', v: snap.notas } : null,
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
  const topH = Math.round(PH * 0.56);
  const serviciosN = doc.snapshot.lineas.length;
  const destBloque = doc.dest_bloque ? `<div style="font-size:13px;color:${SLATE};margin-top:3px">${escapeHtml(doc.dest_bloque)}</div>` : '';
  const destCuit = doc.dest_cuit ? `<div style="font-size:12px;color:${SLATE};margin-top:6px">CUIT ${escapeHtml(doc.dest_cuit)}</div>` : '';
  const destEmail = doc.dest_email ? `<div style="font-size:12px;color:${SLATE};margin-top:2px">${escapeHtml(doc.dest_email)}</div>` : '';
  const mensaje = doc.snapshot.mensaje
    ? `<div style="margin-top:20px;font-size:13.5px;line-height:1.65;color:${INK};white-space:pre-line;max-width:560px">${nl2br(doc.snapshot.mensaje)}</div>`
    : '';
  const logo = logoWhite
    ? `<img src="${logoWhite}" style="height:48px;max-width:300px;object-fit:contain;display:block" />`
    : `<div style="font-size:26px;font-weight:800;letter-spacing:1px;color:#fff">Gestión Global</div>`;

  return `
  <div id="page" style="width:${PW}px;height:${PH}px;background:#fff;position:relative;overflow:hidden;font-family:${FONT};color:${INK}">
    <!-- mitad superior navy -->
    <div style="position:absolute;top:0;left:0;width:${PW}px;height:${topH}px;overflow:hidden;background:linear-gradient(135deg,${NAVY} 0%,#0e2a44 55%,${TEAL} 140%)">
      ${triangles(340, '#ffffff', [0.08, 0.06, 0.045, 0.07, 0.03], 'top:-40px;right:-50px')}
      ${triangles(190, CYAN, [0.22, 0.15, 0.1, 0.16, 0.08], `bottom:40px;left:${PADX}px`)}
      <div style="position:absolute;top:56px;left:${PADX}px;right:${PADX}px">${logo}</div>
      <div style="position:absolute;left:${PADX}px;bottom:118px;right:${PADX}px">
        <div style="font-size:13px;font-weight:700;letter-spacing:5px;text-transform:uppercase;color:${CYAN}">Propuesta comercial</div>
        <div style="margin-top:8px;font-size:58px;font-weight:800;letter-spacing:3px;text-transform:uppercase;color:#fff;line-height:1">Presupuesto</div>
      </div>
      <div style="position:absolute;left:${PADX}px;bottom:52px;right:${PADX}px;display:flex;gap:40px;align-items:flex-end">
        <div>
          <div style="font-size:10px;letter-spacing:1.5px;text-transform:uppercase;color:#9cc7e4">Número</div>
          <div style="font-size:20px;font-weight:700;color:#fff;font-variant-numeric:tabular-nums">${escapeHtml(doc.numero)}</div>
        </div>
        <div>
          <div style="font-size:10px;letter-spacing:1.5px;text-transform:uppercase;color:#9cc7e4">Fecha</div>
          <div style="font-size:15px;font-weight:600;color:#fff">${fechaLargaEs(doc.fecha)}</div>
        </div>
        <div>
          <div style="font-size:10px;letter-spacing:1.5px;text-transform:uppercase;color:#9cc7e4">Servicios</div>
          <div style="font-size:15px;font-weight:600;color:#fff">${serviciosN} ${serviciosN === 1 ? 'servicio' : 'servicios'}</div>
        </div>
      </div>
    </div>
    <!-- mitad inferior clara -->
    <div style="position:absolute;top:${topH}px;left:0;width:${PW}px;height:${PH - topH}px;background:#fff;padding:48px ${PADX}px 0;box-sizing:border-box">
      <div style="font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:${CYAN}">Preparado para</div>
      <div style="margin-top:8px;font-size:24px;font-weight:700;color:${NAVY};line-height:1.2">${escapeHtml(doc.dest_nombre)}</div>
      ${destBloque}${destCuit}${destEmail}
      ${mensaje}
    </div>
    <!-- bandas de marca -->
    <div style="position:absolute;top:${topH - 6}px;left:0;width:${PW}px;height:6px;background:linear-gradient(90deg,${CYAN} 0%,${CYAN} 55%,${TEAL} 100%)"></div>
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

  // 1) Medir cada ficha y el bloque de totales.
  const fichas = doc.snapshot.lineas.map((l, i) => ({ html: fichaHtml(l, i), h: 0 }));
  for (const f of fichas) f.h = measureBlock(host, f.html);
  const totals = totalsHtml(doc.snapshot, doc);
  const totalsH = measureBlock(host, totals);

  // 2) Empaquetar fichas en páginas de cuerpo (corte determinístico).
  const pages: string[][] = []; // cada página = lista de bloques HTML
  let cur: string[] = [];
  let curH = 0;
  for (const f of fichas) {
    const add = (cur.length === 0 ? 0 : FICHA_GAP) + f.h;
    if (cur.length > 0 && curH + add > PACK_AVAIL) {
      pages.push(cur);
      cur = [];
      curH = 0;
    }
    cur.push(f.html);
    curH += cur.length === 1 ? f.h : add;
  }
  if (cur.length > 0) pages.push(cur);
  if (pages.length === 0) pages.push([]); // sin fichas (no debería: RPC exige ≥1)

  // 3) Ubicar el bloque de totales: en la última página si entra, si no, nueva.
  const last = pages[pages.length - 1]!;
  // Alto real usado por la última página = suma de alturas medidas + gaps.
  const lastUsed = last.reduce(
    (acc, blockHtml, i) => acc + (fichas.find((f) => f.html === blockHtml)?.h ?? 0) + (i > 0 ? FICHA_GAP : 0),
    0,
  );
  const totalsGap = last.length > 0 ? 28 : 0;
  if (lastUsed + totalsGap + totalsH <= PACK_AVAIL) {
    last.push(`<div style="height:8px"></div>${totals}`);
  } else {
    pages.push([totals]);
  }

  // 4) Construir el HTML final de cada página con numeración correcta.
  const pageTotal = 1 + pages.length; // +1 portada
  const out: string[] = [coverHtml(doc, logoWhite, pageTotal)];
  pages.forEach((blocks, i) => {
    out.push(bodyPageHtml(blocks.join(''), doc, i + 2, pageTotal));
  });
  return out;
}

// --------------------------------------------------------------------------
// Assets (logo → data URL, cacheado)
// --------------------------------------------------------------------------
async function urlToDataUrl(url: string | null): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith('data:')) return url;
  return new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), 5000);
    img.onload = () => {
      clearTimeout(timer);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0);
        resolve(canvas.toDataURL('image/png'));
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
