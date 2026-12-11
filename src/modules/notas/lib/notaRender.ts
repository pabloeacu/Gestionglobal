// notaRender · renderizado de la NOTA institucional en A4 (DGG-281).
//
// Replica PIXEL-FIEL el formato de la constancia de alumno regular
// (ConstanciaPremium) — banda cian arriba/abajo, birrete, logo centrado,
// "Buenos Aires, <fecha>", bloque destinatario, cuerpo justificado con
// sangría + **negritas**, firmas y pie — y le agrega:
//   · línea "Asunto:" (propia de una nota, no de la constancia)
//   · AUTOFIT: comprime el membrete y, al final, el cuerpo, para que SIEMPRE
//     entre en 1 sola página A4 sin pisar el pie (lección de la carta de becas).
//   · dos membretes: 'fundplata' (logo+firmas Parente/Acuña + birrete académico)
//     y 'gestion_global' (lockup de la estrella + firma tipeada Saveriano +
//     motivo triangular de marca en la cabecera, SIN birrete — GG es mucho más
//     que cursos; el ícono académico sólo aplica al campus de FUNDPLATA).
//
// Lecciones capitalizadas de generateConstanciaPdf (NO reinventar):
//   · urlToDataUrl vía <img>+canvas (no fetch → evita 403 del checkpoint Vercel)
//   · host visible con opacity:0, data-gg-classic (PDF siempre identidad clásica)
//   · esperar fonts + imgs; polling con setTimeout, nunca rAF (E-GG-95)
//   · toPng skipFonts:true + pixelRatio 3 + retry; jsPDF A4 portrait

import jsPDF from 'jspdf';
import { toPng } from 'html-to-image';
import type { NotaMembrete } from '@/services/api/notas';

export const CONST_W = 794;
export const CONST_H = 1123;

// --------------------------------------------------------------------------
// Membretes (presets de marca)
// --------------------------------------------------------------------------
interface FirmaSpec {
  imgUrl: string | null;   // ruta del asset (null = firma tipeada, sin imagen)
  nombre: string;
  cargo: string;
}
export interface MembreteConfig {
  key: NotaMembrete;
  label: string;
  logoUrl: string;
  logoMax: number;
  footerRight: string;
  firmas: FirmaSpec[];
}

export const MEMBRETES: Record<NotaMembrete, MembreteConfig> = {
  fundplata: {
    key: 'fundplata',
    label: 'FUNDPLATA',
    logoUrl: '/cert/logo-fundplata.png',
    logoMax: 90,
    footerRight: 'FUNDPLATA · GESTIÓN GLOBAL',
    firmas: [
      { imgUrl: '/cert/firma-parente.png', nombre: 'Pablo M. Parente', cargo: 'Presidente FU.DE.CO.IN.' },
      { imgUrl: '/cert/firma-acuna.png', nombre: 'Dr. Pablo E. Acuña', cargo: 'Director Académico' },
    ],
  },
  gestion_global: {
    key: 'gestion_global',
    label: 'Gestión Global',
    logoUrl: '/logo-color.png',
    logoMax: 132,
    footerRight: 'GESTIÓN GLOBAL',
    firmas: [
      // Firmante GG decidido por Pablo (sin imagen de firma en el repo todavía).
      { imgUrl: null, nombre: 'Lic. José L. Saveriano', cargo: 'Gerencia' },
    ],
  },
};

// --------------------------------------------------------------------------
// Contenido + layout
// --------------------------------------------------------------------------
export interface NotaRenderContent {
  lugar: string;
  destinatarioBloque: string;
  asunto: string;
  cuerpo: string;
  /** Fecha a imprimir. Si se omite, se usa la fecha de hoy. */
  fecha?: Date;
}

interface ResolvedFirma { img: string | null; nombre: string; cargo: string; }
interface ResolvedAssets { logo: string | null; firmas: ResolvedFirma[]; }

