// NotaPreview · preview en vivo del PDF de la nota (WYSIWYG).
// Renderiza el MISMO #page que exporta el PDF, ya pasado por el autofit, en un
// "papel" A4 escalado a lo ancho de la columna. El fit corre en un host oculto
// EFÍMERO (uno por run) para no parpadear ni colisionar entre cambios rápidos;
// el resultado se vuelca al papel visible en un solo paso.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  CONST_W,
  CONST_H,
  resolveAssets,
  fitNotaInto,
  type NotaRenderContent,
} from '../lib/notaRender';
import type { NotaMembrete } from '@/services/api/notas';

interface Props {
  content: NotaRenderContent;
  membrete: NotaMembrete;
}

export function NotaPreview({ content, membrete }: Props) {
  const outerRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.6);
  const [ready, setReady] = useState(false);

  // Escala del papel al ancho disponible.
  useLayoutEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const recompute = () => {
      const w = el.clientWidth;
      if (w > 0) setScale(Math.min(1, w / CONST_W));
    };
    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fit + render al cambiar contenido/membrete (debounced).
  useEffect(() => {
    let cancelled = false;
    const handle = setTimeout(async () => {
      const paper = paperRef.current;
      if (!paper) return;
      // Host de medición EFÍMERO por-run: dos fits concurrentes no comparten DOM
      // (A#4 · DGG-281). Se remueve en finally pase lo que pase.
      const measure = document.createElement('div');
      measure.setAttribute('data-gg-classic', '');
      measure.setAttribute('aria-hidden', 'true');
      Object.assign(measure.style, {
        position: 'fixed', left: '0', top: '0', width: `${CONST_W}px`, height: `${CONST_H}px`,
        opacity: '0', pointerEvents: 'none', zIndex: '-9999', overflow: 'hidden',
      });
      document.body.appendChild(measure);
      try {
        const assets = await resolveAssets(membrete);
        if (cancelled) return;
        const { html } = await fitNotaInto(measure, content, membrete, assets);
        if (cancelled) return;
        paper.innerHTML = html;
        setReady(true);
      } catch {
        /* preview best-effort */
      } finally {
        measure.remove();
      }
    }, 220);
    return () => { cancelled = true; clearTimeout(handle); };
  }, [content, membrete]);

  return (
    <div ref={outerRef} className="w-full" style={{ height: CONST_H * scale }}>
      {/* papel visible escalado */}
      <div style={{ transformOrigin: 'top left', transform: `scale(${scale})` }}>
        <div
          ref={paperRef}
          data-gg-classic=""
          className="rounded-sm shadow-md ring-1 ring-slate-200"
          style={{ width: CONST_W, height: CONST_H, background: '#fff', overflow: 'hidden', opacity: ready ? 1 : 0, transition: 'opacity .15s' }}
        />
      </div>
    </div>
  );
}
