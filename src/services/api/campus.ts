// Subsistema 7 (Documento Maestro): Campus virtual.
// API service · patrón ApiResponse<T> (regla 4, P-API-01). Toda mutación pasa
// por acá; los componentes nunca tocan supabase directo.

import { supabase } from '@/lib/supabase';
import { ok, fail, extractEdgeFnError, type ApiResponse } from '@/lib/errors';
import { foldText } from '@/lib/searchText';
import type { Database, Json } from '@/types/database';

// ============================================================================
// Tipos generados
// ============================================================================
export type CursoRow = Database['public']['Tables']['cursos']['Row'];
export type CursoInsert = Database['public']['Tables']['cursos']['Insert'];
export type CursoUpdate = Database['public']['Tables']['cursos']['Update'];

export type CursoModuloRow = Database['public']['Tables']['curso_modulos']['Row'];
export type CursoClaseRow = Database['public']['Tables']['curso_clases']['Row'];
export type CursoBibliografiaRow =
  Database['public']['Tables']['curso_bibliografia']['Row'];
export type CursoModuloMaterialRow =
  Database['public']['Tables']['curso_modulo_material']['Row'];
export type CursoExamenRow = Database['public']['Tables']['curso_examenes']['Row'];
export type CursoPreguntaRow = Database['public']['Tables']['curso_preguntas']['Row'];
export type CursoOpcionRow = Database['public']['Tables']['curso_opciones']['Row'];
export type CursoExamenSeccionRow =
  Database['public']['Tables']['curso_examen_secciones']['Row'];
export type CursoMatriculaRow =
  Database['public']['Tables']['curso_matriculas']['Row'];
export type CursoProgresoRow =
  Database['public']['Tables']['curso_progreso']['Row'];
export type ExamenIntentoRow =
  Database['public']['Tables']['examen_intentos']['Row'];

// Fase 1 (DGG-10): condiciones del certificado, checklist por matrícula,
// encuentros sincrónicos y asistencia.
export type CursoCondicionConfigRow =
  Database['public']['Tables']['curso_condiciones_config']['Row'];
export type MatriculaCondicionRow =
  Database['public']['Tables']['matricula_condiciones']['Row'];
export type EncuentroSesionCompartidaRow =
  Database['public']['Tables']['encuentro_sesiones_compartidas']['Row'];

export type CursoEncuentroRow =
  Database['public']['Tables']['curso_encuentros']['Row'] & {
    /** F11/DGG-79: true si el encuentro participa de una sesión compartida entre
     *  cursos. Cuando lo es, los campos de sala/fecha/estado/grabación vienen
     *  coalescidos desde la sesión (verdad única) → la UI de display/unirse no
     *  cambia. La asistencia y la condición siguen siendo por curso. */
    compartido?: boolean;
    /** F11: la sesión compartida embebida (gerencia: edición de fuente única). */
    sesion?: EncuentroSesionCompartidaRow | null;
  };
export type CursoEncuentroAsistenciaRow =
  Database['public']['Tables']['curso_encuentro_asistencias']['Row'];

export const CONDICION_TIPOS = [
  'examen',
  'asistencia',
  'encuesta',
  'pago',
  'otra',
] as const;
export type CondicionTipo = (typeof CONDICION_TIPOS)[number];

export const CONDICION_TIPO_LABEL: Record<CondicionTipo, string> = {
  examen: 'Aprobar el examen',
  asistencia: 'Asistencia a encuentros',
  encuesta: 'Completar la encuesta de satisfacción',
  pago: 'Pago del curso',
  otra: 'Otra condición',
};

// examen y encuesta son automáticas (se acreditan server-side: examen al aprobar,
// encuesta al responder). El resto las tilda gerencia/instructor manualmente.
export const CONDICION_AUTOMATICA: Record<CondicionTipo, boolean> = {
  examen: true,
  asistencia: false,
  encuesta: true,
  pago: false,
  otra: false,
};

export const MODALIDADES = ['asincronica', 'sincronica', 'mixta'] as const;
export type Modalidad = (typeof MODALIDADES)[number];

export const MODALIDAD_LABEL: Record<Modalidad, string> = {
  asincronica: 'Asincrónica',
  sincronica: 'Sincrónica',
  mixta: 'Mixta',
};

export const CLASE_TIPOS = [
  'asincronica_video',
  'sincronica_zoom',
  'lectura_pdf',
  'examen',
] as const;
export type ClaseTipo = (typeof CLASE_TIPOS)[number];

export const CLASE_TIPO_LABEL: Record<ClaseTipo, string> = {
  asincronica_video: 'Video asincrónico',
  sincronica_zoom: 'Encuentro sincrónico',
  lectura_pdf: 'Lectura / PDF',
  examen: 'Examen',
};

export const MATRICULA_ESTADOS = [
  'activa',
  'completada',
  'vencida',
  'anulada',
] as const;
export type MatriculaEstado = (typeof MATRICULA_ESTADOS)[number];

// DGG-142 (Pablo, 2026-08-21): renombrado SEMÁNTICO sólo de etiquetas — los
// valores internos ('completada'/'vencida') NO cambian (viven en gates RLS,
// cron y triggers; renombrarlos sería riesgo sin beneficio visible).
//   interno 'completada' (terminó, corre la ventana de repaso) → "Plazo de gracia"
//   interno 'vencida'    (la ventana expiró; ciclo cumplido)   → "Completada"
export const MATRICULA_ESTADO_LABEL: Record<MatriculaEstado, string> = {
  activa: 'Activa',
  completada: 'Plazo de gracia',
  vencida: 'Completada',
  anulada: 'Anulada',
};

export const MATRICULA_ESTADO_BADGE: Record<MatriculaEstado, string> = {
  activa: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  completada: 'bg-brand-cyan/10 text-brand-cyan border-brand-cyan/20',
  vencida: 'bg-teal-50 text-teal-700 border-teal-200',
  anulada: 'bg-red-50 text-red-700 border-red-200',
};

export const PREGUNTA_TIPOS = [
  'multiple_choice',
  'verdadero_falso',
  'texto_corto',
] as const;
export type PreguntaTipo = (typeof PREGUNTA_TIPOS)[number];

export const PREGUNTA_TIPO_LABEL: Record<PreguntaTipo, string> = {
  multiple_choice: 'Multiple choice',
  verdadero_falso: 'Verdadero / Falso',
  texto_corto: 'Respuesta corta',
};

// ============================================================================
// Curso · listado + detalle
// ============================================================================
export interface ListCursosParams {
  search?: string;
  modalidad?: Modalidad | 'todos';
  soloActivos?: boolean;
}

export interface CursoListItem extends CursoRow {
  matriculados_activos: number;
}

export async function listCursos(
  params: ListCursosParams = {},
): Promise<ApiResponse<CursoListItem[]>> {
  let q = supabase
    .from('cursos')
    .select(`*, curso_matriculas(id, estado)`)
    .order('created_at', { ascending: false });

  if (params.soloActivos !== false) {
    // DGG-116 (§6): OJO — `activo=true` (check "Visible") no distingue un curso
    // Publicado de uno ya Finalizado (despublicar_at pasado sigue con activo=
    // true). Hoy TODOS los callers pasan soloActivos=false y filtran por estado
    // en memoria (cursoFinalizado / estadoPublicacion). Si consumís este
    // default, filtrá vos también — o mejor, imitá a los callers existentes.
    q = q.eq('activo', true);
  }
  if (params.modalidad && params.modalidad !== 'todos') {
    q = q.eq('modalidad', params.modalidad);
  }
  if (params.search && params.search.trim().length > 0) {
    const s = params.search.trim();
    q = q.or(`titulo.ilike.%${s}%,slug.ilike.%${s}%,categoria.ilike.%${s}%`);
  }
  const { data, error } = await q;
  if (error) return fail('CURSOS_LIST', error.message, error);

  type RawRow = CursoRow & {
    curso_matriculas: Array<{ id: string; estado: MatriculaEstado }>;
  };
  const rows = (data as unknown as RawRow[] | null ?? []).map((r) => ({
    ...(r as CursoRow),
    matriculados_activos: (r.curso_matriculas ?? []).filter(
      (m) => m.estado === 'activa',
    ).length,
  }));
  return ok(rows);
}

export interface CursoDetalle {
  curso: CursoRow;
  modulos: Array<
    CursoModuloRow & {
      clases: CursoClaseRow[];
      material: CursoModuloMaterialRow[];
    }
  >;
  bibliografia: CursoBibliografiaRow[];
  examenes: Array<
    CursoExamenRow & {
      secciones: CursoExamenSeccionRow[];
      preguntas: Array<CursoPreguntaRow & { opciones: CursoOpcionRow[] }>;
    }
  >;
}

export async function getCurso(
  slugOrId: string,
): Promise<ApiResponse<CursoDetalle>> {
  // 1. Curso (por id o slug). Permite SELECT público de activos.
  const byUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      slugOrId,
    );
  const { data: curso, error: e1 } = await supabase
    .from('cursos')
    .select('*')
    .eq(byUuid ? 'id' : 'slug', slugOrId)
    .single();
  if (e1) return fail('CURSO_GET', e1.message, e1);

  // 2. Módulos + clases. RLS filtra para no-matriculados (devolverá vacío).
  const { data: modulos, error: e2 } = await supabase
    .from('curso_modulos')
    .select('*, curso_clases(*), curso_modulo_material(*)')
    .eq('curso_id', curso.id)
    .order('orden', { ascending: true });
  if (e2) return fail('CURSO_MODULOS', e2.message, e2);

  // 3. Bibliografía.
  const { data: biblio, error: e3 } = await supabase
    .from('curso_bibliografia')
    .select('*')
    .eq('curso_id', curso.id)
    .order('created_at', { ascending: true });
  if (e3) return fail('CURSO_BIBLIO', e3.message, e3);

  // 4. Exámenes con preguntas y opciones.
  const { data: examenes, error: e4 } = await supabase
    .from('curso_examenes')
    .select('*, curso_examen_secciones(*), curso_preguntas(*, curso_opciones(*))')
    .eq('curso_id', curso.id)
    .order('created_at', { ascending: true });
  if (e4) return fail('CURSO_EXAMENES', e4.message, e4);

  type ModRaw = CursoModuloRow & {
    curso_clases: CursoClaseRow[];
    curso_modulo_material: CursoModuloMaterialRow[];
  };
  type ExRaw = CursoExamenRow & {
    curso_examen_secciones: CursoExamenSeccionRow[];
    curso_preguntas: Array<CursoPreguntaRow & { curso_opciones: CursoOpcionRow[] }>;
  };

  const modulosOrdenados = (modulos as unknown as ModRaw[] | null ?? []).map(
    (m) => ({
      ...(m as CursoModuloRow),
      clases: [...(m.curso_clases ?? [])].sort((a, b) => a.orden - b.orden),
      material: [...(m.curso_modulo_material ?? [])].sort((a, b) =>
        (a.created_at ?? '').localeCompare(b.created_at ?? ''),
      ),
    }),
  );

  const examenesOrdenados = (examenes as unknown as ExRaw[] | null ?? []).map(
    (e) => ({
      ...(e as CursoExamenRow),
      secciones: [...(e.curso_examen_secciones ?? [])].sort(
        (a, b) => a.orden - b.orden,
      ),
      preguntas: [...(e.curso_preguntas ?? [])]
        .sort((a, b) => a.orden - b.orden)
        .map((p) => ({
          ...(p as CursoPreguntaRow),
          opciones: [...(p.curso_opciones ?? [])].sort(
            (a, b) => a.orden - b.orden,
          ),
        })),
    }),
  );

  return ok({
    curso,
    modulos: modulosOrdenados,
    bibliografia: biblio ?? [],
    examenes: examenesOrdenados,
  });
}

// ============================================================================
// Matrículas
// ============================================================================
export interface MatricularInput {
  cursoId: string;
  profileId: string;
  administracionId?: string | null;
}

// DGG-10: el autoservicio se cerró. La inscripción del alumno la crea staff
// vía `asignarAlumno` (RPC curso_asignar_alumno). `matricularUsuario` queda
// como utilitario de compat para staff (la RPC valida is_staff server-side).
/** @deprecated §6 DGG-142 · 0 callers. La RPC `curso_matricular` no conoce
 *  `tramite_id` ni `fuente` → todo alta staff debe usar `asignarAlumno`
 *  (`curso_asignar_alumno`). Candidata a DROP en la Etapa 2. */
export async function matricularUsuario(
  input: MatricularInput,
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.rpc('curso_matricular', {
    p_curso_id: input.cursoId,
    p_profile_id: input.profileId,
    // RPC SD acepta null para administracion_id; lo casteamos para el cliente
    // generado, que tipa el param como string.
    p_administracion_id: (input.administracionId ?? null) as unknown as string,
  });
  if (error) return fail('MATRICULAR', error.message, error);
  return ok(data as string);
}

export interface ListMatriculasParams {
  cursoId?: string;
  profileId?: string;
  estado?: MatriculaEstado | 'todos';
  search?: string;
  /** DGG-124 · tope de filas (evita bajar todo el histórico con 3 joins). */
  limit?: number;
}

/**
 * DGG-124 · KPIs de matrículas por counts head-only (universo completo sin
 * traer filas — antes CampusListPage bajaba TODAS las matrículas con 3 joins
 * solo para dos contadores).
 */
export async function contarMatriculasKpis(): Promise<
  ApiResponse<{ activas: number; completadas: number }>
> {
  const base = () =>
    supabase.from('curso_matriculas').select('id', { count: 'exact', head: true });
  const [act, comp] = await Promise.all([
    base().eq('estado', 'activa'),
    // DGG-142 (§6): "Cursadas completadas" = todas las que TERMINARON el curso
    // (interno 'completada' = plazo de gracia + 'vencida' = ciclo cumplido).
    // Antes contaba sólo 'completada', que tras el rename de labels habría
    // contradicho al badge "Completada" (interno 'vencida').
    base().in('estado', ['completada', 'vencida']),
  ]);
  const err = act.error ?? comp.error;
  if (err) return fail('MATRICULAS_KPIS', err.message, err);
  return ok({ activas: act.count ?? 0, completadas: comp.count ?? 0 });
}

export interface MatriculaListItem extends CursoMatriculaRow {
  // DGG-115: activo/publicar_at/despublicar_at viajan para computar la card
  // de expectativa (curso aún no publicado) en memoria (R19-friendly).
  curso: Pick<
    CursoRow,
    'id' | 'slug' | 'titulo' | 'modalidad' | 'banner_url' | 'activo' | 'publicar_at' | 'despublicar_at'
  > | null;
  alumno_nombre: string | null;
  administracion_nombre: string | null;
  // DGG-151 · datos de la ficha del cliente para el export (NO para la grilla).
  administracion_telefono: string | null;
  administracion_matricula_rpac: string | null;
  administracion_legajo_rpac: string | null;
}

