// narrativas · defaults institucionales de las secciones de presentación del
// Presupuesto (DGG-282 · item 5 + ronda 2). "Quiénes somos", "Beneficios de la
// plataforma" y una "Sección libre" se pre-cargan como PROTOTIPO editable: el
// wizard los copia al snapshot, el usuario los edita por presupuesto (texto
// enriquecido + banner de imagen) y el snapshot los congela.
//
// Fuente única del texto/imagen por defecto. Cada presupuesto guarda su propia
// copia (editable + posición + ojito + imagen), así cambiar este archivo NO
// altera un presupuesto ya emitido. Voseo rioplatense, coherente con el seed de
// narrativa por servicio (mig 0785). El cuerpo ahora es HTML (editor TipTap).

import type {
  PresupuestoSeccion,
  PresupuestoSecciones,
  PresupuestoVisibilidad,
} from '@/services/api/presupuestos';
import { plainToSectionHtml } from './sanitizeRich';

/** Las 3 secciones siempre presentes (lo que maneja el wizard en memoria). */
export interface SeccionesCompletas {
  quienes_somos: PresupuestoSeccion;
  beneficios: PresupuestoSeccion;
  libre: PresupuestoSeccion;
}

// Imágenes de banner por defecto (assets de marca optimizados en public/).
export const IMAGEN_DEFAULT = {
  quienes_somos: '/presupuestos/quienes-somos.jpg',
  beneficios: '/presupuestos/beneficios.jpg',
} as const;

// Texto por defecto de "Quiénes somos" (HTML · párrafos).
const QUIENES_SOMOS_HTML =
  '<p>Gestión Global es el ecosistema digital que acompaña a los administradores de consorcios en todo lo que necesitan para trabajar tranquilos y crecer. Combinamos la experiencia de un equipo especializado en propiedad horizontal con una plataforma propia, pensada para resolver de punta a punta trámites, matrículas, capacitaciones y la administración del día a día.</p>' +
  '<p>Somos socios de tu gestión: ponemos tecnología, respaldo jurídico y atención personalizada al servicio de tu matrícula y de cada consorcio que administrás. Menos vueltas, más resultados.</p>';

// Texto por defecto de "Beneficios" (HTML · viñetas).
const BENEFICIOS_HTML =
  '<ul>' +
  '<li>Todo en un solo lugar: trámites, matrículas, DDJJ, capacitaciones y administración, integrados y ordenados.</li>' +
  '<li>Atención personalizada: un equipo que conoce tu caso y te acompaña en cada paso, no un formulario anónimo.</li>' +
  '<li>Respaldo jurídico especializado en propiedad horizontal, con respuestas documentadas y aplicables a tu caso.</li>' +
  '<li>Campus virtual propio, con cursos oficiales certificados para vos y tu equipo.</li>' +
  '<li>Portal online para tus propietarios: comunicaciones, reportes y rendiciones claras, siempre a mano.</li>' +
  '<li>Alertas y seguimiento para no pasarte ninguna fecha ni vencimiento.</li>' +
  '<li>Tecnología que te ahorra tiempo: menos planillas sueltas, más gestión profesional.</li>' +
  '</ul>';

/** Longitud máxima editable por sección (texto plano · mantiene 1 página). */
export const SECCION_MAXLEN = 1600;

/** Crea una copia fresca de las secciones por defecto. */
export function crearSeccionesDefault(): SeccionesCompletas {
  return {
    quienes_somos: {
      visible: true,
      posicion: 'inicio',
      titulo: 'Quiénes somos',
      texto: QUIENES_SOMOS_HTML,
      imagen: IMAGEN_DEFAULT.quienes_somos,
    },
    beneficios: {
      visible: true,
      posicion: 'final',
      titulo: 'Beneficios de la plataforma',
      texto: BENEFICIOS_HTML,
      imagen: IMAGEN_DEFAULT.beneficios,
    },
    // Sección libre: apagada por defecto; el gerente la prende y la completa.
    libre: {
      visible: false,
      posicion: 'final',
      titulo: '',
      texto: '',
      imagen: null,
    },
  };
}

/** Visibilidad por defecto de los campos de condiciones (todo visible). */
export function crearVisibilidadDefault(): PresupuestoVisibilidad {
  return { mensaje: true, validez: true, forma_pago: true, notas: true };
}

/** Normaliza la visibilidad del snapshot (default true si falta). */
export function normalizarVisibilidad(
  v: Partial<PresupuestoVisibilidad> | undefined | null,
): PresupuestoVisibilidad {
  const d = crearVisibilidadDefault();
  return {
    mensaje: typeof v?.mensaje === 'boolean' ? v.mensaje : d.mensaje,
    validez: typeof v?.validez === 'boolean' ? v.validez : d.validez,
    forma_pago: typeof v?.forma_pago === 'boolean' ? v.forma_pago : d.forma_pago,
    notas: typeof v?.notas === 'boolean' ? v.notas : d.notas,
  };
}

function mergeSeccion(
  base: PresupuestoSeccion,
  over: Partial<PresupuestoSeccion> | undefined,
): PresupuestoSeccion {
  return {
    visible: typeof over?.visible === 'boolean' ? over.visible : base.visible,
    posicion: over?.posicion === 'final' || over?.posicion === 'inicio' ? over.posicion : base.posicion,
    titulo: typeof over?.titulo === 'string' ? over.titulo : base.titulo,
    // Migra texto plano viejo → HTML; HTML nuevo pasa intacto.
    texto: typeof over?.texto === 'string' ? plainToSectionHtml(over.texto) : base.texto,
    imagen: over?.imagen === undefined ? base.imagen : over.imagen,
  };
}

/**
 * Normaliza unas secciones que vienen del snapshot (posible undefined / parcial
 * en presupuestos viejos) a una estructura completa de 3 secciones, sin perder
 * lo que ya haya.
 */
export function normalizarSecciones(
  s: Partial<PresupuestoSecciones> | undefined | null,
): SeccionesCompletas {
  const def = crearSeccionesDefault();
  return {
    quienes_somos: mergeSeccion(def.quienes_somos, s?.quienes_somos),
    beneficios: mergeSeccion(def.beneficios, s?.beneficios),
    libre: mergeSeccion(def.libre, s?.libre),
  };
}
