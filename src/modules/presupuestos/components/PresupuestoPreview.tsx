// PresupuestoPreview · preview en vivo del PDF (WYSIWYG multipágina).
// Renderiza las MISMAS páginas #page que exporta el PDF (mismo motor
// `composePages`), cada una en un "papel" A4 escalado al ancho de la columna.
// El empaque corre en un host oculto EFÍMERO por-run (no parpadea ni colisiona
// entre cambios rápidos) y el resultado se vuelca a los papeles visibles.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PW, PH, composePages, resolveLogoWhite, type PresupuestoDocData } from '../lib/presupuestoRender';

interface Props {
  doc: PresupuestoDocData;
}

export function PresupuestoPreview({ doc }: Props) {
  const outerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.6);
  const [pages, setPages] = useState<string[]>([]);
  const [ready, setReady] = useState(false);

  useLayoutEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const recompute = () => {
      const w = el.clientWidth;
      if (w > 0) setScale(Math.min(1, w / PW));
    };
    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const handle = setTimeout(async () => {
      const measure = document.createElement('div');
      measure.setAttribute('data-gg-classic', '');
      measure.setAttribute('aria-hidden', 'true');
      Object.assign(measure.style, {
        position: 'fixed', left: '0', top: '0', width: `${PW}px`, height: `${PH}px`,
        opacity: '0', pointerEvents: 'none', zIndex: '-9999', overflow: 'hidden',
      });
      document.body.appendChild(measure);
      try {
        const logo = await resolveLogoWhite();
        if (cancelled) return;
        const html = await composePages(measure, doc, logo);
        if (cancelled) return;
        setPages(html);
        setReady(true);
      } catch {
        /* preview best-effort */
      } finally {
        measure.remove();
      }
    }, 240);
    return () => { cancelled = true; clearTimeout(handle); };
  }, [doc]);

  return (
    <div ref={outerRef} className="w-full" style={{ opacity: ready ? 1 : 0, transition: 'opacity .15s' }}>
      <div className="flex flex-col items-start gap-4">
        {pages.map((html, i) => (
          <div key={i} style={{ width: PW * scale, height: PH * scale }}>
            <div style={{ transformOrigin: 'top left', transform: `scale(${scale})` }}>
              <div
                data-gg-classic=""
                className="shadow-md ring-1 ring-slate-200"
                style={{ width: PW, height: PH, background: '#fff', overflow: 'hidden' }}
                dangerouslySetInnerHTML={{ __html: html }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