export async function listMatriculas(
  params: ListMatriculasParams = {},
): Promise<ApiResponse<MatriculaListItem[]>> {
  let q = supabase
    .from('curso_matriculas')
    .select(
      `*,
       cursos:curso_id(id, slug, titulo, modalidad, banner_url, activo, publicar_at, despublicar_at),
       profiles!curso_matriculas_profile_id_fkey(id, full_name),
       administraciones(id, nombre, telefono, whatsapp, matricula_rpac, legajo_rpac)`,
    )
    .order('inscripto_at', { ascending: false });
  if (params.cursoId) q = q.eq('curso_id', params.cursoId);
  if (params.profileId) q = q.eq('profile_id', params.profileId);
  if (params.estado && params.estado !== 'todos') q = q.eq('estado', params.estado);
  if (params.limit) q = q.limit(params.limit);

  const { data, error } = await q;
  if (error) return fail('MATRICULAS_LIST', error.message, error);

  type RawRow = CursoMatriculaRow & {
    cursos: Pick<
      CursoRow,
      'id' | 'slug' | 'titulo' | 'modalidad' | 'banner_url' | 'activo' | 'publicar_at' | 'despublicar_at'
    > | null;
    profiles: { id: string; full_name: string | null } | null;
    administraciones: {
      id: string;
      nombre: string;
      telefono: string | null;
      whatsapp: string | null;
      matricula_rpac: string | null;
      legajo_rpac: string | null;
    } | null;
  };
  let rows: MatriculaListItem[] = (data as unknown as RawRow[] | null ?? []).map(
    (r) => ({
      ...(r as CursoMatriculaRow),
      curso: r.cursos,
      alumno_nombre: r.profiles?.full_name ?? null,
      administracion_nombre: r.administraciones?.nombre ?? null,
      administracion_telefono:
        r.administraciones?.telefono ?? r.administraciones?.whatsapp ?? null,
      administracion_matricula_rpac: r.administraciones?.matricula_rpac ?? null,
      administracion_legajo_rpac: r.administraciones?.legajo_rpac ?? null,
    }),
  );
  if (params.search && params.search.trim().length > 0) {
    const s = foldText(params.search); // insensible a mayúsculas y acentos
    rows = rows.filter((r) =>
      [r.alumno_nombre, r.curso?.titulo, r.administracion_nombre]
        .filter(Boolean)
        .some((x) => foldText(x).includes(s)),
    );
  }
  return ok(rows);
}

// DGG-82: ventana de acceso post-finalización. Espejo en memoria del gate
// `private.curso_matriculado` (mig 0245) para que la UI muestre lo mismo que
// el backend autoriza, sin un round-trip extra.
type MatriculaAccesoFields = Pick<CursoMatriculaRow, 'estado' | 'vigencia_hasta'>;

/** Hoy en fecha local Argentina ('YYYY-MM-DD'), independiente de la zona del
 * visor. Espeja `(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date`
 * del backend (mig 0245), para que el conteo de días coincida con el gate. */
function hoyArgentinaISO(): string {
  // 'en-CA' formatea como 'YYYY-MM-DD'.
  return new Date().toLocaleDateString('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
  });
}

/** Días de acceso restantes de una matrícula completada (vigencia − hoy AR).
 * `null` si no aplica (no completada, o sin vigencia = grandfather pre-feature).
 * Puede ser negativo si venció y el cron diario aún no la pasó a 'vencida'. */
export function diasAccesoRestantes(m: MatriculaAccesoFields): number | null {
  if (m.estado !== 'completada' || !m.vigencia_hasta) return null;
  const hoy = new Date(`${hoyArgentinaISO()}T00:00:00`);
  const vig = new Date(`${m.vigencia_hasta}T00:00:00`);
  return Math.round((vig.getTime() - hoy.getTime()) / 86_400_000);
}

/** ¿La matrícula habilita el campus AHORA? Espejo de `private.curso_matriculado`:
 * activa siempre; completada dentro de la ventana (o grandfather sin vigencia);
 * vencida/anulada nunca. */
export function matriculaTieneAcceso(m: MatriculaAccesoFields): boolean {
  if (m.estado === 'activa') return true;
  if (m.estado === 'completada') {
    const d = diasAccesoRestantes(m);
    return d === null || d >= 0;
  }
  return false;
}

export async function setMatriculaEstado(
  matriculaId: string,
  estado: MatriculaEstado,
): Promise<ApiResponse<true>> {
  const { error } = await supabase
    .from('curso_matriculas')
    .update({ estado })
    .eq('id', matriculaId);
  if (error) return fail('MATRICULA_ESTADO', error.message, error);
  return ok(true);
}

// ============================================================================
// Progreso
// ============================================================================
export async function marcarCompletada(
  matriculaId: string,
  claseId: string,
): Promise<ApiResponse<true>> {
  const { error } = await supabase.rpc('curso_marcar_clase_completada', {
    p_matricula_id: matriculaId,
    p_clase_id: claseId,
  });
  if (error) return fail('PROGRESO_MARK', error.message, error);
  return ok(true);
}

// E-GG-196: el click del alumno logueado en el acceso a la clase en vivo marca
// su asistencia con su MATRÍCULA (identidad dura, tiempo real, sin depender de
// Zoom). Fire-and-forget desde el front: si falla (fuera de ventana, sin
// matrícula) no bloquea que abra Zoom — la red secundaria (reconciliación por
// nombre al cierre) sigue existiendo. Devuelve cuántas asistencias marcó (1, o
// 2 si el encuentro es una sesión compartida entre 2 cursos del alumno).
export async function registrarAccesoEncuentro(
  encuentroId: string,
): Promise<ApiResponse<{ marcadas: number }>> {
  const { data, error } = await supabase.rpc('curso_encuentro_registrar_acceso', {
    p_encuentro_id: encuentroId,
  });
  if (error) return fail('ENCUENTRO_ACCESO', error.message, error);
  const marcadas = (data as { marcadas?: number } | null)?.marcadas ?? 0;
  return ok({ marcadas });
}

// DGG-157 · reorden ATÓMICO: swapea el `orden` de dos filas vecinas en UNA
// transacción (mig 0463). Reemplaza los 2 UPDATE sueltos del front, que ante
// fallo parcial dejaban dos filas con el mismo `orden`.
export async function swapOrdenModulo(a: string, b: string): Promise<ApiResponse<null>> {
  const { error } = await supabase.rpc('curso_modulos_swap_orden', { p_a: a, p_b: b });
  if (error) return fail('MODULO_SWAP', error.message, error);
  return ok(null);
}

export async function swapOrdenClase(a: string, b: string): Promise<ApiResponse<null>> {
  const { error } = await supabase.rpc('curso_clases_swap_orden', { p_a: a, p_b: b });
  if (error) return fail('CLASE_SWAP', error.message, error);
  return ok(null);
}

export interface ProgresoResumen {
  total_clases: number;
  completadas: number;
  porcentaje: number;
  examenes_aprobados: number;
}

export async function getProgresoResumen(
  matriculaId: string,
): Promise<ApiResponse<ProgresoResumen>> {
  const { data, error } = await supabase.rpc('curso_progreso_resumen', {
    p_matricula_id: matriculaId,
  });
  if (error) return fail('PROGRESO_SUM', error.message, error);
  return ok(data as unknown as ProgresoResumen);
}

export async function listProgreso(
  matriculaId: string,
): Promise<ApiResponse<CursoProgresoRow[]>> {
  const { data, error } = await supabase
    .from('curso_progreso')
    .select('*')
    .eq('matricula_id', matriculaId);
  if (error) return fail('PROGRESO_LIST', error.message, error);
  return ok(data ?? []);
}

// ============================================================================
// Exámenes
// ============================================================================
export interface RespuestaPregunta {
  pregunta_id: string;
  opcion_ids?: string[];
  texto?: string;
}

export async function iniciarIntento(
  examenId: string,
  matriculaId: string,
): Promise<ApiResponse<ExamenIntentoRow>> {
  // RPC atómica (regla 4): valida ventana + tope de intentos server-side y
  // serializa arranques concurrentes. Reemplaza el read-then-insert del front.
  const { data, error } = await supabase.rpc('curso_iniciar_intento', {
    p_examen_id: examenId,
    p_matricula_id: matriculaId,
  });
  if (error) return fail('INTENTO_INIT', error.message, error);
  return ok(data as unknown as ExamenIntentoRow);
}

export interface ResultadoExamen {
  nota: number;
  aprobado: boolean;
  pendientes_revision: number;
  detalle: Array<{
    pregunta_id: string;
    correcta: boolean | null;
    puntaje: number;
    pendiente_revision: boolean;
    explicacion: string | null;
  }>;
}

export async function responderExamen(
  intentoId: string,
  respuestas: RespuestaPregunta[],
): Promise<ApiResponse<ResultadoExamen>> {
  const { data, error } = await supabase.rpc('curso_responder_examen', {
    p_intento_id: intentoId,
    p_respuestas: respuestas as unknown as Json,
  });
  if (error) return fail('EXAMEN_RESPONDER', error.message, error);
  return ok(data as unknown as ResultadoExamen);
}

export async function listIntentos(
  matriculaId: string,
  examenId?: string,
): Promise<ApiResponse<ExamenIntentoRow[]>> {
  let q = supabase
    .from('examen_intentos')
    .select('*')
    .eq('matricula_id', matriculaId)
    .order('intento', { ascending: false });
  if (examenId) q = q.eq('examen_id', examenId);
  const { data, error } = await q;
  if (error) return fail('INTENTOS_LIST', error.message, error);
  return ok(data ?? []);
}

// Contenido del examen SANITIZADO para que lo rinda el alumno: SIN `correcta`,
// sin retroalimentación y sin explicación (viajan sólo al corregir, vía
// curso_responder_examen). Regla 3 / E-GG-52. Lo provee la RPC SECURITY DEFINER
// curso_examen_rendir; el SELECT directo de preguntas/opciones es staff-only.
export interface ExamenRendirPregunta {
  id: string;
  seccion_id: string | null;
  orden: number;
  tipo: PreguntaTipo;
  enunciado: string;
  puntaje: number;
  opciones: Array<{ id: string; orden: number; texto: string }>;
}
export interface ExamenRendir {
  examen: Pick<
    CursoExamenRow,
    | 'id' | 'curso_id' | 'titulo' | 'descripcion' | 'nota_aprobacion'
    | 'intentos_max' | 'mostrar_resultados' | 'mezclar_preguntas'
    | 'fecha_habilitacion' | 'fecha_cierre'
  >;
  secciones: Array<Pick<CursoExamenSeccionRow, 'id' | 'titulo' | 'descripcion' | 'orden'>>;
  preguntas: ExamenRendirPregunta[];
}

export async function getExamenParaRendir(
  examenId: string,
): Promise<ApiResponse<ExamenRendir>> {
  const { data, error } = await supabase.rpc('curso_examen_rendir', {
    p_examen_id: examenId,
  });
  if (error) return fail('EXAMEN_RENDIR', error.message, error);
  return ok(data as unknown as ExamenRendir);
}

// ============================================================================
// CRUDs staff · cursos, módulos, clases, exámenes
// ============================================================================
export interface CrearCursoInput {
  slug: string;
  titulo: string;
  descripcion?: string | null;
  descripcion_html?: string | null;
  categoria?: string | null;
  modalidad?: Modalidad;
  duracion_horas?: number | null;
  precio_lista?: number | null;
  cupo_max?: number | null;
  vigencia_meses?: number;
  instructor_nombre?: string | null;
  instructor_bio?: string | null;
  fecha_inicio?: string | null;
  fecha_fin?: string | null;
  banner_url?: string | null;
}

export async function crearCurso(
  input: CrearCursoInput,
): Promise<ApiResponse<CursoRow>> {
  const { data, error } = await supabase
    .from('cursos')
    .insert({
      slug: input.slug,
      titulo: input.titulo,
      descripcion: input.descripcion ?? null,
      descripcion_html: input.descripcion_html ?? null,
      categoria: input.categoria ?? null,
      modalidad: input.modalidad ?? 'asincronica',
      duracion_horas: input.duracion_horas ?? null,
      precio_lista: input.precio_lista ?? null,
      cupo_max: input.cupo_max ?? null,
      vigencia_meses: input.vigencia_meses ?? 12,
      instructor_nombre: input.instructor_nombre ?? null,
      instructor_bio: input.instructor_bio ?? null,
      fecha_inicio: input.fecha_inicio ?? null,
      fecha_fin: input.fecha_fin ?? null,
      banner_url: input.banner_url ?? null,
      // DGG-115b (E-GG-149 #3): los cursos nacen en BORRADOR. Antes nacían
      // activo=true ('publicado' vacío) y el cron de aviso les quemaba la
      // marca con 0 matriculados — la pre-venta posterior quedaba sin aviso.
      // La gerencia publica explícitamente desde el editor cuando está listo.
      activo: false,
    })
    .select()
    .single();
  if (error) return fail('CURSO_CREATE', error.message, error);
  return ok(data);
}

export async function actualizarCurso(
  id: string,
  patch: CursoUpdate,
): Promise<ApiResponse<CursoRow>> {
  const { data, error } = await supabase
    .from('cursos')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('CURSO_UPDATE', error.message, error);
  return ok(data);
}

export async function setCursoActivo(
  id: string,
  activo: boolean,
): Promise<ApiResponse<true>> {
  const { error } = await supabase.from('cursos').update({ activo }).eq('id', id);
  if (error) return fail('CURSO_ACTIVO', error.message, error);
  return ok(true);
}

// Clona un curso completo (todo el material: módulos+clases, examen+secciones+
// preguntas+opciones, condiciones, encuentros [sin sala Zoom], bibliografía,
// encuestas) remapeando los FK. NO clona alumnos matriculados ni datos por-alumno.
// El clon nace BORRADOR (activo=false) con slug único y título "… (copia)".
// Backend: RPC curso_duplicar (mig 0222/0223, SECURITY DEFINER + is_staff). Devuelve
// el id del clon. `as any`: la RPC es nueva y aún no está en los types generados.
export async function duplicarCurso(cursoId: string): Promise<ApiResponse<string>> {
  const { data, error } = await (supabase.rpc as any)('curso_duplicar', {
    p_curso_id: cursoId,
  });
  if (error) return fail('CURSO_DUPLICAR', error.message, error);
  return ok(data as string);
}

