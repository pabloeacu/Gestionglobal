// sanitizeRich · saneo + utilidades del texto enriquecido de las secciones del
// Presupuesto (DGG-282 · ronda 2). El cuerpo de cada sección ahora es HTML
// (sale del editor TipTap: negrita, itálica, subrayado, viñetas, color de marca).
//
// El render del PDF y el preview vuelcan ese HTML a un host → SIEMPRE se sanea
// antes (defensa en profundidad; TipTap ya emite HTML acotado, pero el snapshot
// viaja por la BD). Allowlist mínima: formato inline + párrafos + listas; de
// `style` sólo se conserva `color`. No se usan hooks globales de DOMPurify (para
// no pisar el hook de <a> de SafeHtml).

import DOMPurify from 'dompurify';

// Tags que puede producir el editor de secciones (StarterKit acotado + Underline
// + TextStyle/Color). Sin <a>, sin headings, sin imágenes embebidas en el cuerpo.
export const SECCION_ALLOWED_TAGS = [
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'span', 'ul', 'ol', 'li',
];

/** Sanea el HTML de una sección y deja de `style` sólo `color`. Browser-only. */
export function sanitizeSeccionHtml(html: string | null | undefined): string {
  const clean = DOMPurify.sanitize(html ?? '', {
    ALLOWED_TAGS: SECCION_ALLOWED_TAGS,
    ALLOWED_ATTR: ['style'],
    ALLOW_DATA_ATTR: false,
  });
  if (typeof document === 'undefined') return clean;
  const tpl = document.createElement('div');
  tpl.innerHTML = clean;
  tpl.querySelectorAll<HTMLElement>('[style]').forEach((el) => {
    const color = el.style.color;
    el.removeAttribute('style');
    if (color) el.style.color = color;
  });
  return tpl.innerHTML;
}

/** Largo del texto plano (para contadores / validación de "sin contenido"). */
export function seccionTextLength(html: string | null | undefined): number {
  return seccionPlainText(html).length;
}

/** Texto plano del cuerpo (sin tags), colapsando espacios. */
export function seccionPlainText(html: string | null | undefined): string {
  if (!html) return '';
  if (typeof document === 'undefined') {
    return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const d = document.createElement('div');
  d.innerHTML = DOMPurify.sanitize(html, { ALLOWED_TAGS: SECCION_ALLOWED_TAGS, ALLOWED_ATTR: [] });
  return (d.textContent || '').replace(/\s+/g, ' ').trim();
}

function escapeHtml(s: string): string {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * Convierte texto plano (párrafos separados por línea en blanco, líneas que
 * arrancan con "- "/"• "/"* " = viñetas) a HTML de sección. Sólo para migrar
 * defaults/snapshots viejos escritos como texto plano; el editor ya emite HTML.
 */
export function plainToSectionHtml(text: string | null | undefined): string {
  const raw = String(text ?? '');
  // Si ya es HTML, no tocar. El editor (TipTap) y los defaults SIEMPRE emiten
  // un tag de bloque al inicio (`<p>` / `<ul>` / …). Anclar la detección al
  // inicio evita el falso positivo de un texto plano que contenga un `<letra`
  // suelto (ej. "a<b") — que, tratado como HTML, se mutilaría al sanitizar
  // (E-GG-340g · auditoría §6 ronda 2). Un texto plano nunca arranca con `<p>`.
  if (/^\s*<(p|ul|ol|h[1-6]|div|blockquote|figure|pre)[\s/>]/i.test(raw)) return raw;
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let para: string[] = [];
  let bullets: string[] = [];
  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${escapeHtml(para.join(' '))}</p>`);
      para = [];
    }
  };
  const flushBullets = () => {
    if (bullets.length) {
      out.push(`<ul>${bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`);
      bullets = [];
    }
  };
  for (const rawLine of lines) {
    const t = rawLine.trim();
    if (t === '') {
      flushPara();
      flushBullets();
      continue;
    }
    const m = t.match(/^[-•*]\s+(.*)$/);
    if (m) {
      flushPara();
      bullets.push(m[1]!);
    } else {
      flushBullets();
      para.push(t);
    }
  }
  flushPara();
  flushBullets();
  return out.join('');
}