interface LayoutVars {
  padX: number; padTop: number; logoMax: number; gapLogo: number; dateFs: number;
  gapDest: number; destFs: number; destLh: number; gapBody: number; bodyFs: number;
  bodyLh: number; paraGap: number; asuntoGap: number; firmaH: number; firmasMb: number;
}

function defaultVars(cfg: MembreteConfig): LayoutVars {
  return {
    padX: 82, padTop: 48, logoMax: cfg.logoMax, gapLogo: 40, dateFs: 14.5,
    gapDest: 34, destFs: 14, destLh: 1.5, gapBody: 30, bodyFs: 14,
    bodyLh: 1.7, paraGap: 18, asuntoGap: 18, firmaH: 138, firmasMb: 58,
  };
}

// --------------------------------------------------------------------------
// Utilidades de texto
// --------------------------------------------------------------------------
const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
export function fechaLargaEs(d: Date): string {
  return `${d.getDate()} de ${MESES[d.getMonth()]} de ${d.getFullYear()}`;
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** Convierte **texto** en <strong> (resto escapado). */
function negritas(raw: string): string {
  return raw
    .split('**')
    .map((part, i) =>
      i % 2 === 1
        ? `<strong style="font-weight:700">${escapeHtml(part)}</strong>`
        : escapeHtml(part),
    )
    .join('');
}

/** Separa el cuerpo en párrafos (línea en blanco = nuevo párrafo). */
export function splitParrafos(cuerpo: string): string[] {
  return cuerpo
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

// --------------------------------------------------------------------------
// HTML del documento (#page)
// --------------------------------------------------------------------------
export function buildNotaPageHtml(
  content: NotaRenderContent,
  cfg: MembreteConfig,
  v: LayoutVars,
  assets: ResolvedAssets,
): string {
  const cyan = '#009eca', cyanLight = '#7fc3dc', ink = '#0f172a', inkSoft = '#475569';
  const fecha = fechaLargaEs(content.fecha ?? new Date());
  const lugar = content.lugar.trim() || 'Buenos Aires';

  const parrafos = splitParrafos(content.cuerpo);
  const bodyParas = parrafos
    .map((p) => {
      const long = p.replace(/\*\*/g, '').length > 90;
      return `<p style="margin:${v.paraGap}px 0 0;font-size:${v.bodyFs}px;line-height:${v.bodyLh};text-align:${long ? 'justify' : 'left'};text-indent:${long ? 42 : 0}px;color:#1e293b">${negritas(p)}</p>`;
    })
    .join('');

  const firma = (f: ResolvedFirma) => {
    const top = f.img
      ? `<img src="${f.img}" style="height:${v.firmaH}px;max-width:288px;object-fit:contain;display:block;margin:0 auto -16px" />`
      : `<div style="height:${Math.round(v.firmaH * 0.42)}px"></div>`;
    return `
    <div style="text-align:center;width:300px">
      ${top}
      <div style="border-top:1.4px solid ${inkSoft};width:260px;margin:0 auto;padding-top:7px">
        <p style="margin:0;font-size:12.5px;font-weight:700;letter-spacing:.4px;text-transform:uppercase;color:${ink}">${escapeHtml(f.nombre)}</p>
        <p style="margin:2px 0 0;font-size:11px;color:${inkSoft}">${escapeHtml(f.cargo)}</p>
      </div>
    </div>`;
  };

  const logoImg = assets.logo
    ? `<img src="${assets.logo}" style="max-height:${v.logoMax}px;max-width:280px;object-fit:contain" />`
    : '';

  // Decoración de cabecera según membrete:
  //  · FUNDPLATA: birrete académico — su campus SÓLO dicta cursos, el ícono
  //    académico aplica. Se mantiene EXACTO (cambio aditivo, no se toca).
  //  · GESTIÓN GLOBAL: GG es mucho más que cursos → el birrete NO corresponde
  //    (pedido de Pablo, DGG-281). En su lugar, motivo triangular de marca
  //    (mismo lenguaje gráfico que TrianglesAccent / banners premium): un cluster
  //    top-right donde estaba el birrete + uno top-left espejado y más tenue,
  //    enmarcando el lockup. Deja la parte superior con más diseño que el pie
  //    plano (top ≠ bottom, que antes eran idénticos). Opacidad 6–17% (la guía
  //    de marca pide 10–16% en headers) → textura sutil, legible sobre papel.
  const capFp = `<svg width="58" height="58" viewBox="0 0 24 24" fill="none" stroke="${cyan}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" style="position:absolute;top:40px;left:${CONST_W - 86 - 58}px">
      <path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>
    </svg>`;
  // Paths del cluster canónico (TrianglesAccent, viewBox 0 0 200 200). El cluster
  // izquierdo se ESPEJA pre-computando las coords (x' = 200 − x) en vez de usar
  // transform:scaleX(-1): html-to-image reconstruye el DOM al generar el PDF y un
  // transform en un descendiente SVG no siempre se honra → coords espejadas = mismo
  // resultado en preview y en PDF, sin depender del soporte de transform.
  const triR = ['M40 10 L90 10 L40 60 Z', 'M100 10 L150 10 L100 60 Z', 'M40 70 L90 70 L40 120 Z', 'M155 30 L185 30 L155 60 Z', 'M105 75 L135 75 L105 105 Z'];
  const triL = ['M160 10 L110 10 L160 60 Z', 'M100 10 L50 10 L100 60 Z', 'M160 70 L110 70 L160 120 Z', 'M45 30 L15 30 L45 60 Z', 'M95 75 L65 75 L95 105 Z'];
  const triCluster = (o: { size: number; side: 'left' | 'right'; paths: string[]; ops: number[] }): string => {
    const paths = o.paths.map((d, i) => `<path d="${d}" opacity="${o.ops[i]}" />`).join('');
    const sideCss = o.side === 'right' ? 'right:0' : 'left:0';
    return `<svg aria-hidden="true" viewBox="0 0 200 200" width="${o.size}" height="${o.size}" fill="${cyan}" style="position:absolute;top:8px;${sideCss}"><g>${paths}</g></svg>`;
  };
  const triGG =
    triCluster({ size: 150, side: 'right', paths: triR, ops: [0.17, 0.11, 0.08, 0.12, 0.055] }) +
    triCluster({ size: 122, side: 'left', paths: triL, ops: [0.11, 0.07, 0.05, 0.08, 0.038] });
  const headerDecoration = cfg.key === 'fundplata' ? capFp : triGG;

  return `
  <div id="page" style="width:${CONST_W}px;height:${CONST_H}px;background:#fff;position:relative;overflow:hidden;font-family:'Inter',system-ui,-apple-system,sans-serif;color:${ink}">
    <div style="position:absolute;top:0;left:0;width:${CONST_W}px;height:8px;background:linear-gradient(90deg,${cyan} 0%,${cyan} 55%,${cyanLight} 100%)"></div>
    ${headerDecoration}
    <div id="content" style="position:absolute;top:8px;left:0;width:${CONST_W}px;height:${CONST_H - 8}px;padding:${v.padTop}px ${v.padX}px 0;display:flex;flex-direction:column">
      <div style="text-align:center">${logoImg}</div>
      <p style="margin:${v.gapLogo}px 0 0;text-align:right;font-size:${v.dateFs}px;color:${ink}">${escapeHtml(lugar)}, ${fecha}</p>
      <p style="margin:${v.gapDest}px 0 0;font-size:${v.destFs}px;font-weight:600;line-height:${v.destLh};white-space:pre-line;color:${ink}">${escapeHtml(content.destinatarioBloque)}</p>
      <p style="margin:${v.gapBody}px 0 0 0;font-size:${v.bodyFs + 0.5}px;line-height:1.5;font-weight:700;color:${ink}">Asunto: ${escapeHtml(content.asunto)}</p>
      <div style="margin-top:${v.asuntoGap}px">${bodyParas}</div>
      <div id="spacer" style="flex-grow:1"></div>
      <div id="nota-firmas" style="display:flex;justify-content:${cfg.firmas.length === 1 ? 'center' : 'space-evenly'};align-items:flex-end;margin-bottom:${v.firmasMb}px">
        ${assets.firmas.map((f) => firma(f)).join('')}
      </div>
    </div>
    <div style="position:absolute;top:${CONST_H - 46}px;left:0;width:${CONST_W}px;padding:0 ${v.padX}px;display:flex;justify-content:space-between;align-items:center">
      <p style="margin:0;font-size:9.5px;color:#94a3b8">Documento emitido por <span style="font-weight:600;color:${inkSoft}">Gestión Global</span> · gestionglobal.ar</p>
      <p style="margin:0;font-size:9.5px;color:#94a3b8;font-family:ui-monospace,'SF Mono',Menlo,monospace">${escapeHtml(cfg.footerRight)}</p>
    </div>
    <div style="position:absolute;top:${CONST_H - 8}px;left:0;width:${CONST_W}px;height:8px;background:linear-gradient(90deg,${cyanLight} 0%,${cyan} 45%,${cyan} 100%)"></div>
  </div>`;
}

// --------------------------------------------------------------------------
// Assets → data URLs (cacheado por membrete; logo+firmas no cambian)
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
    img.onerror = () => { clearTimeout(timer); resolve(null); };
    img.src = url;
  });
}