// DGG-283 · "Duplicar para preventa": clona un curso para abrir la preventa del
// año siguiente. Reusa el clon profundo de `curso_duplicar` y le aplica los
// ajustes de preventa en la RPC `curso_duplicar_preventa` (backend 0788):
//   · SIN videos (youtube_url vaciado — las clases se graban nuevas)
//   · sin banner, sin programa, sin sala de clases (se cargan nuevos)
//   · título/slug/fechas del año nuevo + jurisdicción preservada
//   · examen "candado" (habilitación futura → no se abre al publicarse)
//   · nace activo=false (No visible = matriculable, sin acceso) y auto-publica
//     en `publicar_at` vía el cron gg_cursos_visibilizar_por_fecha.
// Programa/banner son opcionales: se suben DESPUÉS del clon (ya con el id nuevo).
export interface DuplicarPreventaInput {
  cursoId: string;
  titulo: string;
  /** ISO timestamptz — fecha de inicio/publicación (auto-visibiliza ese día). */
  publicarAt: string;
  /** ISO timestamptz — habilitación del examen (candado; se ajusta después). */
  fechaExamen: string;
  /** ISO timestamptz — fecha de fin (finaliza el curso). */
  despublicarAt: string;
  programaFile?: File | null;
  bannerFile?: File | null;
}

export async function duplicarCursoPreventa(
  input: DuplicarPreventaInput,
): Promise<ApiResponse<string>> {
  const { data, error } = await (supabase.rpc as any)('curso_duplicar_preventa', {
    p_curso_id: input.cursoId,
    p_titulo: input.titulo,
    p_publicar_at: input.publicarAt,
    p_fecha_examen: input.fechaExamen,
    p_despublicar_at: input.despublicarAt,
  });
  if (error) return fail('CURSO_DUPLICAR_PREVENTA', error.message, error);
  const newId = data as string;

  // Subidas opcionales (post-clon: ya tenemos el id del curso nuevo). Best-effort:
  // el curso YA existe y es válido sin ellas, así que un fallo de subida no
  // aborta la operación — el usuario puede resubir desde el editor del curso.
  const patch: { programa_url?: string; banner_url?: string } = {};
  if (input.programaFile) {
    const up = await uploadCampusMedia('curso-programa', newId, input.programaFile);
    if (up.ok) patch.programa_url = up.data;
  }
  if (input.bannerFile) {
    const up = await uploadCampusMedia('curso-banner', newId, input.bannerFile);
    if (up.ok) patch.banner_url = up.data;
  }
  if (Object.keys(patch).length > 0) {
    await actualizarCurso(newId, patch);
  }
  return ok(newId);
}

// Módulos
export async function crearModulo(
  cursoId: string,
  titulo: string,
  descripcion?: string | null,
): Promise<ApiResponse<CursoModuloRow>> {
  const { data: orden } = await supabase
    .from('curso_modulos')
    .select('orden')
    .eq('curso_id', cursoId)
    .order('orden', { ascending: false })
    .limit(1);
  const next = ((orden?.[0]?.orden as number | undefined) ?? 0) + 1;
  const { data, error } = await supabase
    .from('curso_modulos')
    .insert({ curso_id: cursoId, orden: next, titulo, descripcion: descripcion ?? null })
    .select()
    .single();
  if (error) return fail('MODULO_CREATE', error.message, error);
  return ok(data);
}

export async function actualizarModulo(
  id: string,
  patch: Partial<
    Pick<
      CursoModuloRow,
      | 'titulo'
      | 'descripcion'
      | 'icono_url'
      | 'docente_nombre'
      | 'docente_foto_url'
      | 'docente_bio'
      | 'docente_cv_url'
      | 'publicado'
      | 'publicar_at'
      | 'despublicar_at'
    >
  >,
): Promise<ApiResponse<CursoModuloRow>> {
  const { data, error } = await supabase
    .from('curso_modulos')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('MODULO_UPDATE', error.message, error);
  return ok(data);
}

export async function borrarModulo(id: string): Promise<ApiResponse<true>> {
  const { error } = await supabase.from('curso_modulos').delete().eq('id', id);
  if (error) return fail('MODULO_DELETE', error.message, error);
  return ok(true);
}

// Clases
export interface ClaseInput {
  modulo_id: string;
  titulo: string;
  tipo: ClaseTipo;
  descripcion?: string | null;
  youtube_url?: string | null;
  zoom_url?: string | null;
  zoom_fecha_hora?: string | null;
  material_url?: string | null;
  duracion_min?: number | null;
  instructor_foto_url?: string | null;
  publicado?: boolean;
  publicar_at?: string | null;
  despublicar_at?: string | null;
}

export async function crearClase(
  input: ClaseInput,
): Promise<ApiResponse<CursoClaseRow>> {
  const { data: orden } = await supabase
    .from('curso_clases')
    .select('orden')
    .eq('modulo_id', input.modulo_id)
    .order('orden', { ascending: false })
    .limit(1);
  const next = ((orden?.[0]?.orden as number | undefined) ?? 0) + 1;
  const { data, error } = await supabase
    .from('curso_clases')
    .insert({
      modulo_id: input.modulo_id,
      titulo: input.titulo,
      tipo: input.tipo,
      orden: next,
      descripcion: input.descripcion ?? null,
      youtube_url: input.youtube_url ?? null,
      zoom_url: input.zoom_url ?? null,
      zoom_fecha_hora: input.zoom_fecha_hora ?? null,
      material_url: input.material_url ?? null,
      duracion_min: input.duracion_min ?? null,
      instructor_foto_url: input.instructor_foto_url ?? null,
      publicado: input.publicado ?? true,
      publicar_at: input.publicar_at ?? null,
      despublicar_at: input.despublicar_at ?? null,
    })
    .select()
    .single();
  if (error) return fail('CLASE_CREATE', error.message, error);
  return ok(data);
}

export async function actualizarClase(
  id: string,
  patch: Partial<ClaseInput>,
): Promise<ApiResponse<CursoClaseRow>> {
  const { data, error } = await supabase
    .from('curso_clases')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('CLASE_UPDATE', error.message, error);
  return ok(data);
}

export async function borrarClase(id: string): Promise<ApiResponse<true>> {
  const { error } = await supabase.from('curso_clases').delete().eq('id', id);
  if (error) return fail('CLASE_DELETE', error.message, error);
  return ok(true);
}

// Bibliografía
// ============================================================================
// Banco de imágenes de docentes (reuso rápido de fotos ya cargadas)
// ============================================================================
export interface DocenteBancoItem {
  nombre: string;
  foto_url: string;
}

// Junta los pares (nombre, foto) de docente ya cargados en CUALQUIER superficie
// del campus que tenga nombre asociado: módulos asincrónicos, condiciones /
// encuentros sincrónicos, instructor del curso, y docentes de webinars (jsonb).
// Permite reutilizar una foto sin volver a subirla. Distinct por
// (nombre.toLowerCase(), foto). R14/E-GG-* : el banco se alimenta de todas las
// fuentes con nombre; `curso_clases` solo guarda foto sin nombre ⇒ no forma un
// item del banco y queda afuera (pero SÍ puede consumir el banco).
export async function listDocentesBanco(): Promise<ApiResponse<DocenteBancoItem[]>> {
  const [m, c, cu, w] = await Promise.all([
    supabase
      .from('curso_modulos')
      .select('docente_nombre, docente_foto_url')
      .not('docente_foto_url', 'is', null)
      .not('docente_nombre', 'is', null),
    supabase
      .from('curso_condiciones_config')
      .select('docente_nombre, docente_foto_url')
      .not('docente_foto_url', 'is', null)
      .not('docente_nombre', 'is', null),
    supabase
      .from('cursos')
      .select('instructor_nombre, instructor_foto_url')
      .not('instructor_foto_url', 'is', null)
      .not('instructor_nombre', 'is', null),
    supabase.from('webinars').select('docentes').not('docentes', 'is', null),
  ]);
  if (m.error) return fail('DOCENTE_BANCO', m.error.message, m.error);
  if (c.error) return fail('DOCENTE_BANCO', c.error.message, c.error);
  if (cu.error) return fail('DOCENTE_BANCO', cu.error.message, cu.error);
  if (w.error) return fail('DOCENTE_BANCO', w.error.message, w.error);
  const pares: Array<{ nombre: unknown; foto: unknown }> = [
    ...(m.data ?? []).map((r) => ({ nombre: r.docente_nombre, foto: r.docente_foto_url })),
    ...(c.data ?? []).map((r) => ({ nombre: r.docente_nombre, foto: r.docente_foto_url })),
    ...(cu.data ?? []).map((r) => ({ nombre: r.instructor_nombre, foto: r.instructor_foto_url })),
  ];
  // webinars.docentes es jsonb [{ nombre, foto_url }]; parseamos defensivo.
  for (const row of w.data ?? []) {
    const arr = (row as { docentes?: unknown }).docentes;
    if (!Array.isArray(arr)) continue;
    for (const d of arr) {
      if (d && typeof d === 'object') {
        const o = d as Record<string, unknown>;
        pares.push({ nombre: o.nombre, foto: o.foto_url });
      }
    }
  }
  const seen = new Set<string>();
  const out: DocenteBancoItem[] = [];
  for (const p of pares) {
    const nombre = (typeof p.nombre === 'string' ? p.nombre : '').trim();
    const foto = (typeof p.foto === 'string' ? p.foto : '').trim();
    if (!nombre || !foto) continue;
    const key = `${nombre.toLowerCase()}|${foto}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ nombre, foto_url: foto });
  }
  out.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  return ok(out);
}

// ============================================================================
// Banco de CV de docentes (DGG-73) · reuso rápido de CVs ya cargados. Espeja
// listDocentesBanco pero con docente_cv_url. Sólo curso_modulos +
// curso_condiciones_config tienen CV (cursos/webinars no).
// ============================================================================
export interface DocenteCvBancoItem {
  nombre: string;
  cv_url: string;
}

export async function listDocentesCvBanco(): Promise<
  ApiResponse<DocenteCvBancoItem[]>
> {
  const [m, c] = await Promise.all([
    supabase
      .from('curso_modulos')
      .select('docente_nombre, docente_cv_url')
      .not('docente_cv_url', 'is', null)
      .not('docente_nombre', 'is', null),
    supabase
      .from('curso_condiciones_config')
      .select('docente_nombre, docente_cv_url')
      .not('docente_cv_url', 'is', null)
      .not('docente_nombre', 'is', null),
  ]);
  if (m.error) return fail('DOCENTE_CV_BANCO', m.error.message, m.error);
  if (c.error) return fail('DOCENTE_CV_BANCO', c.error.message, c.error);
  const seen = new Set<string>();
  const out: DocenteCvBancoItem[] = [];
  for (const row of [...(m.data ?? []), ...(c.data ?? [])]) {
    const nombre = (row.docente_nombre ?? '').trim();
    const cv = (row.docente_cv_url ?? '').trim();
    if (!nombre || !cv) continue;
    const key = `${nombre.toLowerCase()}|${cv}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ nombre, cv_url: cv });
  }
  out.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  return ok(out);
}

export async function crearBibliografia(
  cursoId: string,
  input: {
    titulo: string;
    autor?: string | null;
    url?: string | null;
    archivo_url?: string | null;
    descripcion?: string | null;
    publicado?: boolean;
    publicar_at?: string | null;
    despublicar_at?: string | null;
  },
): Promise<ApiResponse<CursoBibliografiaRow>> {
  const { data, error } = await supabase
    .from('curso_bibliografia')
    .insert({
      curso_id: cursoId,
      titulo: input.titulo,
      autor: input.autor ?? null,
      url: input.url ?? null,
      archivo_url: input.archivo_url ?? null,
      descripcion: input.descripcion ?? null,
      publicado: input.publicado ?? true,
      publicar_at: input.publicar_at ?? null,
      despublicar_at: input.despublicar_at ?? null,
    })
    .select()
    .single();
  if (error) return fail('BIBLIO_CREATE', error.message, error);
  return ok(data);
}

export async function actualizarBibliografia(
  id: string,
  patch: Partial<
    Pick<
      CursoBibliografiaRow,
      | 'titulo'
      | 'autor'
      | 'url'
      | 'archivo_url'
      | 'descripcion'
      | 'publicado'
      | 'publicar_at'
      | 'despublicar_at'
    >
  >,
): Promise<ApiResponse<CursoBibliografiaRow>> {
  const { data, error } = await supabase
    .from('curso_bibliografia')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('BIBLIO_UPDATE', error.message, error);
  return ok(data);
}

export async function borrarBibliografia(id: string): Promise<ApiResponse<true>> {
  const { error } = await supabase
    .from('curso_bibliografia')
    .delete()
    .eq('id', id);
  if (error) return fail('BIBLIO_DELETE', error.message, error);
  return ok(true);
}

// ============================================================================
// Material extra por módulo (curso_modulo_material) · opera como bibliografía
// pero a nivel MÓDULO. Al alumno la sección se le muestra sólo si el módulo
// tiene ≥1 ítem (condición de render en CursoDetalleAlumnoPage). Single-table
// → sin RPC (regla 5); RLS espeja curso_clases (mig 0232).
// ============================================================================
export async function crearMaterialModulo(
  moduloId: string,
  input: {
    titulo: string;
    url?: string | null;
    archivo_url?: string | null;
    descripcion?: string | null;
  },
): Promise<ApiResponse<CursoModuloMaterialRow>> {
  const { data, error } = await supabase
    .from('curso_modulo_material')
    .insert({
      modulo_id: moduloId,
      titulo: input.titulo,
      url: input.url ?? null,
      archivo_url: input.archivo_url ?? null,
      descripcion: input.descripcion ?? null,
    })
    .select()
    .single();
  if (error) return fail('MODULO_MATERIAL_CREATE', error.message, error);
  return ok(data);
}

export async function actualizarMaterialModulo(
  id: string,
  patch: Partial<
    Pick<CursoModuloMaterialRow, 'titulo' | 'url' | 'archivo_url' | 'descripcion'>
  >,
): Promise<ApiResponse<CursoModuloMaterialRow>> {
  const { data, error } = await supabase
    .from('curso_modulo_material')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('MODULO_MATERIAL_UPDATE', error.message, error);
  return ok(data);
}

export async function borrarMaterialModulo(
  id: string,
): Promise<ApiResponse<true>> {
  const { error } = await supabase
    .from('curso_modulo_material')
    .delete()
    .eq('id', id);
  if (error) return fail('MODULO_MATERIAL_DELETE', error.message, error);
  return ok(true);
}

// Exámenes
export interface ExamenInput {
  curso_id: string;
  titulo: string;
  descripcion?: string | null;
  modulo_id?: string | null;
  fecha_habilitacion?: string | null;
  fecha_cierre?: string | null;
  intentos_max?: number;
  nota_aprobacion?: number;
  mostrar_resultados?: boolean;
  mezclar_preguntas?: boolean;
}

export async function crearExamen(
  input: ExamenInput,
): Promise<ApiResponse<CursoExamenRow>> {
  const { data, error } = await supabase
    .from('curso_examenes')
    .insert({
      curso_id: input.curso_id,
      titulo: input.titulo,
      descripcion: input.descripcion ?? null,
      modulo_id: input.modulo_id ?? null,
      fecha_habilitacion: input.fecha_habilitacion ?? null,
      fecha_cierre: input.fecha_cierre ?? null,
      intentos_max: input.intentos_max ?? 1,
      nota_aprobacion: input.nota_aprobacion ?? 60,
      mostrar_resultados: input.mostrar_resultados ?? true,
      mezclar_preguntas: input.mezclar_preguntas ?? false,
    })
    .select()
    .single();
  if (error) return fail('EXAMEN_CREATE', error.message, error);
  return ok(data);
}

