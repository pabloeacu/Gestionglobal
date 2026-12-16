// DGG-284 · Pantalla pública "próximamente" de un formulario pausado.
//
// Cuando un formulario está en `modo_proximamente`, su página pública NO muestra
// el formulario: muestra esta pantalla branded con una captura de email. Quien
// deje su correo queda en `formulario_interesados` y recibe un mail de
// confirmación; cuando gerencia reabra las inscripciones (apaga el modo), un
// trigger les avisa (Fase A2). Mantiene la misma identidad visual que
// FormularioPublicoPage (hero cian→teal + triángulos) para no romper el flujo.

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Sparkles, BellRing, CheckCircle2, Loader2, ArrowLeft } from 'lucide-react';
import { TrianglesAccent } from '@/components/brand/TrianglesAccent';
import { SiteNav } from '@/components/site/SiteNav';
import { SiteFooter } from '@/components/site/SiteFooter';
import { registrarInteres, type FormularioRow } from '@/services/api/formularios';
import { humanizeError } from '@/lib/errors';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function FormularioProximamente({ formulario }: { formulario: FormularioRow }) {
  const [nombre, setNombre] = useState('');
  const [email, setEmail] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [listo, setListo] = useState(false);
  // DGG-284 §6 (A#3): si la RPC rechaza (p.ej. gerencia reabrió las inscripciones
  // mientras esta pantalla estaba abierta), mostramos un aviso con CTA a recargar
  // en vez de un rechazo seco.
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const titulo =
    formulario.proximamente_titulo?.trim() || 'Las inscripciones abren en breve';
  const cuerpo =
    formulario.proximamente_cuerpo?.trim() ||
    `Estamos preparando la próxima edición de «${formulario.titulo}». Dejanos tu correo y vas a ser de los primeros en enterarte en cuanto se habiliten las inscripciones.`;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (enviando) return; // §6 A#6: evita doble-submit por carrera
    setErrMsg(null);
    const mail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(mail)) {
      setErrMsg('Ingresá un correo electrónico válido.');
      return;
    }
    setEnviando(true);
    const res = await registrarInteres({
      slug: formulario.slug,
      email: mail,
      nombre: nombre.trim() || undefined,
    });
    setEnviando(false);
    if (!res.ok) {
      setErrMsg(humanizeError(res.error));
      return;
    }
    setListo(true);
  }

  return (
    <div data-gg="publico" className="min-h-screen bg-white font-sans">
      <SiteNav darkHero />

      <header className="relative overflow-hidden bg-gradient-to-br from-brand-cyan via-brand-cyan to-brand-teal py-16 text-white">
        <TrianglesAccent position="top-right" size={220} tone="cyan" density="rich" className="opacity-60" />
        <TrianglesAccent position="bottom-left" size={180} tone="teal" density="soft" className="opacity-40" />
        <div className="relative mx-auto max-w-3xl px-6">
          <p className="kicker inline-flex items-center gap-1.5 text-white/85">
            <Sparkles size={14} /> Próximamente
          </p>
          <h1 className="mt-2 font-display text-3xl font-bold leading-tight sm:text-4xl">
            {formulario.titulo}
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-white/85 sm:text-base">
            Todavía no abrimos las inscripciones — pero te avisamos apenas estén disponibles.
          </p>
        </div>
      </header>

      <main className="mx-auto -mt-8 max-w-xl px-6 pb-16 sm:pb-24">
        <div className="relative overflow-hidden rounded-3xl border border-slate-200 bg-white p-7 shadow-[0_24px_60px_-30px_rgba(0,93,105,0.35)] sm:p-9">
          {listo ? (
            <div className="text-center">
              <span className="mx-auto mb-5 grid h-16 w-16 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
                <CheckCircle2 size={30} />
              </span>
              <h2 className="font-display text-2xl font-extrabold leading-tight text-brand-ink">
                ¡Listo! Te anotamos.
              </h2>
              <p className="mx-auto mt-3 max-w-md text-[15px] leading-relaxed text-brand-muted">
                Te vamos a escribir a{' '}
                <strong className="break-words text-brand-ink">{email.trim().toLowerCase()}</strong>{' '}
                apenas se habiliten las inscripciones de «{formulario.titulo}». Revisá tu casilla
                (y la carpeta de spam, por las dudas).
              </p>
              <p className="mt-6 font-display text-base font-bold text-brand-cyan">#AliadosDeTuTiempo</p>
              <Link
                to="/"
                className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-brand-cyan hover:underline"
              >
                <ArrowLeft size={14} /> Volver al inicio
              </Link>
            </div>
          ) : (
            <>
              <span className="mb-5 grid h-14 w-14 place-items-center rounded-2xl bg-brand-cyan-pale text-brand-cyan">
                <BellRing size={26} />
              </span>
              <h2 className="font-display text-2xl font-extrabold leading-tight text-brand-ink sm:text-[28px]">
                {titulo}
              </h2>
              <p className="mt-3 text-[15px] leading-relaxed text-brand-muted">{cuerpo}</p>

              <form onSubmit={onSubmit} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="prox-nombre" className="mb-1 block text-sm font-semibold text-brand-ink">
                    Nombre <span className="font-normal text-brand-muted">(opcional)</span>
                  </label>
                  <input
                    id="prox-nombre"
                    type="text"
                    value={nombre}
                    onChange={(e) => setNombre(e.target.value)}
                    placeholder="Tu nombre"
                    autoComplete="name"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-brand-ink outline-none transition focus:border-brand-cyan focus:ring-2 focus:ring-brand-cyan/20"
                  />
                </div>
                <div>
                  <label htmlFor="prox-email" className="mb-1 block text-sm font-semibold text-brand-ink">
                    Correo electrónico <span className="text-brand-cyan">*</span>
                  </label>
                  <input
                    id="prox-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="tu@correo.com"
                    autoComplete="email"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-brand-ink outline-none transition focus:border-brand-cyan focus:ring-2 focus:ring-brand-cyan/20"
                  />
                </div>
                {errMsg && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                    <p>{errMsg}</p>
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      className="mt-1.5 font-semibold text-amber-900 underline underline-offset-2 hover:text-amber-950"
                    >
                      Actualizar la página
                    </button>
                    <span className="text-amber-700"> — puede que las inscripciones ya estén abiertas.</span>
                  </div>
                )}
                <button
                  type="submit"
                  disabled={enviando}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-brand-cyan px-5 py-3 font-display text-sm font-semibold uppercase tracking-wide text-white transition hover:bg-brand-cyan/90 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {enviando ? (
                    <>
                      <Loader2 size={16} className="animate-spin" /> Anotándote…
                    </>
                  ) : (
                    <>
                      <BellRing size={16} /> Avisame cuando abra
                    </>
                  )}
                </button>
                <p className="text-center text-xs leading-relaxed text-brand-muted">
                  Usamos tu correo sólo para avisarte de la apertura de inscripciones. Sin spam.
                </p>
              </form>
            </>
          )}
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