const _assetCache = new Map<NotaMembrete, ResolvedAssets>();
export async function resolveAssets(membrete: NotaMembrete): Promise<ResolvedAssets> {
  const cached = _assetCache.get(membrete);
  if (cached) return cached;
  const cfg = MEMBRETES[membrete];
  const [logo, ...firmasImgs] = await Promise.all([
    urlToDataUrl(cfg.logoUrl),
    ...cfg.firmas.map((f) => urlToDataUrl(f.imgUrl)),
  ]);
  const resolved: ResolvedAssets = {
    logo,
    firmas: cfg.firmas.map((f, i) => ({ img: firmasImgs[i] ?? null, nombre: f.nombre, cargo: f.cargo })),
  };
  _assetCache.set(membrete, resolved);
  return resolved;
}

// --------------------------------------------------------------------------
// Autofit: ajusta el layout dentro de un host DOM hasta entrar en 1 A4
// --------------------------------------------------------------------------
async function decodeImgs(host: HTMLElement): Promise<void> {
  const imgs = Array.from(host.querySelectorAll('img'));
  await Promise.all(
    imgs.map((img) =>
      // `complete` (cargada O errada) ya no vuelve a disparar load/error: resolver
      // sin esperar (A#5 · evita colgar si la img erró antes de adjuntar listeners).
      img.complete
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            img.addEventListener('load', () => resolve(), { once: true });
            img.addEventListener('error', () => resolve(), { once: true });
          }),
    ),
  );
}