export async function actualizarExamen(
  id: string,
  patch: Partial<ExamenInput>,
): Promise<ApiResponse<CursoExamenRow>> {
  const { data, error } = await supabase
    .from('curso_examenes')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('EXAMEN_UPDATE', error.message, error);
  return ok(data);
}

export async function borrarExamen(id: string): Promise<ApiResponse<true>> {
  const { error } = await supabase.from('curso_examenes').delete().eq('id', id);
  if (error) return fail('EXAMEN_DELETE', error.message, error);
  return ok(true);
}

// Preguntas
export interface PreguntaInput {
  examen_id: string;
  enunciado: string;
  tipo: PreguntaTipo;
  puntaje?: number;
  explicacion?: string | null;
  seccion_id?: string | null;
  opciones?: Array<{ texto: string; correcta: boolean; retroalimentacion?: string | null }>;
}

export async function crearPregunta(
  input: PreguntaInput,
): Promise<ApiResponse<CursoPreguntaRow>> {
  const { data: orden } = await supabase
    .from('curso_preguntas')
    .select('orden')
    .eq('examen_id', input.examen_id)
    .order('orden', { ascending: false })
    .limit(1);
  const next = ((orden?.[0]?.orden as number | undefined) ?? 0) + 1;
  const { data, error } = await supabase
    .from('curso_preguntas')
    .insert({
      examen_id: input.examen_id,
      enunciado: input.enunciado,
      tipo: input.tipo,
      puntaje: input.puntaje ?? 1,
      explicacion: input.explicacion ?? null,
      seccion_id: input.seccion_id ?? null,
      orden: next,
    })
    .select()
    .single();
  if (error) return fail('PREGUNTA_CREATE', error.message, error);

  if (input.opciones && input.opciones.length > 0) {
    const rows = input.opciones.map((o, i) => ({
      pregunta_id: data.id,
      orden: i + 1,
      texto: o.texto,
      correcta: o.correcta,
      retroalimentacion: o.retroalimentacion ?? null,
    }));
    const { error: e2 } = await supabase.from('curso_opciones').insert(rows);
    if (e2) return fail('OPCIONES_CREATE', e2.message, e2);
  }
  return ok(data);
}

export async function actualizarPregunta(
  id: string,
  patch: Partial<Omit<PreguntaInput, 'examen_id' | 'opciones'>> & { orden?: number },
): Promise<ApiResponse<CursoPreguntaRow>> {
  const { data, error } = await supabase
    .from('curso_preguntas')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('PREGUNTA_UPDATE', error.message, error);
  return ok(data);
}

export async function borrarPregunta(id: string): Promise<ApiResponse<true>> {
  const { error } = await supabase.from('curso_preguntas').delete().eq('id', id);
  if (error) return fail('PREGUNTA_DELETE', error.message, error);
  return ok(true);
}

// Opciones
export async function reemplazarOpciones(
  preguntaId: string,
  opciones: Array<{ texto: string; correcta: boolean; retroalimentacion?: string | null }>,
): Promise<ApiResponse<true>> {
  const { error: e1 } = await supabase
    .from('curso_opciones')
    .delete()
    .eq('pregunta_id', preguntaId);
  if (e1) return fail('OPCIONES_DELETE', e1.message, e1);
  if (opciones.length === 0) return ok(true);
  const rows = opciones.map((o, i) => ({
    pregunta_id: preguntaId,
    orden: i + 1,
    texto: o.texto,
    correcta: o.correcta,
    retroalimentacion: o.retroalimentacion ?? null,
  }));
  const { error: e2 } = await supabase.from('curso_opciones').insert(rows);
  if (e2) return fail('OPCIONES_CREATE', e2.message, e2);
  return ok(true);
}

// Secciones del examen (DGG-47): agrupan preguntas por tema/instructor.
export interface SeccionInput {
  examen_id: string;
  titulo: string;
  descripcion?: string | null;
  orden?: number;
}

export async function crearSeccion(
  input: SeccionInput,
): Promise<ApiResponse<CursoExamenSeccionRow>> {
  const { data: ord } = await supabase
    .from('curso_examen_secciones')
    .select('orden')
    .eq('examen_id', input.examen_id)
    .order('orden', { ascending: false })
    .limit(1);
  const next = ((ord?.[0]?.orden as number | undefined) ?? 0) + 1;
  const { data, error } = await supabase
    .from('curso_examen_secciones')
    .insert({
      examen_id: input.examen_id,
      titulo: input.titulo,
      descripcion: input.descripcion ?? null,
      orden: input.orden ?? next,
    })
    .select()
    .single();
  if (error) return fail('SECCION_CREATE', error.message, error);
  return ok(data);
}

export async function actualizarSeccion(
  id: string,
  patch: Partial<Omit<SeccionInput, 'examen_id'>>,
): Promise<ApiResponse<CursoExamenSeccionRow>> {
  const { data, error } = await supabase
    .from('curso_examen_secciones')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('SECCION_UPDATE', error.message, error);
  return ok(data);
}

export async function borrarSeccion(id: string): Promise<ApiResponse<true>> {
  // Las preguntas de la sección quedan con seccion_id NULL (ON DELETE SET NULL).
  const { error } = await supabase
    .from('curso_examen_secciones')
    .delete()
    .eq('id', id);
  if (error) return fail('SECCION_DELETE', error.message, error);
  return ok(true);
}

// ============================================================================
// Fase 1 · Asignación manual de alumnos (DGG-10: sin autoservicio)
// ============================================================================
export interface AsignarAlumnoInput {
  cursoId: string;
  administracionId: string;
  profileId?: string | null;
  // DGG-119: estado de pago declarado al matricular (default BD: 'adeudado').
  estadoPago?: EstadoPagoMatricula;
  // DGG-142: trámite VIGENTE que esta matrícula satisface (trazabilidad).
  // El wizard lo pasa siempre (ctx.trackingId); el drawer lo ofrece opcional.
  tramiteId?: string | null;
}

export async function asignarAlumno(
  input: AsignarAlumnoInput,
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.rpc('curso_asignar_alumno', {
    p_curso_id: input.cursoId,
    p_administracion_id: input.administracionId,
    p_profile_id: (input.profileId ?? null) as unknown as string,
    p_estado_pago: (input.estadoPago ?? null) as unknown as string,
    p_tramite_id: (input.tramiteId ?? null) as unknown as string,
  });
  if (error) return fail('CURSO_ASIGNAR', error.message, error);
  return ok(data as string);
}

// ---------------------------------------------------------------------------
// DGG-142 · Vínculo matrícula ↔ trámite (trazabilidad, sin automatismos)
// ---------------------------------------------------------------------------

export interface TramiteVinculable {
  id: string;
  codigo: string;
  titulo: string;
  estado: string;
  /** §6 DGG-142: ya tiene una matrícula vinculada (no se preselecciona). */
  ya_vinculado: boolean;
}

/** Trámites de categoría curso del cliente, no cerrados/cancelados — para el
 *  selector opcional "Vincular a trámite" del drawer de asignación (staff).
 *  §6 DGG-142: `ya_vinculado` marca los que ya tienen una matrícula apuntando
 *  (se muestran igual — re-vincular a propósito es válido — pero NO se
 *  preseleccionan, para no crear vínculos N:1 por defecto). */
export async function listTramitesCursoDeAdmin(
  administracionId: string,
): Promise<ApiResponse<TramiteVinculable[]>> {
  const { data, error } = await supabase
    .from('tramites')
    .select('id, codigo, titulo, estado, curso_matriculas!curso_matriculas_tramite_id_fkey(id)')
    .eq('administracion_id', administracionId)
    .eq('categoria', 'curso')
    .not('estado', 'in', '(cerrado,cancelado)')
    .order('created_at', { ascending: false });
  if (error) return fail('TRAMITES_CURSO_ADMIN', error.message, error);
  const rows = (data ?? []) as unknown as Array<{
    id: string; codigo: string; titulo: string; estado: string;
    curso_matriculas: Array<{ id: string }> | null;
  }>;
  return ok(rows.map((r) => ({
    id: r.id,
    codigo: r.codigo,
    titulo: r.titulo,
    estado: r.estado,
    ya_vinculado: (r.curso_matriculas?.length ?? 0) > 0,
  })));
}

export interface MatriculaDeTramite {
  id: string;
  estado: MatriculaEstado;
  curso_id: string;
  curso_titulo: string;
  // DGG-147: fecha de fin del plazo de gracia (null = curso sin ventana de
  // repaso, o matrícula grandfather previa al feature). Gobierna cuándo el
  // asistente de cierre aparece (sólo con la gracia terminada o inexistente).
  vigencia_hasta: string | null;
}

/** E2 (§6 E1 GAP R14): desvincula la matrícula de su trámite (tramite_id →
 *  NULL). Update directo single-table (regla 4); RLS `curso_matriculas_cud`
 *  exige staff. */
export async function desvincularMatriculaDeTramite(
  matriculaId: string,
): Promise<ApiResponse<true>> {
  const { data, error } = await supabase
    .from('curso_matriculas')
    .update({ tramite_id: null })
    .eq('id', matriculaId)
    .select('id');
  if (error) return fail('MATRICULA_DESVINCULAR', error.message, error);
  // §6 E2: sin .select() PostgREST devuelve 204 aunque 0 filas matcheen
  // (p.ej. matrícula desasignada en paralelo) — no reportar éxito en falso.
  if (!data || data.length === 0) {
    return fail('MATRICULA_DESVINCULAR', 'La matrícula ya no existe o fue desasignada');
  }
  return ok(true);
}

