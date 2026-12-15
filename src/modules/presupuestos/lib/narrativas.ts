// narrativas · defaults institucionales de las secciones de presentación del
// Presupuesto (DGG-282 · item 5). "Quiénes somos" + "Beneficios de la
// plataforma" se pre-cargan como PROTOTIPO editable: el wizard los copia al
// snapshot, el usuario los edita por presupuesto y el snapshot los congela.
//
// Fuente única del texto por defecto. Cada presupuesto guarda su propia copia
// (editable + posición + ojito), así cambiar este archivo NO altera un
// presupuesto ya emitido. Voseo rioplatense, coherente con el seed de narrativa
// por servicio (mig 0785).

import type {
  PresupuestoSeccion,
  PresupuestoSecciones,
} from '@/services/api/presupuestos';

// Texto por defecto de "Quiénes somos" (párrafos separados por línea en blanco).
const QUIENES_SOMOS_TEXTO = `Gestión Global es el ecosistema digital que acompaña a los administradores de consorcios en todo lo que necesitan para trabajar tranquilos y crecer. Combinamos la experiencia de un equipo especializado en propiedad horizontal con una plataforma propia, pensada para resolver de punta a punta trámites, matrículas, capacitaciones y la administración del día a día.

Somos socios de tu gestión: ponemos tecnología, respaldo jurídico y atención personalizada al servicio de tu matrícula y de cada consorcio que administrás. Menos vueltas, más resultados.`;

// Texto por defecto de "Beneficios" (líneas con "- " se renderizan como bullets).
const BENEFICIOS_TEXTO = `- Todo en un solo lugar: trámites, matrículas, DDJJ, capacitaciones y administración, integrados y ordenados.
- Atención personalizada: un equipo que conoce tu caso y te acompaña en cada paso, no un formulario anónimo.
- Respaldo jurídico especializado en propiedad horizontal, con respuestas documentadas y aplicables a tu caso.
- Campus virtual propio, con cursos oficiales certificados para vos y tu equipo.
- Portal online para tus propietarios: comunicaciones, reportes y rendiciones claras, siempre a mano.
- Alertas y seguimiento para no pasarte ninguna fecha ni vencimiento.
- Tecnología que te ahorra tiempo: menos planillas sueltas, más gestión profesional.`;

/** Longitud máxima editable por sección (mantiene cada una dentro de 1 página). */
export const SECCION_MAXLEN = 1600;

/** Crea una copia fresca de las secciones por defecto (QS al inicio, Beneficios al final). */
export function crearSeccionesDefault(): PresupuestoSecciones {
  return {
    quienes_somos: {
      visible: true,
      posicion: 'inicio',
      titulo: 'Quiénes somos',
      texto: QUIENES_SOMOS_TEXTO,
    },
    beneficios: {
      visible: true,
      posicion: 'final',
      titulo: 'Beneficios de la plataforma',
      texto: BENEFICIOS_TEXTO,
    },
  };
}

/**
 * Normaliza unas secciones que vienen del snapshot (posible undefined / parcial
 * en presupuestos viejos) a una estructura completa, sin perder lo que ya haya.
 */
export function normalizarSecciones(
  s: Partial<PresupuestoSecciones> | undefined | null,
): PresupuestoSecciones {
  const def = crearSeccionesDefault();
  const merge = (
    base: PresupuestoSeccion,
    over: Partial<PresupuestoSeccion> | undefined,
  ): PresupuestoSeccion => ({
    visible: typeof over?.visible === 'boolean' ? over.visible : base.visible,
    posicion: over?.posicion === 'final' || over?.posicion === 'inicio' ? over.posicion : base.posicion,
    titulo: typeof over?.titulo === 'string' ? over.titulo : base.titulo,
    texto: typeof over?.texto === 'string' ? over.texto : base.texto,
  });
  return {
    quienes_somos: merge(def.quienes_somos, s?.quienes_somos),
    beneficios: merge(def.beneficios, s?.beneficios),
  };
}