/**
 * Setea host.innerHTML con el #page ya AJUSTADO para entrar en una página.
 * Devuelve el HTML final y las vars usadas. El host debe estar en el DOM
 * (no hace falta visible; con width CONST_W alcanza para medir).
 */
export async function fitNotaInto(
  host: HTMLElement,
  content: NotaRenderContent,
  membrete: NotaMembrete,
  assets: ResolvedAssets,
): Promise<{ html: string; vars: LayoutVars }> {
  const cfg = MEMBRETES[membrete];
  const v = defaultVars(cfg);
  try { if (document.fonts?.ready) await document.fonts.ready; } catch { /* noop */ }

  const FOOTER_TOP = CONST_H - 46;  // y del pie (igual que en buildNotaPageHtml)
  const CLEARANCE = 8;              // aire mínimo bajo las firmas antes del pie
  let html = buildNotaPageHtml(content, cfg, v, assets);
  for (let iter = 0; iter < 40; iter++) {
    host.innerHTML = html;
    await decodeImgs(host);
    const page$ = host.querySelector('#page') as HTMLElement | null;
    const firmas$ = host.querySelector('#nota-firmas') as HTMLElement | null;
    if (!page$ || !firmas$) break;
    // Medir la posición REAL del borde inferior del bloque de firmas (en el
    // layout de verdad, con el #spacer activo) relativa al tope del #page.
    // NO usar scrollHeight−clientHeight: scrollHeight EXCLUYE el margin-bottom
    // del último hijo (firmasMb), así que daba por "entrada" una nota cuyas
    // firmas igual pisaban el pie (bug detectado en QA visual · DGG-281 A#2).
    void page$.offsetHeight; // reflow
    const firmasBottom = firmas$.getBoundingClientRect().bottom - page$.getBoundingClientRect().top;
    const over = firmasBottom - (FOOTER_TOP - CLEARANCE);
    if (over <= 0) break; // entra → cortar en la MENOR compresión que despeja el pie
    // Comprimir PRIMERO el membrete; el cuerpo cede al final y poco (piso legible).
    v.gapLogo = Math.max(12, v.gapLogo - 2.5);
    v.gapDest = Math.max(16, v.gapDest - 2);
    v.gapBody = Math.max(16, v.gapBody - 1.8);
    v.destLh = Math.max(1.34, v.destLh - 0.02);
    v.destFs = Math.max(12.5, v.destFs - 0.18);
    v.logoMax = Math.max(58, v.logoMax - 2.5);
    v.firmaH = Math.max(100, v.firmaH - 2.5);
    v.padTop = Math.max(32, v.padTop - 1);
    v.asuntoGap = Math.max(10, v.asuntoGap - 0.8);
    v.paraGap = Math.max(8, v.paraGap - 0.9);
    v.bodyLh = Math.max(1.48, v.bodyLh - 0.012);
    v.bodyFs = Math.max(12.2, v.bodyFs - 0.12);
    html = buildNotaPageHtml(content, cfg, v, assets); // rebuild para la próxima iteración
  }
  // Coherencia html ↔ vars ↔ DOM al salir (A#3): el PDF captura el DOM y el
  // preview usa `html`; ambos deben reflejar las MISMAS vars `v`.
  host.innerHTML = html;
  await decodeImgs(host);
  return { html, vars: v };
}