/** Matrícula vinculada a un trámite (chip en el detalle del trámite — R14). */
export async function fetchMatriculaDeTramite(
  tramiteId: string,
): Promise<ApiResponse<MatriculaDeTramite | null>> {
  const { data, error } = await supabase
    .from('curso_matriculas')
    .select('id, estado, curso_id, vigencia_hasta, cursos:curso_id(titulo)')
    .eq('tramite_id', tramiteId)
    // §6 DGG-142: determinismo si N matrículas comparten trámite — gana la
    // más reciente (semántica "vigente").
    .order('inscripto_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return fail('MATRICULA_DE_TRAMITE', error.message, error);
  if (!data) return ok(null);
  const row = data as unknown as {
    id: string; estado: MatriculaEstado; curso_id: string;
    vigencia_hasta: string | null;
    cursos: { titulo: string } | null;
  };
  return ok({
    id: row.id,
    estado: row.estado,
    curso_id: row.curso_id,
    curso_titulo: row.cursos?.titulo ?? 'Curso',
    vigencia_hasta: row.vigencia_hasta,
  });
}

// JL #4 (DGG-92): desasignar (baja manual) un alumno de un curso. DELETE físico
// de la matrícula (las hijas son ON DELETE CASCADE); bloquea si tiene certificado
// emitido (FK RESTRICT). Devuelve el curso_id afectado. Backend: mig 0267.
export async function desasignarAlumno(
  matriculaId: string,
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.rpc('curso_desasignar_alumno', {
    p_matricula_id: matriculaId,
  });
  if (error) return fail('CURSO_DESASIGNAR', error.message, error);
  return ok(data as string);
}

// ============================================================================
// Fase 1 · Condiciones del certificado (config por curso)
// ============================================================================
export interface CondicionConfigInput {
  id?: string;
  tipo: CondicionTipo;
  etiqueta: string;
  examen_id?: string | null;
  obligatoria?: boolean;
  activa?: boolean;
  orden?: number;
}

export async function listCondicionesConfig(
  cursoId: string,
): Promise<ApiResponse<CursoCondicionConfigRow[]>> {
  const { data, error } = await supabase
    .from('curso_condiciones_config')
    .select('*')
    .eq('curso_id', cursoId)
    .order('orden', { ascending: true })
    .order('created_at', { ascending: true });
  if (error) return fail('CONDICIONES_LIST', error.message, error);
  return ok(data ?? []);
}

// Reemplaza el set de condiciones de un curso por el provisto (full sync).
// Mantiene las filas existentes por id (para no perder el checklist ya
// materializado), inserta nuevas y borra las que ya no están.
export async function guardarCondicionesConfig(
  cursoId: string,
  condiciones: CondicionConfigInput[],
): Promise<ApiResponse<true>> {
  // F10 defensa en profundidad: las condiciones de 'asistencia' (módulos
  // sincrónicos) se administran SÓLO en EncuentrosTab; nunca se sincronizan
  // desde acá (evita crear/pisar un módulo fantasma sin modalidad).
  const conds = condiciones.filter((c) => c.tipo !== 'asistencia');
  // 1. Estado actual.
  const { data: actuales, error: e0 } = await supabase
    .from('curso_condiciones_config')
    .select('id')
    .eq('curso_id', cursoId)
    // F10: las condiciones de 'asistencia' (módulos sincrónicos) las administra
    // EncuentrosTab con CRUD fino; el full-sync de CondicionesTab NO las toca.
    .neq('tipo', 'asistencia');
  if (e0) return fail('CONDICIONES_SYNC', e0.message, e0);

  const idsEntrantes = new Set(
    conds.filter((c) => c.id).map((c) => c.id as string),
  );
  const aBorrar = (actuales ?? [])
    .map((r) => r.id)
    .filter((id) => !idsEntrantes.has(id));

  // 2. Borrar las que ya no están.
  if (aBorrar.length > 0) {
    const { error: eDel } = await supabase
      .from('curso_condiciones_config')
      .delete()
      .in('id', aBorrar);
    if (eDel) return fail('CONDICIONES_DEL', eDel.message, eDel);
  }

  // 3. Upsert (insert nuevas, update existentes) preservando el orden.
  for (let i = 0; i < conds.length; i++) {
    const c = conds[i]!;
    const payload = {
      curso_id: cursoId,
      tipo: c.tipo,
      etiqueta: c.etiqueta,
      automatica: CONDICION_AUTOMATICA[c.tipo],
      examen_id: c.examen_id ?? null,
      obligatoria: c.obligatoria ?? true,
      activa: c.activa ?? true,
      orden: i,
    };
    if (c.id) {
      const { error } = await supabase
        .from('curso_condiciones_config')
        .update(payload)
        .eq('id', c.id);
      if (error) return fail('CONDICION_UPDATE', error.message, error);
    } else {
      const { error } = await supabase
        .from('curso_condiciones_config')
        .insert(payload);
      if (error) return fail('CONDICION_INSERT', error.message, error);
    }
  }

  // Condición "Encuesta": si hay una activa, marcamos la encuesta del curso como
  // requerida_para_cert (así el gate y la card del alumno la muestran obligatoria).
  // NO la desactivamos si no hay (otros cursos pueden tener el flag desde la pestaña
  // Encuesta de Satisfacción). El gate del backend igual honra la condición directamente
  // (mig 0227), esto es para el display del alumno + consistencia con la pestaña Encuesta.
  const hayEncuestaActiva = conds.some(
    (c) => c.tipo === 'encuesta' && (c.activa ?? true),
  );
  if (hayEncuestaActiva) {
    const { error: eFlag } = await supabase
      .from('curso_encuestas')
      .update({ requerida_para_cert: true })
      .eq('curso_id', cursoId);
    if (eFlag) return fail('CONDICION_ENCUESTA_FLAG', eFlag.message, eFlag);
  }
  return ok(true);
}

// ============================================================================
// Fase 1 · Checklist de condiciones por matrícula (gestión + portal alumno)
// ============================================================================
export interface MatriculaCondicionItem extends MatriculaCondicionRow {
  tipo: CondicionTipo;
  etiqueta: string;
  obligatoria: boolean;
  activa: boolean;
}

export async function listCondicionesMatricula(
  matriculaId: string,
): Promise<ApiResponse<MatriculaCondicionItem[]>> {
  const { data, error } = await supabase
    .from('matricula_condiciones')
    .select('*, curso_condiciones_config!inner(tipo, etiqueta, obligatoria, activa, orden, created_at)')
    .eq('matricula_id', matriculaId);
  if (error) return fail('MAT_CONDICIONES', error.message, error);

  type Raw = MatriculaCondicionRow & {
    curso_condiciones_config: {
      tipo: CondicionTipo;
      etiqueta: string;
      obligatoria: boolean;
      activa: boolean;
      orden: number;
      created_at: string;
    } | null;
  };
  const rows = (data as unknown as Raw[] | null ?? [])
    .map((r) => ({
      ...(r as MatriculaCondicionRow),
      tipo: (r.curso_condiciones_config?.tipo ?? 'otra') as CondicionTipo,
      etiqueta: r.curso_condiciones_config?.etiqueta ?? 'Condición',
      obligatoria: r.curso_condiciones_config?.obligatoria ?? true,
      activa: r.curso_condiciones_config?.activa ?? true,
      _orden: r.curso_condiciones_config?.orden ?? 0,
      // §6 DGG-131: los órdenes reales traen empates (0,0,1,1,2 — dos
      // autoridades de numeración: F10 renumera no-asistencia, los módulos
      // sincrónicos usan max+1). Sin desempate estable el checklist cambiaba
      // de orden al tildar (heap de Postgres).
      _creado: r.curso_condiciones_config?.created_at ?? '',
    }))
    .sort((a, b) => (a._orden - b._orden) || a._creado.localeCompare(b._creado))
    .map(({ _orden, _creado, ...rest }) => rest);
  return ok(rows);
}

export interface TildarCondicionInput {
  matriculaCondicionId: string;
  cumplida: boolean;
  observaciones?: string | null;
}

export async function tildarCondicion(
  input: TildarCondicionInput,
): Promise<ApiResponse<true>> {
  const { error } = await supabase.rpc('matricula_tildar_condicion', {
    p_matricula_condicion_id: input.matriculaCondicionId,
    p_cumplida: input.cumplida,
    p_observaciones: (input.observaciones ?? null) as unknown as string,
  });
  if (error) return fail('CONDICION_TILDAR', error.message, error);
  return ok(true);
}

// ============================================================================
// Fase 1 · Encuentros sincrónicos + asistencia
// ============================================================================
/** F11/DGG-79: cuando un encuentro participa de una sesión compartida, la sala,
 *  fecha, duración, estado y grabación son la VERDAD de la sesión (no de la fila
 *  del curso). Coalescemos esos campos para que toda la UI funcione sin cambios:
 *  alumno (unirse + gate ±10min, "En vivo") y gerencia (estado/grabación). La
 *  asistencia y la condición del certificado siguen siendo por curso. */
function coalesceEncuentroSesion(row: any): CursoEncuentroRow {
  const s = row?.sesion as EncuentroSesionCompartidaRow | null | undefined;
  // E-GG-69: encuentro standalone. Para alumnos el select base NO trae las URLs de
  // host (zoom_start_url / webex_start_url) → quedan undefined; las normalizamos a
  // null para conservar la forma del Row sin filtrar el link de anfitrión.
  if (!s)
    return {
      ...row,
      zoom_start_url: row.zoom_start_url ?? null,
      webex_start_url: row.webex_start_url ?? null,
      compartido: false,
    };
  // La sesión es la VERDAD ÚNICA de estos campos → tomamos su valor directo (sin
  // fallback al row, que puede tener una copia stale y rompería el gate ±10min).
  // Las URLs de host (zoom_start_url / webex_start_url) sólo llegan si el embed
  // las pidió (gerente con incluirHostUrl); para alumnos quedan en null (E-GG-79).
  return {
    ...row,
    fecha_hora: s.fecha_hora,
    duracion_min: s.duracion_min,
    plataforma: s.plataforma,
    zoom_meeting_id: s.zoom_meeting_id,
    zoom_join_url: s.zoom_join_url,
    zoom_start_url: s.zoom_start_url ?? null,
    // E-GG-145: los passwords tampoco viajan al alumno (embed las recibe de
    // la firma) — normalizamos a null igual que los start_url.
    zoom_password: s.zoom_password ?? null,
    zoom_status: s.zoom_status,
    iniciado_at: s.iniciado_at,
    finalizado_at: s.finalizado_at,
    // Grabaciones: material interno de gerencia — al alumno no viajan (la
    // asistencia sincrónica es obligatoria justamente porque no hay VOD).
    grabacion_url: s.grabacion_url ?? null,
    grabacion_play_url: s.grabacion_play_url ?? null,
    webex_meeting_id: s.webex_meeting_id,
    webex_join_url: s.webex_join_url,
    webex_start_url: s.webex_start_url ?? null,
    webex_password: s.webex_password ?? null,
    webex_status: s.webex_status,
    webex_meeting_number: s.webex_meeting_number,
    compartido: true,
  };
}

export async function listEncuentros(
  cursoId: string,
  opts: { incluirHostUrl?: boolean } = {},
): Promise<ApiResponse<CursoEncuentroRow[]>> {
  // E-GG-79 + E-GG-69: las URLs de host (zoom_start_url / webex_start_url) son el
  // link de ANFITRIÓN y no deben viajar al browser del alumno (cualquiera con ese
  // link podría iniciar la reunión como host). Sólo el gerente pide incluirHostUrl
  // (para "Iniciar host"). Se excluyen tanto de la fila base del encuentro
  // (standalone) como del embed de la sesión compartida. El resto de columnas van.
  // E-GG-145: zoom_password/webex_password tampoco viajan al alumno — el embed
  // recibe la password desde zoom-sdk-signature (gateada por matrícula) y los
  // join_url ya llevan el token ?pwd= embebido para la vía externa.
  const baseCols = opts.incluirHostUrl
    ? '*'
    : 'id,curso_id,titulo,descripcion,fecha_hora,link_zoom,orden,created_at,updated_at,' +
      'zoom_meeting_id,zoom_join_url,duracion_min,zoom_status,iniciado_at,' +
      'finalizado_at,plataforma,webex_meeting_id,' +
      'webex_join_url,webex_status,webex_meeting_number,condicion_id,' +
      'sesion_compartida_id';
  const sesionCols = opts.incluirHostUrl
    ? '*'
    : 'id,titulo,descripcion,fecha_hora,duracion_min,plataforma,' +
      'zoom_meeting_id,zoom_join_url,zoom_status,' +
      'iniciado_at,finalizado_at,' +
      'webex_meeting_id,webex_join_url,webex_status,webex_meeting_number,' +
      'docente_nombre,docente_foto_url,docente_cv_url,created_by,created_at,updated_at';
  const { data, error } = await supabase
    .from('curso_encuentros')
    .select(`${baseCols}, sesion:encuentro_sesiones_compartidas(${sesionCols})`)
    .eq('curso_id', cursoId)
    .order('fecha_hora', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true });
  if (error) return fail('ENCUENTROS_LIST', error.message, error);
  return ok((data ?? []).map(coalesceEncuentroSesion));
}

export interface EncuentroInput {
  cursoId: string;
  titulo: string;
  descripcion?: string | null;
  fechaHora?: string | null;
  linkZoom?: string | null;
  /** DGG-19: 'zoom' (default, link externo) o 'webex' (widget embebido) */
  plataforma?: 'zoom' | 'webex';
  /** F10: módulo sincrónico (condición de asistencia) al que pertenece. */
  condicionId?: string | null;
  duracionMin?: number;
}

export async function crearEncuentro(
  input: EncuentroInput,
): Promise<ApiResponse<CursoEncuentroRow>> {
  const { data, error } = await supabase
    .from('curso_encuentros')
    .insert({
      curso_id: input.cursoId,
      titulo: input.titulo,
      descripcion: input.descripcion ?? null,
      fecha_hora: input.fechaHora ?? null,
      link_zoom: input.linkZoom ?? null,
      plataforma: input.plataforma ?? 'zoom',
      condicion_id: input.condicionId ?? null,
      duracion_min: input.duracionMin ?? undefined,
    })
    .select()
    .single();
  if (error) return fail('ENCUENTRO_CREATE', error.message, error);
  return ok(data);
}

/** Staff: configura manualmente una sala Webex (URL + meeting ID + password).
 *  Webex Free plan no expone API de creación automática como Zoom S2S, así
 *  que el gerente crea la reunión en Webex y nos pasa el join URL.
 */
export async function configurarSalaWebex(input: {
  encuentroId: string;
  joinUrl: string;
  meetingId: string;
  meetingNumber?: string | null;
  password?: string | null;
  duracionMin?: number;
}): Promise<ApiResponse<true>> {
  const { error } = await supabase
    .from('curso_encuentros')
    .update({
      plataforma: 'webex',
      webex_join_url: input.joinUrl,
      webex_meeting_id: input.meetingId,
      webex_meeting_number: input.meetingNumber ?? null,
      webex_password: input.password ?? null,
      webex_status: 'programado',
      duracion_min: input.duracionMin ?? undefined,
    })
    .eq('id', input.encuentroId);
  if (error) return fail('WEBEX_SET', error.message, error);
  return ok(true);
}

export async function actualizarEncuentro(
  id: string,
  patch: Partial<{
    titulo: string;
    descripcion: string | null;
    fecha_hora: string | null;
    link_zoom: string | null;
    condicion_id: string | null;
    duracion_min: number;
  }>,
): Promise<ApiResponse<CursoEncuentroRow>> {
  const { data, error } = await supabase
    .from('curso_encuentros')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('ENCUENTRO_UPDATE', error.message, error);
  return ok(data);
}

export async function borrarEncuentro(id: string): Promise<ApiResponse<true>> {
  const { error } = await supabase.from('curso_encuentros').delete().eq('id', id);
  if (error) return fail('ENCUENTRO_DELETE', error.message, error);
  return ok(true);
}

// ============================================================================
// F11/DGG-79 · Encuentros sincrónicos COMPARTIDOS entre cursos
// ============================================================================
export interface CompartirEncuentroResult {
  sesion_id: string;
  encuentro_destino_id: string;
  condicion_destino_id: string;
  ya_existia: boolean;
}

/** Comparte un encuentro con otro curso: lo promueve a sesión compartida (mueve
 *  la sala) y crea en el curso destino su propia participación + módulo de
 *  asistencia (con su modalidad, editable aparte). Idempotente, N-cursos. */
export async function compartirEncuentro(
  encuentroId: string,
  cursoDestinoId: string,
): Promise<ApiResponse<CompartirEncuentroResult>> {
  const { data, error } = await supabase.rpc('encuentro_compartir_con_curso', {
    p_encuentro_id: encuentroId,
    p_curso_destino_id: cursoDestinoId,
  });
  if (error) return fail('ENCUENTRO_COMPARTIR', error.message, error);
  return ok(data as unknown as CompartirEncuentroResult);
}

/** Quita un curso de la sesión compartida (borra ESTA participación). Si queda
 *  un solo curso, le devuelve la sala y la sesión se disuelve (demote). */
export async function descompartirEncuentro(
  encuentroId: string,
): Promise<ApiResponse<{ demoted: boolean; sesion_borrada?: boolean }>> {
  const { data, error } = await supabase.rpc('encuentro_descompartir', {
    p_encuentro_id: encuentroId,
  });
  if (error) return fail('ENCUENTRO_DESCOMPARTIR', error.message, error);
  return ok(data as unknown as { demoted: boolean; sesion_borrada?: boolean });
}

export interface CursoParaCompartir {
  id: string;
  titulo: string;
  modalidad: string | null;
}

/** Cursos activos (excepto el actual) candidatos a compartir un encuentro. */
export async function listCursosParaCompartir(
  excludeCursoId: string,
): Promise<ApiResponse<CursoParaCompartir[]>> {
  // DGG-115: mismo criterio que el wizard — se puede compartir con cursos
  // ocultos (pre-venta, privilegio de gerencia) pero NUNCA con finalizados
  // (ya no admiten alumnos nuevos). El filtro es en memoria (R19).
  const { data, error } = await supabase
    .from('cursos')
    .select('id, titulo, modalidad, despublicar_at')
    .neq('id', excludeCursoId)
    .order('titulo', { ascending: true });
  if (error) return fail('CURSOS_COMPARTIR', error.message, error);
  return ok(
    ((data ?? []) as Array<CursoParaCompartir & { despublicar_at: string | null }>)
      .filter((c) => !cursoFinalizado(c))
      .map(({ despublicar_at: _d, ...c }) => c as CursoParaCompartir),
  );
}

/** Para cada sesión compartida, qué cursos la comparten (para el sello). */
export async function listCoCursosDeSesiones(
  sesionIds: string[],
): Promise<ApiResponse<Record<string, { id: string; titulo: string }[]>>> {
  const ids = Array.from(new Set(sesionIds.filter(Boolean)));
  if (ids.length === 0) return ok({});
  const { data, error } = await supabase
    .from('curso_encuentros')
    .select('sesion_compartida_id, curso:cursos(id, titulo)')
    .in('sesion_compartida_id', ids);
  if (error) return fail('COCURSOS_LIST', error.message, error);
  const map: Record<string, { id: string; titulo: string }[]> = {};
  for (const r of (data ?? []) as Array<{
    sesion_compartida_id: string | null;
    curso: { id: string; titulo: string } | null;
  }>) {
    const sid = r.sesion_compartida_id;
    if (!sid || !r.curso) continue;
    (map[sid] ??= []).push({ id: r.curso.id, titulo: r.curso.titulo });
  }
  return ok(map);
}

