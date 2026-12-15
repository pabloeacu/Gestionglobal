// Pop-up promocional de LexPH (landing pública). DGG-244 / DGG-282 side-task.
// REEMPLAZA al pop del Curso de Actualización (PromoActualizacionPopup): el curso
// cierra inscripciones a fin de año, así que la landing ahora empuja la
// suscripción al newsletter jurídico LexPH con su reel publicitario.
//
// Pedido de Pablo (verbatim): mismo estilo y recurso que el pop del curso, pero
// con el reel de LexPH; "variaciones, como poner el video del otro lado, para
// que la gente que ingresa no lo saltee presumiendo que es el mismo video";
// frase de gancho contundente, logo de LexPH, colores de la sección y botón
// para suscribirse.
//
// Decisiones de diseño (para que NO se lea como "más de lo mismo"):
//   - Tarjeta EDITORIAL OSCURA (navy) de punta a punta — el pop del curso era
//     claro → contraste total de un vistazo. Es además la piel real de la
//     sección LexPH de la landing (banda navy→teal con logo blanco + triángulos).
//   - Gancho en SERIF (Cormorant) grande, con palabra en cian. El curso usa
//     Sora. Kicker en GG Oswald mayúsculas (voz de marca LexPH).
//   - VARIEDAD por carga: 3 variantes {lado del video, kicker, gancho} elegidas
//     al azar en cada montaje → el video puede caer a la izquierda o a la
//     derecha y el gancho cambia, para que el visitante no lo descarte "por ser
//     el mismo". En mobile el teléfono siempre va arriba (el video manda).
//   - CTA = suscripción inline (reusa <LexphSuscripcion/>, doble opt-in) +
//     "Explorar LexPH" → /lexph (web pública, ya LIVE).
//
// Mecánica calcada del pop del curso (lógica probada): abre ~1,5s después de
// cargar la landing, en cada visita; botón flotante para reabrir; video vertical
// 9:16 en marco de celular, autoplay MUDO + botón de sonido + play manual si el
// navegador frena el autoplay; cierra con X, Esc o backdrop; bloquea el scroll.
// Vive dentro del escape data-gg-classic de la landing: el tema gg-brand NO lo toca.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { X, Volume2, VolumeX, Play, Scale, ArrowUpRight } from 'lucide-react';
import { LexphSuscripcion } from '@/modules/lexph/public/components/LexphSuscripcion';

const VIDEO_SRC = '/landing/promo/lexph-reel.mp4';
const POSTER_SRC = '/landing/promo/lexph-reel-poster.jpg';

// Variantes de presentación. `videoLeft` alterna el lado del teléfono en desktop;
// `kicker` (GG Oswald mayúsculas) y `hook` (serif editorial) cambian el gancho.
// Se elige una al azar por montaje → variedad real entre visitas (pedido de Pablo).
type Variante = {
  videoLeft: boolean;
  kicker: string;
  // El gancho se arma con una parte en cian para contundencia visual.
  hook: { pre: string; strong: string; post: string };
};

const VARIANTES: Variante[] = [
  {
    videoLeft: true,
    kicker: 'Novedad jurídica · LexPH',
    hook: { pre: 'El fallo que te cambia la próxima ', strong: 'liquidación', post: '.' },
  },
  {
    videoLeft: false,
    kicker: 'Inteligencia jurídica · LexPH',
    hook: { pre: 'Novedades jurídicas de PH, ', strong: 'antes', post: ' de que te las reclamen.' },
  },
  {
    videoLeft: true,
    kicker: 'Edición nueva · LexPH',
    hook: { pre: 'Lo que cambió esta semana en ', strong: 'propiedad horizontal', post: '.' },
  },
];