// --------------------------------------------------------------------------
// PDF (A4 portrait) — mismo mecanismo que la constancia
// --------------------------------------------------------------------------
export async function renderNotaPdfBlob(
  content: NotaRenderContent,
  membrete: NotaMembrete,
): Promise<Blob> {
  const assets = await resolveAssets(membrete);

  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '0';
  host.style.top = '0';
  host.style.width = `${CONST_W}px`;
  host.style.height = `${CONST_H}px`;
  host.style.opacity = '0';
  host.style.pointerEvents = 'none';
  host.style.zIndex = '-9999';
  host.style.overflow = 'hidden';
  host.setAttribute('data-gg-classic', ''); // DGG-136: PDF siempre identidad clásica
  document.body.appendChild(host);

  try {
    await fitNotaInto(host, content, membrete, assets);
    const target = host.querySelector('#page') as HTMLElement | null;
    if (!target || target.offsetWidth === 0 || target.offsetHeight === 0) {
      throw new Error('La nota no se renderizó en el DOM. Recargá la página y reintentá.');
    }
    await decodeImgs(host);
    await new Promise((r) => setTimeout(r, 180)); // setTimeout, no rAF (E-GG-95)

    const opts = {
      width: CONST_W, height: CONST_H, pixelRatio: 3, cacheBust: true,
      skipFonts: true,
      fetchRequestInit: { credentials: 'include' as RequestCredentials },
    };
    let dataUrl: string;
    try {
      dataUrl = await toPng(target, opts);
    } catch (e) {
      console.warn('[nota-pdf] toPng falló, reintentando una vez:', e);
      await new Promise((r) => setTimeout(r, 300));
      dataUrl = await toPng(target, opts);
    }
    if (!dataUrl || !dataUrl.startsWith('data:image')) {
      throw new Error('La captura de la nota salió vacía.');
    }

    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const W = doc.internal.pageSize.getWidth();
    const H = doc.internal.pageSize.getHeight();
    doc.addImage(dataUrl, 'PNG', 0, 0, W, H, undefined, 'FAST');
    return doc.output('blob');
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