/** DGG-137 (pedido Pablo 2026-08-13): el sello "Compartido" del ALUMNO solo es
 *  relevante si él mismo tiene matrícula ACTIVA en 2+ cursos que comparten la
 *  sesión — para un alumno de un solo curso, "tu presente cuenta en ambos
 *  cursos" es ruido que despista. Gerencia (EncuentrosTab) lo ve siempre.
 *  Filtrado EXPLÍCITO por sus otros cursos (no depende de RLS): devuelve las
 *  sesiones del curso actual que también existen en otro curso donde el
 *  alumno está matriculado activo. */
export async function listSesionesCompartidasRelevantes(
  cursoId: string,
  sesionIds: string[],
  profileId: string,
): Promise<ApiResponse<string[]>> {
  const ids = Array.from(new Set(sesionIds.filter(Boolean)));
  if (ids.length === 0) return ok([]);
  const { data: mats, error: e1 } = await supabase
    .from('curso_matriculas')
    .select('curso_id')
    .eq('profile_id', profileId)
    .eq('estado', 'activa')
    .neq('curso_id', cursoId);
  if (e1) return fail('SESIONES_RELEVANTES', e1.message, e1);
  const otrosCursos = Array.from(new Set((mats ?? []).map((m) => m.curso_id)));
  if (otrosCursos.length === 0) return ok([]);
  const { data, error } = await supabase
    .from('curso_encuentros')
    .select('sesion_compartida_id')
    .in('curso_id', otrosCursos)
    .in('sesion_compartida_id', ids);
  if (error) return fail('SESIONES_RELEVANTES', error.message, error);
  return ok(
    Array.from(
      new Set(
        (data ?? [])
          .map((r) => (r as { sesion_compartida_id: string | null }).sesion_compartida_id)
          .filter((x): x is string => !!x),
      ),
    ),
  );
}

/** Edita la sesión compartida (verdad única de fecha/duración/sala/docente).
 *  Usado por la edición de fuente única: tocar la fecha en un curso la cambia
 *  para todos los cursos que comparten la sesión. */
export async function actualizarSesionCompartida(
  sesionId: string,
  // Sólo fecha/duración: son los campos de la sesión que la UI coalesce y muestra
  // (verdad única). El título/descripción son por curso; el docente vive en el
  // módulo. Mantener el patch acotado evita prometer cambios que no se reflejan.
  patch: Partial<{ fecha_hora: string | null; duracion_min: number }>,
): Promise<ApiResponse<true>> {
  const { error } = await supabase
    .from('encuentro_sesiones_compartidas')
    .update(patch)
    .eq('id', sesionId);
  if (error) return fail('SESION_UPDATE', error.message, error);
  return ok(true);
}

// ============================================================================
// F10 · Módulos sincrónicos = condición de asistencia con modalidad + docente.
// Cada uno agrupa N encuentros (curso_encuentros.condicion_id) y define cómo se
// computa el cumplimiento (trigger backend mig 0220): unico/alternativos → ≥1
// presente; serie → todos. Reusa el sistema de condiciones del certificado.
// ============================================================================
export type ModalidadSincronica = 'unico' | 'alternativos' | 'serie';

export const MODALIDADES_SINCRONICAS: {
  value: ModalidadSincronica;
  label: string;
  hint: string;
}[] = [
  { value: 'unico', label: 'Encuentro único', hint: 'Un solo encuentro; hay que asistir a ese.' },
  { value: 'alternativos', label: 'Fechas alternativas', hint: 'Varias fechas; basta asistir a UNA.' },
  { value: 'serie', label: 'Serie de encuentros', hint: 'Varios encuentros; hay que asistir a TODOS.' },
];

/** Un módulo sincrónico ES una fila de curso_condiciones_config (tipo='asistencia'). */
export type ModuloSincronicoRow = CursoCondicionConfigRow;

export async function listModulosSincronicos(
  cursoId: string,
): Promise<ApiResponse<ModuloSincronicoRow[]>> {
  const { data, error } = await supabase
    .from('curso_condiciones_config')
    .select('*')
    .eq('curso_id', cursoId)
    .eq('tipo', 'asistencia')
    .order('orden', { ascending: true })
    .order('created_at', { ascending: true });
  if (error) return fail('MODULOS_SINC_LIST', error.message, error);
  return ok(data ?? []);
}

export interface ModuloSincronicoInput {
  titulo: string;
  descripcion?: string | null;
  modalidad: ModalidadSincronica;
  obligatoria?: boolean;
}

export async function crearModuloSincronico(
  cursoId: string,
  input: ModuloSincronicoInput,
): Promise<ApiResponse<ModuloSincronicoRow>> {
  const { data: maxRow } = await supabase
    .from('curso_condiciones_config')
    .select('orden')
    .eq('curso_id', cursoId)
    .order('orden', { ascending: false })
    .limit(1)
    .maybeSingle();
  const orden = ((maxRow?.orden as number | undefined) ?? -1) + 1;
  const { data, error } = await supabase
    .from('curso_condiciones_config')
    .insert({
      curso_id: cursoId,
      tipo: 'asistencia',
      etiqueta: input.titulo,
      descripcion: input.descripcion ?? null,
      modalidad: input.modalidad,
      obligatoria: input.obligatoria ?? true,
      automatica: true, // se auto-computa por asistencia a sus encuentros (mig 0220)
      activa: true,
      orden,
    })
    .select()
    .single();
  if (error) return fail('MODULO_SINC_CREATE', error.message, error);
  return ok(data);
}

export async function actualizarModuloSincronico(
  id: string,
  patch: Partial<{
    etiqueta: string;
    descripcion: string | null;
    modalidad: ModalidadSincronica;
    docente_nombre: string | null;
    docente_foto_url: string | null;
    docente_cv_url: string | null;
    obligatoria: boolean;
    activa: boolean;
  }>,
): Promise<ApiResponse<ModuloSincronicoRow>> {
  const { data, error } = await supabase
    .from('curso_condiciones_config')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('MODULO_SINC_UPDATE', error.message, error);
  return ok(data);
}

/** Borra el módulo. Sus encuentros quedan con condicion_id=NULL (FK ON DELETE SET NULL). */
export async function borrarModuloSincronico(id: string): Promise<ApiResponse<true>> {
  const { error } = await supabase
    .from('curso_condiciones_config')
    .delete()
    .eq('id', id);
  if (error) return fail('MODULO_SINC_DELETE', error.message, error);
  return ok(true);
}

export async function listAsistencias(
  encuentroId: string,
): Promise<ApiResponse<CursoEncuentroAsistenciaRow[]>> {
  const { data, error } = await supabase
    .from('curso_encuentro_asistencias')
    .select('*')
    .eq('encuentro_id', encuentroId);
  if (error) return fail('ASISTENCIAS_LIST', error.message, error);
  return ok(data ?? []);
}

export interface MarcarAsistenciaInput {
  encuentroId: string;
  matriculaId: string;
  presente: boolean;
}

// Tilde de asistencia por (encuentro, matrícula). Upsert idempotente.
// §6 DGG-131: la marca del gerente debe fijar `fuente` — si pisa una fila
// zoom_auto sin hacerlo, el próximo join/leave del webhook recalcula presente
// por umbral y revierte el tilde manual en silencio (espejo del CASE de las
// RPCs de eventos: manual sobre automática = 'mixto', protegida).
export async function marcarAsistencia(
  input: MarcarAsistenciaInput,
): Promise<ApiResponse<true>> {
  const { data: previa } = await supabase
    .from('curso_encuentro_asistencias')
    .select('fuente')
    .eq('encuentro_id', input.encuentroId)
    .eq('matricula_id', input.matriculaId)
    .maybeSingle();
  const fuentePrev = (previa as { fuente?: string } | null)?.fuente;
  const fuente = !fuentePrev || fuentePrev === 'manual'
    ? 'manual'
    : 'mixto';
  const { error } = await supabase
    .from('curso_encuentro_asistencias')
    .upsert(
      {
        encuentro_id: input.encuentroId,
        matricula_id: input.matriculaId,
        presente: input.presente,
        fuente,
        marcada_at: new Date().toISOString(),
      },
      { onConflict: 'encuentro_id,matricula_id' },
    );
  if (error) return fail('ASISTENCIA_MARK', error.message, error);
  return ok(true);
}

// ============================================================================
// Fase 3 · Integración Zoom (DGG-14)
// Edge functions:
//   - zoom-encuentro-create : staff crea reunión Zoom y guarda metadata.
//     (F9 · Lista JL 2026-06-08: reemplaza a `zoom-meeting-create`, cuyo cold-start
//      crasheaba por el bundle de supabase-js → OPTIONS 500 sin CORS. La nueva usa
//      fetch crudo a la REST/Auth/RPC de Supabase y bootea OK.)
//   - zoom-sdk-signature   : firma JWT del Web Meeting SDK para join.
// ============================================================================

export interface ZoomMeetingCreated {
  ok: true;
  meeting_id: number;
  join_url: string;
  start_url: string;
  password: string | null;
  topic: string;
}

/** Staff: crea la reunión Zoom asociada al encuentro y persiste IDs en BD. */
export async function crearSalaZoom(input: {
  encuentroId: string;
  duracionMin?: number;
  topic?: string;
  hostEmail?: string;
}): Promise<ApiResponse<ZoomMeetingCreated>> {
  const { data, error } = await supabase.functions.invoke('zoom-encuentro-create', {
    body: {
      encuentro_id: input.encuentroId,
      duracion_min: input.duracionMin,
      topic: input.topic,
      host_email: input.hostEmail,
    },
  });
  if (error) {
    const msg = await extractEdgeFnError(error);
    return fail('ZOOM_CREATE', msg, error);
  }
  if (!data?.ok) return fail('ZOOM_CREATE', data?.error ?? 'Falló crear sala', data);
  return ok(data as ZoomMeetingCreated);
}

/**
 * Staff: borra la reunión Zoom y limpia la metadata del encuentro.
 * Contrapartida de crearSalaZoom (F9-bis · Lista JL). Evita reuniones huérfanas
 * al borrar/regenerar un encuentro. Pasá `encuentroId` (caso normal: borra su
 * reunión + limpia la fila) o `meetingId` (limpieza de huérfanos por ID directo).
 * Idempotente: si la reunión ya no existe en Zoom, igual resuelve OK.
 */
export async function eliminarSalaZoom(input: {
  encuentroId?: string;
  meetingId?: number;
}): Promise<ApiResponse<true>> {
  const { data, error } = await supabase.functions.invoke('zoom-encuentro-delete', {
    body: { encuentro_id: input.encuentroId, meeting_id: input.meetingId },
  });
  if (error) {
    const msg = await extractEdgeFnError(error);
    return fail('ZOOM_DELETE', msg, error);
  }
  if (!data?.ok) return fail('ZOOM_DELETE', data?.error ?? 'Falló borrar la sala', data);
  return ok(true);
}

export interface ZoomSdkSignature {
  signature: string;
  sdkKey: string;
  meetingNumber: string;
  role: 0 | 1;
  /** E-GG-145: password de la reunión, gateada server-side por matrícula/staff. */
  password: string | null;
  customerKey: string | null;
}

/** Pide al edge fn la firma JWT del Web Meeting SDK para joinear al encuentro. */
export async function firmarSdk(input: {
  encuentroId: string;
  role?: 0 | 1;
}): Promise<ApiResponse<ZoomSdkSignature>> {
  const { data, error } = await supabase.functions.invoke('zoom-sdk-signature', {
    body: { encuentro_id: input.encuentroId, role: input.role ?? 0 },
  });
  if (error) {
    const msg = await extractEdgeFnError(error);
    return fail('ZOOM_SIGN', msg, error);
  }
  if (!data?.signature) return fail('ZOOM_SIGN', data?.error ?? 'Sin firma', data);
  return ok(data as ZoomSdkSignature);
}

// ============================================================================
// Fase 1 · Registro de pago del curso → asiento de ingreso (DGG-10bis)
// ============================================================================
export interface RegistrarPagoInput {
  matriculaId: string;
  monto: number;
  cajaId: string;
  observaciones?: string | null;
  idempotencyKey?: string; // A-INTEG · clave de idempotencia (una por intención de pago); evita doble-imputación por doble-click/reintento
}

export async function registrarPagoCurso(
  input: RegistrarPagoInput,
): Promise<ApiResponse<{ movimiento_id: string; condicion_pago_id: string | null }>> {
  const args: Record<string, unknown> = {
    p_matricula_id: input.matriculaId,
    p_monto: input.monto,
    p_caja_id: input.cajaId,
    p_observaciones: input.observaciones ?? null,
  };
  if (input.idempotencyKey) args.p_idempotency_key = input.idempotencyKey;
  const { data, error } = await supabase.rpc(
    'curso_registrar_pago',
    args as unknown as {
      p_matricula_id: string;
      p_monto: number;
      p_caja_id: string;
      p_observaciones: string;
    },
  );
  if (error) return fail('CURSO_PAGO', error.message, error);
  return ok(
    data as unknown as { movimiento_id: string; condicion_pago_id: string | null },
  );
}

// Administraciones disponibles para asignar (reusa la cartera de clientes).
export interface AdministracionParaAsignar {
  id: string;
  nombre: string;
  codigo: string;
}

export async function listAdministracionesParaAsignar(
  search?: string,
): Promise<ApiResponse<AdministracionParaAsignar[]>> {
  let q = supabase
    .from('administraciones')
    .select('id, nombre, codigo')
    .eq('activo', true)
    .order('nombre', { ascending: true })
    .limit(50);
  if (search && search.trim().length > 0) {
    const s = search.trim();
    q = q.or(`nombre.ilike.%${s}%,codigo.ilike.%${s}%`);
  }
  const { data, error } = await q;
  if (error) return fail('ADMIN_ASIGNAR_LIST', error.message, error);
  return ok((data ?? []) as AdministracionParaAsignar[]);
}

// Cajas activas para el modal de registro de pago (reusa finanzas).
export interface CajaParaPago {
  id: string;
  nombre: string;
}

export async function listCajasParaPago(): Promise<ApiResponse<CajaParaPago[]>> {
  const { data, error } = await supabase
    .from('cajas')
    .select('id, nombre')
    .eq('activo', true)
    .order('orden', { ascending: true });
  if (error) return fail('CAJAS_PAGO_LIST', error.message, error);
  return ok((data ?? []) as CajaParaPago[]);
}

// ============================================================================
// Fase 2 · Certificados verificables (DGG-10)
// ============================================================================
export type CertificadoRow = Database['public']['Tables']['certificados']['Row'];

export interface CertificadoSnapshot {
  alumno_nombre?: string;
  curso_titulo?: string;
  instructor_nombre?: string | null;
  duracion_horas?: number | null;
  nota_examen?: number | null;
  emitido_at?: string;
}

// Datos que el render del PDF necesita (snapshot + campos de la fila).
export interface CertificadoParaPdf {
  id: string;
  codigo: string;
  tema: number;
  alumno_nombre: string;
  curso_titulo: string;
  instructor_nombre: string | null;
  nota_examen: number | null;
  emitido_at: string;
  duracion_horas: number | null;
}