export function PromoLexphPopup() {
  const [open, setOpen] = useState(false);
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Variante fija por montaje (no cambia mientras el pop está vivo; sí entre visitas).
  const variante = useMemo(() => VARIANTES[Math.floor(Math.random() * VARIANTES.length)]!, []);

  // Apertura automática al cargar (con un respiro para no atropellar el hero).
  useEffect(() => {
    const t = setTimeout(() => setOpen(true), 1500);
    return () => clearTimeout(t);
  }, []);

  // Reproducir al abrir, pausar al cerrar. Si el navegador bloquea el autoplay,
  // reintentamos al primer gesto del usuario.
  useEffect(() => {
    const v = videoRef.current;
    if (!open || !v) {
      v?.pause();
      return;
    }
    v.currentTime = 0;
    v.muted = true;
    setMuted(true);
    const tryPlay = () => v.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    void tryPlay();
    const onGesture = () => {
      if (v.paused) void tryPlay();
    };
    window.addEventListener('pointerdown', onGesture, { once: true });
    window.addEventListener('keydown', onGesture, { once: true });
    return () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };
  }, [open]);

  // Cerrar con Escape + bloquear scroll del body mientras está abierto.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open]);

  const toggleSound = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const next = !v.muted;
    v.muted = next;
    setMuted(next);
    if (!next) void v.play().catch(() => {});
  }, []);

  return (
    <>
      {/* Botón flotante para (re)abrir el pop cuando está cerrado */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 rounded-full bg-[#009eca] px-5 py-3 text-sm font-semibold text-white shadow-xl transition hover:bg-[#0089b0] hover:shadow-2xl focus:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300/50"
          aria-label="Ver video de LexPH"
        >
          <Scale size={16} />
          LexPH · Novedades
        </button>
      )}

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="LexPH — novedades jurídicas en propiedad horizontal"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div className="relative my-auto w-full max-w-3xl overflow-hidden rounded-3xl bg-[#0b1f33] text-white shadow-2xl ring-1 ring-white/10">
            {/* Cerrar */}
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="absolute right-3 top-3 z-10 grid h-9 w-9 place-items-center rounded-full bg-white/10 text-white/80 backdrop-blur transition hover:bg-white/20 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
              aria-label="Cerrar"
            >
              <X size={18} />
            </button>

            {/* Mobile: teléfono arriba (DOM order), mensaje abajo.
                Desktop: el lado del video depende de la variante (videoLeft). */}
            <div className="grid gap-0 sm:grid-cols-2">
              {/* Teléfono con el reel de LexPH */}
              <div
                className={`relative flex items-center justify-center overflow-hidden bg-gradient-to-br from-[#0b1f33] via-[#122f4c] to-[#13596b] p-6 sm:p-8 ${
                  variante.videoLeft ? 'sm:order-1' : 'sm:order-2 sm:border-l sm:border-white/10'
                }`}
              >
                {/* Motivo triangular de marca (detrás del teléfono) */}
                <TrianglesBackdrop />
                <div className="relative shrink-0">
                  {/* Bisel del teléfono — envuelve la pantalla a su tamaño real */}
                  <div className="rounded-[2.4rem] bg-slate-950 p-[7px] shadow-2xl ring-1 ring-white/10">
                    {/* Pantalla EXACTAMENTE 9:16 = ratio del reel (1080×1920) → object-cover no recorta */}
                    <div className="relative w-[206px] overflow-hidden rounded-[2rem] bg-black sm:w-[228px]" style={{ aspectRatio: '9 / 16' }}>
                      <video
                        ref={videoRef}
                        className="absolute inset-0 h-full w-full object-cover"
                        src={VIDEO_SRC}
                        poster={POSTER_SRC}
                        autoPlay
                        muted
                        loop
                        playsInline
                        preload="auto"
                        onPlay={() => setPlaying(true)}
                        onPause={() => setPlaying(false)}
                      />
                      {/* Play manual si el navegador frenó el autoplay */}
                      {!playing && (
                        <button
                          type="button"
                          onClick={() => {
                            const v = videoRef.current;
                            if (v) void v.play().then(() => setPlaying(true)).catch(() => {});
                          }}
                          className="absolute inset-0 grid place-items-center focus:outline-none"
                          aria-label="Reproducir video"
                        >
                          <span className="grid h-14 w-14 place-items-center rounded-full bg-white/90 text-[#0b1f33] shadow-lg transition hover:scale-105">
                            <Play size={24} className="ml-0.5 fill-current" />
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                  {/* Notch sobre el bisel */}
                  <div className="pointer-events-none absolute left-1/2 top-[7px] h-4 w-20 -translate-x-1/2 rounded-b-xl bg-slate-950" />
                  {/* Botón de sonido */}
                  <button
                    type="button"
                    onClick={toggleSound}
                    className="absolute bottom-4 right-4 grid h-9 w-9 place-items-center rounded-full bg-black/55 text-white backdrop-blur transition hover:bg-black/75 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
                    aria-label={muted ? 'Activar sonido' : 'Silenciar'}
                  >
                    {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                  </button>
                </div>
              </div>

              {/* Mensaje + suscripción */}
              <div
                className={`flex flex-col justify-center gap-4 border-t border-white/10 p-6 sm:border-t-0 sm:p-8 ${
                  variante.videoLeft ? 'sm:order-2 sm:border-l sm:border-white/10' : 'sm:order-1'
                }`}
              >
                {/* self-start + ancho explícito: evita que el flex-col (align-items:stretch)
                    estire el logo a lo ancho del panel y lo deforme (ratio nativo 900×304). */}
                <img src="/brand/lexph-logo-white.png" alt="LexPH" className="h-auto w-[150px] max-w-[62%] self-start" />
                <p className="font-gg-display text-[11px] font-semibold uppercase tracking-[0.16em] text-[#9cc7e4]">
                  {variante.kicker}
                </p>
                <h2
                  className="text-[1.75rem] font-semibold leading-[1.1] text-white sm:text-[2rem]"
                  style={{ fontFamily: "'Cormorant Garamond', Georgia, serif" }}
                >
                  {variante.hook.pre}
                  <span className="text-[#38bdf8]">{variante.hook.strong}</span>
                  {variante.hook.post}
                </h2>
                <p className="text-sm leading-relaxed text-white/75">
                  Fallos, normativas e insights de propiedad horizontal, explicados para
                  administrar mejor — <strong className="font-semibold text-white/90">gratis, a tu correo</strong>.
                </p>

                {/* Suscripción inline (doble opt-in). Estilada para fondo oscuro. */}
                <div className="mt-0.5">
                  <LexphSuscripcion />
                </div>

                <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Link
                    to="/lexph"
                    onClick={() => setOpen(false)}
                    className="group inline-flex items-center justify-center gap-1.5 rounded-full border border-white/30 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-white hover:text-[#0b1f33] focus:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300/40"
                  >
                    Explorar LexPH
                    <ArrowUpRight size={16} className="transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </Link>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="inline-flex items-center justify-center rounded-xl px-4 py-2.5 text-sm font-medium text-white/55 transition hover:text-white/90"
                  >
                    Ahora no
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-white/45">Un servicio de Gestión Global · sin spam, baja con un clic</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// Motivo triangular de marca (mismo lenguaje que TrianglesAccent, pero inline y
// posicionado para el panel del teléfono). Decorativo, no interactivo.
function TrianglesBackdrop() {
  return (
    <svg
      className="pointer-events-none absolute right-0 top-0 h-40 w-40 text-[#009eca] opacity-30"
      viewBox="0 0 200 200"
      fill="currentColor"
      aria-hidden
    >
      <path d="M40 10 L90 10 L40 60 Z" opacity="0.55" />
      <path d="M100 10 L150 10 L100 60 Z" opacity="0.35" />
      <path d="M40 70 L90 70 L40 120 Z" opacity="0.25" />
      <path d="M155 30 L185 30 L155 60 Z" opacity="0.35" />
      <path d="M105 75 L135 75 L105 105 Z" opacity="0.18" />
    </svg>
  );
}