export function certificadoParaPdf(c: CertificadoRow): CertificadoParaPdf {
  const snap = (c.payload_snapshot ?? {}) as CertificadoSnapshot;
  return {
    id: c.id,
    codigo: c.codigo,
    tema: c.tema,
    alumno_nombre: snap.alumno_nombre ?? 'Alumno',
    curso_titulo: snap.curso_titulo ?? '',
    instructor_nombre: c.instructor_nombre ?? snap.instructor_nombre ?? null,
    nota_examen: c.nota_examen !== null ? Number(c.nota_examen) : null,
    emitido_at: c.emitido_at,
    duracion_horas: snap.duracion_horas ?? null,
  };
}

// DGG-29: forma normalizada del esquema visual (snapshot del cert o fila de BD)
// Los nombres coinciden con EsquemaCert del componente CertificadoPremium.
export interface EsquemaCertSnapshot {
  color_acento: string;
  color_dorado: string;
  visible_marca_logo: boolean;
  marca_logo_url: string | null;
  visible_sigla: boolean;
  sigla_texto: string;
  visible_texto_descriptivo: boolean;
  texto_descriptivo: string;
  visible_leyenda_legal: boolean;
  leyenda_legal: string;
  visible_firma_1: boolean;
  firma_1_img_url: string | null;
  firma_1_nombre: string;
  firma_1_cargo: string;
  visible_firma_2: boolean;
  firma_2_img_url: string | null;
  firma_2_nombre: string;
  firma_2_cargo: string;
  visible_sello: boolean;
  sello_logo_url: string | null;
  visible_watermark: boolean;
  watermark_url: string | null;
}

// Normaliza un row/jsonb del esquema al shape mínimo que consume el render.
function normalizarEsquema(raw: unknown): EsquemaCertSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.color_acento !== 'string') return null;
  return r as unknown as EsquemaCertSnapshot;
}

/**
 * DGG-29 · Resuelve el esquema visual a aplicar al render de un certificado:
 *  1) Si el cert tiene snapshot persistido (esquema_snapshot), lo usa tal cual.
 *  2) Si no (cert legacy o aún no persistido), busca el esquema del origen
 *     (curso o webinar — XOR).
 *  3) Fallback final: esquema default del sistema.
 */
export async function resolverEsquemaParaCert(
  c: CertificadoRow,
): Promise<EsquemaCertSnapshot | null> {
  const snap = normalizarEsquema(c.esquema_snapshot);
  if (snap) return snap;

  let esquemaId: string | null = null;
  if (c.curso_id) {
    const { data } = await supabase
      .from('cursos')
      .select('cert_esquema_id')
      .eq('id', c.curso_id)
      .maybeSingle();
    esquemaId = data?.cert_esquema_id ?? null;
  } else if ((c as { webinar_id?: string | null }).webinar_id) {
    const { data } = await supabase
      .from('webinars')
      .select('cert_esquema_id')
      .eq('id', (c as { webinar_id: string }).webinar_id)
      .maybeSingle();
    esquemaId = data?.cert_esquema_id ?? null;
  }
  if (esquemaId) {
    const { data: e } = await supabase
      .from('certificado_esquemas')
      .select('*')
      .eq('id', esquemaId)
      .maybeSingle();
    const n = normalizarEsquema(e);
    if (n) return n;
  }
  const { data: def } = await supabase
    .from('certificado_esquemas')
    .select('*')
    .eq('es_default', true)
    // mig 0356: hay un default POR TIPO — sin este filtro, maybeSingle vería
    // 2 filas (diploma + constancia) y fallaría silenciosamente.
    .eq('tipo', 'certificado')
    .maybeSingle();
  return normalizarEsquema(def);
}

// ============================================================================
// DGG-41 (2026-06-02 · José Luis) · Celebración del cert
// ============================================================================
export interface CertCelebrarItem {
  cert_id: string;
  codigo: string;
  curso_id: string | null;
  webinar_id: string | null;
  origen: string; // 'curso' | 'evento'
  curso_titulo: string; // título del curso O del evento (COALESCE)
  emitido_at: string;
  link_verificacion: string;
  link_portal: string; // /portal/mis-cursos (curso) o /portal/eventos/:id (evento)
}

/**
 * Lista los certificados del alumno logueado que aún no fueron "celebrados"
 * (banner sin descartar / sin descargar). Para mostrar el banner premium en
 * PortalHome y en el detalle del trámite curso.
 */
export async function listCertsCelebrarCliente(): Promise<ApiResponse<CertCelebrarItem[]>> {
  // RPCs nuevas (mig 0184) — types se regeneran luego.
  const { data, error } = await supabase.rpc('cliente_certs_celebrar' as never);
  if (error) return fail('CERT_CELEBRAR_LIST', error.message, error);
  return ok(((data as unknown) ?? []) as CertCelebrarItem[]);
}

/**
 * Marca un cert como "celebración vista". Se llama al descargar o al cerrar
 * el banner explícitamente. Idempotente (no toca si ya estaba marcado).
 */
export async function marcarCelebracionVista(certId: string): Promise<ApiResponse<true>> {
  const { error } = await supabase.rpc(
    'cert_marcar_celebracion_vista' as never,
    { p_cert_id: certId } as never,
  );
  if (error) return fail('CERT_CELEB_MARCAR', error.message, error);
  return ok(true);
}

/**
 * Obtiene un certificado completo por id (para generar el PDF).
 */
export async function getCertCompleto(certId: string): Promise<ApiResponse<CertificadoRow>> {
  const { data, error } = await supabase
    .from('certificados')
    .select('*')
    .eq('id', certId)
    .single();
  if (error) return fail('CERT_GET', error.message, error);
  return ok(data as CertificadoRow);
}

// ============================================================================
// Etapa B (DGG-100) · Emisión de certificados de EVENTOS a todos los asistentes
// (clientes + prospectos). El renderer del PDF es 100% browser, así que la
// gerencia emite: 1) RPC crea las filas → cert_ids; 2) por cada cert, el browser
// renderiza el PDF (renderCertificadoPdfBlob), lo sube al bucket `certificados`,
// registra el path y 3) dispara el mail con el PDF adjunto (edge fn).
// ============================================================================

/** Crea las filas de cert para los asistentes (asistió=true) del evento. */
export async function emitirCertificadosEvento(
  webinarId: string,
): Promise<ApiResponse<string[]>> {
  const { data, error } = await supabase.rpc('emitir_certificados_evento' as never, {
    p_webinar_id: webinarId,
  } as never);
  if (error) return fail('CERT_EVENTO_EMITIR', error.message, error);
  return ok(((data as unknown) ?? []) as string[]);
}

/** Sube el PDF del cert al bucket privado `certificados` y devuelve el path. */
export async function uploadCertificadoPdf(
  certId: string,
  codigo: string,
  blob: Blob,
): Promise<ApiResponse<string>> {
  const { safeStorageKey } = await import('@/lib/storageKeys');
  const path = `${certId}/certificado-${safeStorageKey(codigo)}.pdf`;
  const up = await supabase.storage
    .from('certificados')
    .upload(path, blob, { upsert: true, contentType: 'application/pdf' });
  if (up.error) return fail('CERT_PDF_UPLOAD', up.error.message, up.error);
  return ok(path);
}

/** Registra el pdf_storage_path del cert (RPC staff, SECURITY DEFINER). */
export async function certificadoRegistrarPdf(
  certId: string,
  path: string,
): Promise<ApiResponse<true>> {
  const { error } = await supabase.rpc('certificado_registrar_pdf' as never, {
    p_cert_id: certId,
    p_path: path,
  } as never);
  if (error) return fail('CERT_PDF_REGISTRAR', error.message, error);
  return ok(true as const);
}

/** Dispara el envío del cert por email con el PDF adjunto (edge fn staff-only). */
export async function sendCertificadoEmail(certId: string): Promise<ApiResponse<true>> {
  const { data, error } = await supabase.functions.invoke('send-certificado-email', {
    body: { cert_id: certId },
  });
  if (error) return fail('CERT_EMAIL_SEND', error.message, error);
  const res = (data ?? {}) as { ok?: boolean; error?: string };
  if (!res.ok) return fail('CERT_EMAIL_SEND', res.error ?? 'No pudimos enviar el email', data);
  return ok(true as const);
}

// Certificados de un evento (para la grilla de asistencia de gerencia · B5).
// Devuelve un mapa por destinatario: key = profile_id o prospecto_id.
export async function listCertificadosPorEvento(
  webinarId: string,
): Promise<ApiResponse<CertificadoRow[]>> {
  const { data, error } = await supabase
    .from('certificados')
    .select('*')
    .eq('webinar_id', webinarId);
  if (error) return fail('CERT_EVENTO_LIST', error.message, error);
  return ok((data ?? []) as CertificadoRow[]);
}

// Certificado del CLIENTE logueado para un evento (para el botón de descarga de
// la ficha · B4). RLS deja ver sólo el propio (alumno_profile_id = auth.uid()).
export async function getCertClienteEvento(
  webinarId: string,
): Promise<ApiResponse<CertificadoRow | null>> {
  const { data, error } = await supabase
    .from('certificados')
    .select('*')
    .eq('webinar_id', webinarId)
    .order('emitido_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return fail('CERT_EVENTO_CLIENTE', error.message, error);
  return ok((data as CertificadoRow | null) ?? null);
}

/**
 * Resuelve el esquema cuando todavía no hay cert emitido (vista previa antes
 * de la emisión). Solo usa el curso → esquema o el default.
 */
export async function resolverEsquemaPorCurso(
  cursoId: string,
): Promise<EsquemaCertSnapshot | null> {
  const { data } = await supabase
    .from('cursos')
    .select('cert_esquema_id')
    .eq('id', cursoId)
    .maybeSingle();
  const esquemaId = data?.cert_esquema_id;
  if (esquemaId) {
    const { data: e } = await supabase
      .from('certificado_esquemas')
      .select('*')
      .eq('id', esquemaId)
      .maybeSingle();
    const n = normalizarEsquema(e);
    if (n) return n;
  }
  const { data: def } = await supabase
    .from('certificado_esquemas')
    .select('*')
    .eq('es_default', true)
    // mig 0356: hay un default POR TIPO — sin este filtro, maybeSingle vería
    // 2 filas (diploma + constancia) y fallaría silenciosamente.
    .eq('tipo', 'certificado')
    .maybeSingle();
  return normalizarEsquema(def);
}

// Certificado de una matrícula (o null si todavía no se emitió).
export async function getCertificadoMatricula(
  matriculaId: string,
): Promise<ApiResponse<CertificadoRow | null>> {
  const { data, error } = await supabase
    .from('certificados')
    .select('*')
    .eq('matricula_id', matriculaId)
    .maybeSingle();
  if (error) return fail('CERT_GET', error.message, error);
  return ok(data ?? null);
}

// Mapa matrícula → certificado, para la lista de gerencia (una sola query).
export async function listCertificadosPorCurso(
  cursoId: string,
): Promise<ApiResponse<Record<string, CertificadoRow>>> {
  const { data, error } = await supabase
    .from('certificados')
    .select('*')
    .eq('curso_id', cursoId);
  if (error) return fail('CERT_LIST', error.message, error);
  const acc: Record<string, CertificadoRow> = {};
  for (const c of data ?? []) {
    if (c.matricula_id) acc[c.matricula_id] = c;
  }
  return ok(acc);
}

// DGG-119 Chunk B: estado de pago de la matrícula.
export type EstadoPagoMatricula = 'adeudado' | 'pago_parcial' | 'pago_completo';
export const ESTADO_PAGO_LABEL: Record<EstadoPagoMatricula, string> = {
  adeudado: 'Adeudado',
  pago_parcial: 'Pago parcial',
  pago_completo: 'Pago completo',
};

export async function setEstadoPagoMatricula(
  matriculaId: string,
  estado: EstadoPagoMatricula,
): Promise<ApiResponse<null>> {
  const { error } = await supabase.rpc('matricula_set_estado_pago', {
    p_matricula_id: matriculaId,
    p_estado: estado,
  });
  if (error) return fail('MATRICULA_ESTADO_PAGO', error.message, error);
  return ok(null);
}

export interface CertRetenido {
  matricula_id: string;
  curso_id: string;
  curso_titulo: string;
  alumno_nombre: string | null;
  estado_pago: string;
  detectado_at: string;
}
export async function listCertsRetenidos(): Promise<ApiResponse<CertRetenido[]>> {
  const { data, error } = await supabase.rpc('curso_certs_retenidos');
  if (error) return fail('CERTS_RETENIDOS', error.message, error);
  return ok((data ?? []) as CertRetenido[]);
}

// DGG-119: mejor nota aprobada por matrícula, para la vista de gerencia.
// RLS de examen_intentos ya permite SELECT a staff — lectura pura, sin RPC.
export interface MejorNotaExamen {
  nota: number;
  terminado_at: string | null;
}
export async function listMejoresNotas(
  matriculaIds: string[],
): Promise<ApiResponse<Record<string, MejorNotaExamen>>> {
  if (matriculaIds.length === 0) return ok({});
  const { data, error } = await supabase
    .from('examen_intentos')
    .select('matricula_id, nota, terminado_at')
    .in('matricula_id', matriculaIds)
    .eq('aprobado', true)
    .not('nota', 'is', null);
  if (error) return fail('EXAMEN_NOTAS', error.message, error);
  const acc: Record<string, MejorNotaExamen> = {};
  for (const r of data ?? []) {
    const prev = acc[r.matricula_id];
    if (!prev || (r.nota ?? 0) > prev.nota) {
      acc[r.matricula_id] = { nota: r.nota ?? 0, terminado_at: r.terminado_at };
    }
  }
  return ok(acc);
}

// DGG-119: emails de LOGIN de los alumnos del curso (staff-only; auth.users
// es invisible para PostgREST, por eso RPC SECURITY DEFINER).
export async function listAlumnosEmails(
  cursoId: string,
): Promise<ApiResponse<Record<string, string>>> {
  const { data, error } = await supabase.rpc('curso_alumnos_emails', {
    p_curso_id: cursoId,
  });
  if (error) return fail('ALUMNOS_EMAILS', error.message, error);
  const acc: Record<string, string> = {};
  for (const r of (data ?? []) as { profile_id: string; email: string }[]) {
    acc[r.profile_id] = r.email;
  }
  return ok(acc);
}

// DGG-119: el alumno marca su primera descarga del certificado (best-effort:
// jamás bloquea la descarga — si falla, sólo se pierde la señal).
export async function marcarCertDescargadoAlumno(certId: string): Promise<void> {
  const { error } = await supabase.rpc('cert_marcar_descarga_alumno', {
    p_cert_id: certId,
  });
  if (error) console.warn('cert_marcar_descarga_alumno falló:', error.message);
}

// DGG-121 · Los certificados de CURSO propios del alumno, para la sección
// permanente "Mis certificados" (MisCursosPage). La RLS ya scopea por
// alumno_profile_id, e INDEPENDIENTE del estado de la matrícula y de la
// visibilidad del curso: el título sale del payload_snapshot (congelado al
// emitir), así el alumno con acceso vencido puede re-descargar su diploma.
export async function listMisCertificados(): Promise<ApiResponse<CertificadoRow[]>> {
  // Defensa en profundidad: además de la RLS, filtramos por el uid propio —
  // la policy de staff tiene SELECT amplio y esta lista es SIEMPRE personal
  // (si un staff llegara a montar la página, no debe ver certs ajenos).
  const { data: u } = await supabase.auth.getUser();
  const uid = u.user?.id;
  if (!uid) return ok([]);
  const { data, error } = await supabase
    .from('certificados')
    .select('*')
    .eq('alumno_profile_id', uid)
    .not('matricula_id', 'is', null)
    .is('revocado_at', null)
    .order('emitido_at', { ascending: false });
  if (error) return fail('MIS_CERTS', error.message, error);
  return ok((data ?? []) as CertificadoRow[]);
}

// Emisión manual desde gerencia (idempotente; el motor también la dispara).
export async function emitirCertificado(
  matriculaId: string,
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.rpc('emitir_certificado', {
    p_matricula_id: matriculaId,
  });
  if (error) return fail('CERT_EMITIR', error.message, error);
  return ok(data as string);
}

// DGG-152 · regenerar (sólo gerencia): pisa el snapshot del certificado con los
// datos actuales de la ficha (nombre corregido, nota, curso, esquema), sin
// cambiar código, hash ni fecha de emisión. Resuelve nombres mal cargados
// (empresa vs persona física, faltas de ortografía). El PDF se genera del
// snapshot → corrige descarga de gerencia, del alumno y verificación.
export async function regenerarCertificado(
  matriculaId: string,
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.rpc('regenerar_certificado', {
    p_matricula_id: matriculaId,
  });
  if (error) return fail('CERT_REGENERAR', error.message, error);
  return ok(data as string);
}

// DGG-279 · Registrar la ENTREGA de un certificado EXTERNO (lo emite un tercero,
// p.ej. GESTAR, no Gestión Global). Sube el PDF del diploma a gestor-uploads y
// llama a cert_externo_entregar(), que inserta la fila "externa" reusando TODO el
// circuito (banner EgresadosSinCert, 30 días de gracia, cierre automático del
// trámite) sin falsificar un certificado de marca GG. Staff-only (la RPC valida).
// fechaEntrega: ISO; default hoy. Para backfill se pasa la fecha real de entrega.
export async function certExternoEntregar(
  matriculaId: string,
  file: File,
  fechaEntrega?: string,
): Promise<ApiResponse<string>> {
  const { safeStorageKey } = await import('@/lib/storageKeys');
  const path = `cert-externo-${matriculaId}/${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}-${safeStorageKey(file.name)}`;
  const up = await supabase.storage
    .from('gestor-uploads')
    .upload(path, file, { upsert: false, contentType: file.type || undefined });
  if (up.error) return fail('CERT_EXT_UPLOAD', up.error.message, up.error);
  const { data: pub } = supabase.storage.from('gestor-uploads').getPublicUrl(path);
  const { data, error } = await supabase.rpc('cert_externo_entregar', {
    p_matricula_id: matriculaId,
    p_pdf_url: pub.publicUrl,
    p_fecha_entrega: fechaEntrega ?? new Date().toISOString(),
    // p_emisor omitido: la RPC lo resuelve de cursos.cert_entidad_externa.
  });
  if (error) return fail('CERT_EXT', error.message, error);
  return ok(data as string);
}

// DGG-279 · Pre-chequeo para la puerta del TRÁMITE: ¿este trámite de curso admite
// registrar un certificado externo (curso de entidad externa, sin cert todavía)?
export interface CertExternoPendiente {
  matricula_id: string;
  emisor: string;
  alumno_nombre: string | null;
}
export async function tramiteCertExternoPendiente(
  tramiteId: string,
): Promise<ApiResponse<CertExternoPendiente | null>> {
  const { data, error } = await supabase.rpc('tramite_cert_externo_pendiente', {
    p_tramite_id: tramiteId,
  });
  if (error) return fail('CERT_EXT_PEND', error.message, error);
  return ok((data as unknown as CertExternoPendiente | null) ?? null);
}

export interface VerificacionResultado {
  valido: boolean;
  estado: 'valido' | 'revocado' | 'no_encontrado';
  codigo?: string;
  alumno_nombre?: string;
  curso_titulo?: string;
  instructor_nombre?: string | null;
  nota_examen?: number | null;
  emitido_at?: string;
  revocado_motivo?: string | null;
  // DGG-279: si viene, el diploma lo emitió esta entidad externa (p.ej. GESTAR),
  // no Gestión Global → la página de verificación lo muestra con atribución honesta.
  emisor_externo?: string | null;
}

// Verificación pública (sin login). RPC SECURITY DEFINER ejecutable por anon.
export async function verificarCertificado(
  codigo: string,
): Promise<ApiResponse<VerificacionResultado>> {
  const { data, error } = await supabase.rpc('verificar_certificado', {
    p_codigo: codigo,
  });
  if (error) return fail('CERT_VERIFICAR', error.message, error);
  return ok(data as unknown as VerificacionResultado);
}

// URL pública de verificación. Prioridad: base configurada (VITE_PUBLIC_BASE_URL,
// p. ej. el dominio de producción gestionglobal.ar) → origin del browser →
// fallback al dominio de producción. Así el QR del PDF apunta SIEMPRE a una URL
// pública resoluble, aun cuando el certificado se descargue desde un preview de
// Vercel o un entorno local (DGG-13).
export function verificacionUrl(codigo: string): string {
  const configured =
    typeof import.meta !== 'undefined'
      ? (import.meta.env?.VITE_PUBLIC_BASE_URL as string | undefined)
      : undefined;
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : undefined;
  const base = (configured || origin || 'https://gestionglobal.ar').replace(
    /\/+$/,
    '',
  );
  return `${base}/verificar/${codigo}`;
}

// ============================================================================
// Helpers UI
// ============================================================================
export function youtubeIdFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtu.be')) {
      const id = u.pathname.replace(/^\//, '');
      return id || null;
    }
    if (u.hostname.includes('youtube.com')) {
      const v = u.searchParams.get('v');
      if (v) return v;
      // /embed/<id>
      const parts = u.pathname.split('/').filter(Boolean);
      const embedIdx = parts.findIndex((p) => p === 'embed' || p === 'shorts');
      if (embedIdx >= 0 && parts[embedIdx + 1]) return parts[embedIdx + 1] ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export function fmtMoneda(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  }).format(Number(n));
}

export function fmtFecha(s: string | null | undefined): string {
  if (!s) return '—';
  try {
    return new Date(s).toLocaleDateString('es-AR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return s;
  }
}

export function fmtFechaHora(s: string | null | undefined): string {
  if (!s) return '—';
  try {
    return new Date(s).toLocaleString('es-AR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return s;
  }
}

// ============================================================================
// L1 (mig 0140) · Imágenes + publicación
// ============================================================================

/**
 * ¿El recurso es visible para el alumno ahora mismo?
 * Mismas reglas que `public.is_visible_for_alumno(...)` en BD:
 *   - publicado=false ⇒ NO visible.
 *   - publicar_at en el futuro ⇒ NO visible.
 *   - despublicar_at en el pasado ⇒ NO visible.
 */
export function esVisibleAlumno(
  obj: {
    publicado?: boolean | null;
    publicar_at?: string | null;
    despublicar_at?: string | null;
  } | null | undefined,
): boolean {
  if (!obj) return false;
  if (obj.publicado === false) return false;
  const now = Date.now();
  if (obj.publicar_at && new Date(obj.publicar_at).getTime() > now) return false;
  if (obj.despublicar_at && new Date(obj.despublicar_at).getTime() <= now) return false;
  return true;
}

/**
 * DGG-115 · ¿El CURSO está finalizado? (despublicar_at pasado). Predicado
 * canónico: gana a "oculto" — un finalizado corta la matriculación de nuevos
 * aunque el tilde de visibilidad esté apagado. Espeja
 * `private.curso_estado_publicacion(...) = 'finalizado'` de la BD.
 */
export function cursoFinalizado(
  obj: { despublicar_at?: string | null } | null | undefined,
): boolean {
  return !!obj?.despublicar_at && new Date(obj.despublicar_at).getTime() <= Date.now();
}

/** DGG-116: true si el curso aún NO es visible para el alumno (estado BD
 *  'no_visible', i.e. el check "Visible" apagado). El matriculado ve la card
 *  de expectativa sin contenido. Finalizado NO cuenta: los matriculados
 *  conservan su vigencia individual (DGG-82). Espeja la precedencia de
 *  `private.curso_estado_publicacion` (3 estados). Nota: `publicar_at` (Fecha
 *  de inicio) ya NO retiene la visibilidad — el cron la tilda al llegar la
 *  fecha, y la gerencia puede anticiparla a mano; por eso acá sólo mira
 *  `activo`. */
export function cursoEnExpectativa(
  curso:
    | {
        activo?: boolean | null;
        despublicar_at?: string | null;
      }
    | null
    | undefined,
): boolean {
  if (!curso) return false;
  if (cursoFinalizado(curso)) return false;
  return !curso.activo;
}

/** Etiqueta corta del estado de publicación, útil en chips de gerencia.
 *  variant 'curso' (DGG-116, 3 estados): Publicado (check "Visible" puesto) ·
 *  No visible (check apagado, igualmente matriculable) · Finalizado (fecha de
 *  fin pasada, GANA a No visible). NO existe "Programado": `publicar_at` (Fecha
 *  de inicio) ya no retiene la visibilidad — sólo dispara el auto-tildado del
 *  check. El default (módulos/clases/bibliografía) conserva el modelo histórico
 *  con Borrador/Programado/Despublicado, donde publicar_at SÍ retiene. */
export function estadoPublicacion(
  obj: {
    publicado?: boolean | null;
    publicar_at?: string | null;
    despublicar_at?: string | null;
  } | null | undefined,
  variant?: 'curso',
): {
  tone: 'emerald' | 'slate' | 'amber' | 'rose';
  label: string;
} {
  const esCurso = variant === 'curso';
  if (!obj) return { tone: 'slate', label: esCurso ? 'No visible' : 'Borrador' };
  const now = Date.now();
  if (esCurso && cursoFinalizado(obj)) {
    return { tone: 'rose', label: 'Finalizado' };
  }
  if (obj.publicado === false) {
    return { tone: 'slate', label: esCurso ? 'No visible' : 'Borrador' };
  }
  // DGG-116: la rama "Programado" (publicar_at futuro) sólo aplica al default;
  // para un curso, tener el check "Visible" puesto es Publicado aunque la
  // fecha de inicio sea futura (la gerencia anticipó la visibilidad).
  if (!esCurso && obj.publicar_at && new Date(obj.publicar_at).getTime() > now) {
    return { tone: 'amber', label: 'Programado' };
  }
  if (obj.despublicar_at && new Date(obj.despublicar_at).getTime() <= now) {
    return { tone: 'rose', label: esCurso ? 'Finalizado' : 'Despublicado' };
  }
  return { tone: 'emerald', label: 'Publicado' };
}

export type CampusMediaScope =
  | 'curso-banner'
  | 'curso-instructor'
  | 'modulo-icono'
  | 'modulo-docente'
  | 'clase-instructor'
  | 'modulo-docente-cv'
  | 'biblio-archivo'
  | 'modulo-material'
  // F6 (DGG-63) · Webinars con esquema rico. Reusamos el bucket campus-media
  // (público, policy campus_media_write_staff path-agnóstica) para el banner
  // del webinar y las fotos del roster de docentes. R20: el upload pasa por
  // uploadCampusMedia → safeStorageKey.
  | 'webinar-banner'
  | 'webinar-docente'
  // Eventos (refinamientos Pablo · 0293): flyer vertical 1080×1350 al costado
  // del formulario + CV (PDF) del disertante para el banco reutilizable.
  | 'webinar-flyer'
  | 'webinar-disertante-cv'
  // F10 · docente del módulo sincrónico (foto + CV), patrón módulos DGG-50/51.
  | 'encuentro-docente'
  | 'encuentro-docente-cv'
  // DGG-81 · PDF del programa del curso (nodo "Programa" del campus).
  | 'curso-programa';

/**
 * Sube una imagen al bucket público `campus-media` y devuelve la URL pública.
 * Path determinístico: `{scope}/{ownerId}/{timestamp}-{filename}`.
 * Cada subida sobreescribe la anterior si tiene la misma key (upsert=true).
 */
export async function uploadCampusMedia(
  scope: CampusMediaScope,
  ownerId: string,
  file: File,
): Promise<ApiResponse<string>> {
  // E-GG-40 sweep · safeStorageKey normaliza NFKD y quita diacríticos
  const { safeStorageKey } = await import('@/lib/storageKeys');
  const path = `${scope}/${ownerId}/${Date.now()}-${safeStorageKey(file.name)}`;
  const up = await supabase.storage
    .from('campus-media')
    .upload(path, file, { upsert: true, contentType: file.type || undefined });
  if (up.error) return fail('CAMPUS_MEDIA_UPLOAD', up.error.message, up.error);
  const { data } = supabase.storage.from('campus-media').getPublicUrl(path);
  return ok(data.publicUrl);
}

/**
 * Borra una URL pública del bucket `campus-media`.
 * Convierte la URL pública en path interno y borra. Silencioso si no existe.
 */
export async function deleteCampusMedia(publicUrl: string | null | undefined): Promise<void> {
  if (!publicUrl) return;
  const marker = '/storage/v1/object/public/campus-media/';
  const idx = publicUrl.indexOf(marker);
  if (idx < 0) return;
  const path = publicUrl.slice(idx + marker.length);
  await supabase.storage.from('campus-media').remove([path]);
}

// ── DGG-112 · Banner "HOY tenés clase" (portal del alumno) ──────────────────
// La RPC alumno_encuentros_hoy devuelve los encuentros sincrónicos de HOY de
// módulos con asistencia obligatoria en los que el alumno (auth.uid) todavía
// no asistió a ninguna fecha alternativa, hasta que termine la clase.
export interface EncuentroHoy {
  encuentro_id: string;
  encuentro_titulo: string;
  modulo: string;
  curso_titulo: string;
  curso_slug: string | null;
  fecha_hora: string;
  duracion_min: number;
  plataforma: string;
  join_url: string | null;
}

export async function fetchAlumnoEncuentrosHoy(): Promise<ApiResponse<EncuentroHoy[]>> {
  const { data, error } = await supabase.rpc('alumno_encuentros_hoy');
  if (error) return fail('ALUMNO_ENCUENTROS_HOY', error.message, error);
  return ok((data ?? []) as EncuentroHoy[]);
}
