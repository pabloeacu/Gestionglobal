import { supabase } from '@/lib/supabase';
import { ok, fail, type ApiResponse } from '@/lib/errors';
import { normalizarAdjunto } from '@/lib/adjuntos';
import type { Database, Json } from '@/types/database';

// ============================================================================
// Tipos
// ============================================================================
export type TramiteRow = Database['public']['Tables']['tramites']['Row'];
export type TramiteComentarioRow =
  Database['public']['Tables']['tramite_comentarios']['Row'];
export type TramiteEventoRow =
  Database['public']['Tables']['tramite_eventos']['Row'];
export type TramiteAdjuntoRow =
  Database['public']['Tables']['tramite_adjuntos']['Row'];

export const TRAMITE_ESTADOS = [
  'abierto',
  'en_progreso',
  'esperando_cliente',
  'resuelto',
  'cerrado',
  'cancelado',
] as const;
export type TramiteEstado = (typeof TRAMITE_ESTADOS)[number];

export const TRAMITE_PRIORIDADES = ['baja', 'normal', 'alta', 'urgente'] as const;
export type TramitePrioridad = (typeof TRAMITE_PRIORIDADES)[number];

export const TRAMITE_CATEGORIAS = [
  'matricula',
  'dj',
  'consulta_juridica',
  'renovacion',
  'curso',
  'reclamo',
  'otro',
] as const;
export type TramiteCategoria = (typeof TRAMITE_CATEGORIAS)[number];

export const TRAMITE_ESTADO_LABEL: Record<TramiteEstado, string> = {
  abierto: 'Abierto',
  en_progreso: 'En progreso',
  esperando_cliente: 'Esperando cliente',
  resuelto: 'Resuelto',
  cerrado: 'Cerrado',
  cancelado: 'Cancelado',
};

export const TRAMITE_PRIORIDAD_LABEL: Record<TramitePrioridad, string> = {
  baja: 'Baja',
  normal: 'Normal',
  alta: 'Alta',
  urgente: 'Urgente',
};

// DGG-159 · servicios cuyo cierre (otorgamiento) dispara el asistente de
// vencimientos RPAC (renovación + DDJJ + curso desde la fecha de matriculación).
export const SERVICIOS_RPAC_MATRICULA = [
  'rpac_inscripcion',
  'rpac_inscripcion_juridica',
  'rpac_renovacion',
] as const;

export function esServicioRpacMatricula(codigo: string | null | undefined): boolean {
  return codigo != null && (SERVICIOS_RPAC_MATRICULA as readonly string[]).includes(codigo);
}

export const TRAMITE_CATEGORIA_LABEL: Record<TramiteCategoria, string> = {
  matricula: 'Matrícula',
  dj: 'DJ jurada',
  consulta_juridica: 'Consulta jurídica',
  renovacion: 'Renovación',
  curso: 'Curso',
  reclamo: 'Reclamo',
  otro: 'Otro',
};

// ============================================================================
// DGG-38 EXT (2026-06-02 · José Luis) · Catálogo de motivos de cierre por
// categoría de trámite. La RPC `tracking_cerrar` admite motivo libre (text)
// pero el frontend ofrece estos predeterminados como guía. Cada motivo tiene
// `satisfactorio` (resultado positivo o frustrado).
//
// DGG-158 (2026-09-09 · Pablo): el cierre NUNCA pide adjuntar un archivo. El
// certificado de curso lo genera la propia plataforma (tabla `certificados`,
// ligado al trámite); las constancias de inscripción/renovación/DDJJ las emite
// el Estado y se las manda directo al cliente — la gestoría no las sube. Por eso
// se eliminó el concepto `requiere_documento`/`tipo_documento` de este catálogo.
// ============================================================================
export interface MotivoCierreOpcion {
  value: string;          // texto persistido en tramites.motivo_cierre
  label: string;          // copy mostrado en UI
  satisfactorio: boolean; // true = resuelto OK; false = frustrado
  descripcion?: string;   // tooltip / hint en UI
}

const MOTIVOS_CURSO: MotivoCierreOpcion[] = [
  {
    value: 'Concluyó el curso',
    label: 'Concluyó el curso',
    satisfactorio: true,
    descripcion: 'El alumno aprobó. El certificado lo emite la plataforma.',
  },
  {
    value: 'Abandonó el curso',
    label: 'Abandonó el curso',
    satisfactorio: false,
    descripcion: 'El alumno dejó de cursar antes de finalizar.',
  },
  {
    value: 'Desaprobó',
    label: 'Desaprobó',
    satisfactorio: false,
    descripcion: 'El alumno no alcanzó las condiciones para aprobar.',
  },
  {
    value: 'Se arrepintió o se equivocó en la solicitud',
    label: 'Se arrepintió o se equivocó en la solicitud',
    satisfactorio: false,
  },
];

const MOTIVOS_MATRICULA: MotivoCierreOpcion[] = [
  {
    value: 'Matrícula otorgada',
    label: 'Matrícula otorgada',
    satisfactorio: true,
    descripcion: 'El organismo otorgó la matrícula.',
  },
  {
    value: 'Matrícula rechazada',
    label: 'Matrícula rechazada',
    satisfactorio: false,
  },
  {
    value: 'Abandono del trámite',
    label: 'Abandono del trámite',
    satisfactorio: false,
  },
];

const MOTIVOS_RENOVACION: MotivoCierreOpcion[] = [
  {
    value: 'Renovación otorgada',
    label: 'Renovación otorgada',
    satisfactorio: true,
    descripcion: 'El organismo aprobó la renovación de la matrícula.',
  },
  {
    value: 'Renovación rechazada',
    label: 'Renovación rechazada',
    satisfactorio: false,
  },
  {
    value: 'Abandono del trámite',
    label: 'Abandono del trámite',
    satisfactorio: false,
  },
];

const MOTIVOS_DJ: MotivoCierreOpcion[] = [
  {
    value: 'DDJJ presentada',
    label: 'DDJJ presentada',
    satisfactorio: true,
    descripcion: 'La declaración jurada quedó presentada ante el organismo.',
  },
  {
    value: 'DDJJ rechazada',
    label: 'DDJJ rechazada',
    satisfactorio: false,
  },
  {
    value: 'Abandono del trámite',
    label: 'Abandono del trámite',
    satisfactorio: false,
  },
];

const MOTIVOS_GENERICOS: MotivoCierreOpcion[] = [
  {
    value: 'Satisfactorio',
    label: 'Satisfactorio',
    satisfactorio: true,
    descripcion: 'Trámite resuelto con el resultado esperado.',
  },
  {
    value: 'Sin éxito',
    label: 'Sin éxito',
    satisfactorio: false,
    descripcion: 'No se obtuvo el resultado esperado.',
  },
  {
    value: 'Abandono del trámite',
    label: 'Abandono del trámite',
    satisfactorio: false,
  },
];

export const MOTIVOS_CIERRE_POR_CATEGORIA: Record<TramiteCategoria, MotivoCierreOpcion[]> = {
  curso: MOTIVOS_CURSO,
  matricula: MOTIVOS_MATRICULA,
  renovacion: MOTIVOS_RENOVACION,
  dj: MOTIVOS_DJ,
  consulta_juridica: MOTIVOS_GENERICOS,
  reclamo: MOTIVOS_GENERICOS,
  otro: MOTIVOS_GENERICOS,
};

// El siguiente estado natural cuando hacés "Avanzar" desde la kanban / la card.
export const NEXT_ESTADO: Record<TramiteEstado, TramiteEstado | null> = {
  abierto: 'en_progreso',
  en_progreso: 'esperando_cliente',
  esperando_cliente: 'resuelto',
  resuelto: 'cerrado',
  cerrado: null,
  cancelado: null,
};

// DGG-44 · Orden canónico de la pipeline para detectar AVANCES (forward).
// `cancelado` = -1 → mover a/desde cancelado no es "avanzar".
export const ESTADO_ORDEN: Record<TramiteEstado, number> = {
  abierto: 0,
  en_progreso: 1,
  esperando_cliente: 2,
  resuelto: 3,
  cerrado: 4,
  cancelado: -1,
};

// DGG-44 · ¿El cambio `from → to` avanza la gestión hacia el cierre?
// Sólo los avances disparan el gate de cobranza (no las regresiones ni
// los movimientos a/desde cancelado).
export function esAvanceTramite(
  from: TramiteEstado,
  to: TramiteEstado,
): boolean {
  const a = ESTADO_ORDEN[from];
  const b = ESTADO_ORDEN[to];
  return a >= 0 && b >= 0 && b > a;
}

// ============================================================================
// List + filtros (gerencia)
// ============================================================================
export interface TramiteListItem extends TramiteRow {
  administracion_nombre: string | null;
  consorcio_nombre: string | null;
  asignado_nombre: string | null;
  // F8 (DGG-64) · nombre del servicio del catálogo (para el multiselect de
  // filtros). Null si el trámite no tiene servicio vinculado.
  servicio_nombre: string | null;
  // DGG-159 · código del servicio: para rutear el cierre de inscripción/renovación
  // RPAC al asistente de vencimientos RPAC también desde kanban/lista (paridad).
  servicio_codigo: string | null;
  // DGG-142 E3 · vigencia del servicio en meses: pre-llena la fecha sugerida del
  // ProgramarVencimientoModal al cerrar desde kanban/lista. Null = sin vigencia
  // catalogada (el modal usa su default de 365 días).
  servicio_vigencia_meses: number | null;
  // DGG-44 · computed column (Postgrest). TRUE si el trámite tiene un
  // comprobante con costo (total>0) e impago (saldo>0). Señal del gate de
  // cobranza al avanzar en el kanban. Sólo lo solicita listTramites.
  cobro_pendiente: boolean;
  // DGG-88 · computed column (Postgrest). Diferencia el MOTIVO del cobro pendiente
  // para el copy del gate: 'parcial' (hay pago a cuenta, queda saldo) vs
  // 'sin_cobranza' (impago, sin ningún pago). NULL si no hay saldo pendiente.
  cobro_estado: 'parcial' | 'sin_cobranza' | null;
  // DGG-55 · computed column (Postgrest). TRUE si el trámite no es terminal y NO
  // tiene comprobante no-anulado vinculado (capta DDJJ + huecos). Chip + filtro.
  comprobante_pendiente: boolean;
  // DGG-89 · computed column (Postgrest). TRUE si hay otro trámite no-cancelado del
  // mismo servicio+período+solicitante (email) → probable reenvío. Sólo badge.
  posible_duplicado: boolean;
  // DGG-167 (JL) · TRUE si ESTE trámite tiene un comprobante con saldo pendiente
  // (cobro_pendiente, la MISMA métrica que el gate de cierre). Antes era per-CLIENTE
  // (deuda neta, E-GG-116), lo que "contaminaba" trámites pagos de un cliente moroso;
  // el moroso por cliente vive en la lista de Clientes/ficha. DGG-173/mig 0487: la
  // deuda de curso YA se representa como saldo de su comprobante (SSOT) — ya no hay una
  // rama aparte por `curso_matriculas.estado_pago`. Computed column `tramite_tiene_deuda`.
  tiene_deuda: boolean;
}

// DGG-95 · Forma mínima que `useAvanzarTramite` necesita para mover/cancelar un
// trámite. Así el detail (TramiteDetail) puede rutear su Select de Estado por el
// mismo hook que el kanban/lista, sin fingir un TramiteListItem completo. Cierra el
// GAP R15: el detail era una 4ª vía de cambio de estado que saltaba la cascada.
export interface MovableTramite {
  id: string;
  estado: string; // TramiteEstado en la práctica; string por paridad con TramiteListItem/Row
  codigo: string;
  cobro_estado?: 'parcial' | 'sin_cobranza' | null;
  cobro_pendiente?: boolean | null;
}

export interface ListTramitesParams {
  search?: string;
  estado?: TramiteEstado | 'todos';
  estados?: TramiteEstado[];  // para kanban (varios estados)
  categoria?: TramiteCategoria | 'todos';
  prioridad?: TramitePrioridad | 'todos';
  administracionId?: string;
  // DGG-33 (2026-06-02): se eliminó `asignadoA`. Gestión Global no tiene
  // asignaciones individuales — todos los gerentes ven todo. Mantenemos el
  // JOIN `asignado` por compatibilidad con trámites históricos importados
  // pero ningún caller debe filtrar por persona.
  limit?: number;
  offset?: number;
}

// E-GG-326 · El generador nuevo (supabase CLI 3.5.0) emite las *computed columns*
// de PostgREST (cobro_pendiente, cobro_estado, comprobante_pendiente,
// posible_duplicado, tramite_tiene_deuda) dentro de `tramites.Row` como
// requeridas (`string|null` / `boolean|null`). Acá las re-declaramos OPCIONALES
// porque sólo vienen en el SELECT de listTramites; las omitimos de la base para
// que la re-declaración opcional no choque (TS2430 opcional-vs-requerida).
interface RawListRow
  extends Omit<
    TramiteRow,
    | 'cobro_pendiente'
    | 'cobro_estado'
    | 'comprobante_pendiente'
    | 'posible_duplicado'
    | 'tramite_tiene_deuda'
  > {
  administraciones: { id: string; nombre: string } | null;
  consorcios: { id: string; nombre: string } | null;
  asignado: { id: string; full_name: string | null } | null;
  servicios?: { id: string; nombre: string; codigo?: string | null; vigencia_meses?: number | null } | null; // F8 · sólo en listTramites
  cobro_pendiente?: boolean | null; // DGG-44 · sólo presente en listTramites
  cobro_estado?: 'parcial' | 'sin_cobranza' | null; // DGG-88 · idem
  comprobante_pendiente?: boolean | null; // DGG-55 · idem
  posible_duplicado?: boolean | null; // DGG-89 · idem
  tramite_tiene_deuda?: boolean | null; // DGG-167 · deuda POR TRÁMITE (computed column)
}

function mapRaw(r: RawListRow): TramiteListItem {
  return {
    ...(r as TramiteRow),
    administracion_nombre: r.administraciones?.nombre ?? null,
    consorcio_nombre: r.consorcios?.nombre ?? null,
    asignado_nombre: r.asignado?.full_name ?? null,
    servicio_nombre: r.servicios?.nombre ?? null,
    servicio_codigo: r.servicios?.codigo ?? null,
    servicio_vigencia_meses: r.servicios?.vigencia_meses ?? null,
    cobro_pendiente: r.cobro_pendiente ?? false,
    cobro_estado: r.cobro_estado ?? null,
    comprobante_pendiente: r.comprobante_pendiente ?? false,
    posible_duplicado: r.posible_duplicado ?? false,
    tiene_deuda: r.tramite_tiene_deuda ?? false, // DGG-167 · deuda POR TRÁMITE (computed column)
  };
}

export async function listTramites(
  params: ListTramitesParams = {},
): Promise<ApiResponse<{ rows: TramiteListItem[]; total: number }>> {
  const limit = params.limit ?? 200;
  const offset = params.offset ?? 0;

  let q = supabase
    .from('tramites')
    .select(
      `*,
       cobro_pendiente,
       cobro_estado,
       comprobante_pendiente,
       posible_duplicado,
       tramite_tiene_deuda,
       administraciones(id,nombre),
       consorcios(id,nombre),
       servicios(id,nombre,codigo,vigencia_meses),
       asignado:profiles!tramites_asignado_a_fkey(id,full_name)`,
      { count: 'exact' },
    )
    .order('ultima_actividad_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (params.estado && params.estado !== 'todos') {
    q = q.eq('estado', params.estado);
  }
  if (params.estados && params.estados.length > 0) {
    q = q.in('estado', params.estados);
  }
  if (params.categoria && params.categoria !== 'todos') {
    q = q.eq('categoria', params.categoria);
  }
  if (params.prioridad && params.prioridad !== 'todos') {
    q = q.eq('prioridad', params.prioridad);
  }
  if (params.administracionId) {
    q = q.eq('administracion_id', params.administracionId);
  }
  // DGG-33: removido filtro por asignado_a (ver ListTramitesParams).
  if (params.search && params.search.trim().length > 0) {
    const s = params.search.trim();
    q = q.or(
      `titulo.ilike.%${s}%,codigo.ilike.%${s}%,solicitante_nombre.ilike.%${s}%,solicitante_email.ilike.%${s}%`,
    );
  }

  const { data, error, count } = await q;
  if (error) return fail('TRAMITES_LIST', error.message, error);
  const rows = (data as unknown as RawListRow[] | null)?.map(mapRaw) ?? [];

  // DGG-167 · el chip "Con Deuda" ahora es POR TRÁMITE (computed column
  // `tramite_tiene_deuda`, resuelto en el mismo SELECT). Se eliminó la llamada
  // batched a `administraciones_con_deuda` (deuda neta por CLIENTE, E-GG-116): un
  // trámite pago de un cliente moroso ya no muestra el chip. El indicador de moroso
  // por cliente sigue en la lista de Clientes/ficha.

  return ok({ rows, total: count ?? 0 });
}

// DGG-89 · Detección de inscripción duplicada (reenvío del formulario). Busca un
// trámite NO cancelado del mismo servicio + período + solicitante (por email,
// case-insensitive). Lo usa el wizard de activación para AVISAR antes de abrir un
// 2º trámite. Sólo lectura; identidad alineada con el computed field
// `posible_duplicado` (mig 0257) que alimenta el badge de la lista.
export async function buscarTramiteDuplicado(params: {
  servicioId: string | null | undefined;
  periodo: string | null | undefined;
  email: string | null | undefined;
}): Promise<ApiResponse<{ codigo: string; estado: TramiteEstado } | null>> {
  if (!params.servicioId || !params.periodo || !params.email) return ok(null);
  const { data, error } = await supabase
    .from('tramites')
    .select('codigo, estado')
    .eq('servicio_id', params.servicioId)
    .eq('periodo', params.periodo)
    .ilike('solicitante_email', params.email)
    .neq('estado', 'cancelado')
    .order('created_at', { ascending: true })
    .limit(1);
  if (error) return fail('TRAMITE_DUP', error.message, error);
  const row = (data as Array<{ codigo: string; estado: TramiteEstado }> | null)?.[0];
  return ok(row ? { codigo: row.codigo, estado: row.estado } : null);
}

// ============================================================================
// Mis trámites (portal del administrador)
// ============================================================================
export async function listMisTramites(): Promise<ApiResponse<TramiteListItem[]>> {
  const { data, error } = await supabase
    .from('tramites')
    .select(
      `*,
       administraciones(id,nombre),
       consorcios(id,nombre),
       asignado:profiles!tramites_asignado_a_fkey(id,full_name)`,
    )
    .order('ultima_actividad_at', { ascending: false });
  if (error) return fail('TRAMITES_MIS', error.message, error);
  return ok(
    (data as unknown as RawListRow[] | null)?.map(mapRaw) ?? [],
  );
}

// ============================================================================
// Detalle de un trámite (con relaciones)
// ============================================================================
export interface TramiteDetail extends TramiteRow {
  // DGG-95 · computed columns (PostgREST) — el detail las necesita para gatear el
  // cambio de estado (cerrar impago / cancelar con comprobante) igual que la lista.
  cobro_pendiente: boolean;
  cobro_estado: 'parcial' | 'sin_cobranza' | null;
  administracion: { id: string; nombre: string } | null;
  consorcio: { id: string; nombre: string } | null;
  comprobante: {
    id: string;
    tipo: string;
    punto_venta: number;
    numero: number | null;
    total: number;
  } | null;
  submission: {
    id: string;
    formulario_id: string;
    datos: Json;
    created_at: string;
  } | null;
  asignado: { id: string; full_name: string | null; avatar_url: string | null } | null;
  creador: { id: string; full_name: string | null } | null;
  resolutor: { id: string; full_name: string | null } | null;
  comentarios: TramiteComentarioRow[];
  eventos: TramiteEventoRow[];
  adjuntos: TramiteAdjuntoRow[];
}

/**
 * @deprecated PATH MUERTO (DGG-280 / OBS JL #4-#5). Lee de `tramite_adjuntos`, una
 * tabla HUÉRFANA que ninguna superficie viva consume — el detalle vivo es
 * `TrackingDetailPage`, que lee `tracking_lineas.archivos_urls` + `tramite_docs_cliente`
 * (ver `getTracking`). La página legacy `TramiteDetailPage` fue archivada (E-GG-01).
 * No usar en código nuevo. Pendiente de baja total (código + tabla + bucket) en un
 * chunk de limpieza dedicado.
 */
export async function getTramite(id: string): Promise<ApiResponse<TramiteDetail>> {
  const { data: t, error: e1 } = await supabase
    .from('tramites')
    .select(
      `*,
       cobro_pendiente,
       cobro_estado,
       administracion:administraciones(id,nombre),
       consorcio:consorcios(id,nombre),
       comprobante:comprobantes!tramites_comprobante_id_fkey(id,tipo,punto_venta,numero,total),
       submission:formulario_submissions(id,formulario_id,datos,created_at),
       asignado:profiles!tramites_asignado_a_fkey(id,full_name,avatar_url),
       creador:profiles!tramites_created_by_fkey(id,full_name),
       resolutor:profiles!tramites_resuelto_por_fkey(id,full_name)`,
    )
    .eq('id', id)
    .single();
  if (e1) return fail('TRAMITE_GET', e1.message, e1);

  const [coms, evs, adjs] = await Promise.all([
    supabase
      .from('tramite_comentarios')
      .select('*')
      .eq('tramite_id', id)
      .order('created_at', { ascending: true }),
    supabase
      .from('tramite_eventos')
      .select('*')
      .eq('tramite_id', id)
      .order('created_at', { ascending: false }),
    supabase
      .from('tramite_adjuntos')
      .select('*')
      .eq('tramite_id', id)
      .order('uploaded_at', { ascending: false }),
  ]);

  if (coms.error) return fail('TRAMITE_COMS', coms.error.message, coms.error);
  if (evs.error) return fail('TRAMITE_EVS', evs.error.message, evs.error);
  if (adjs.error) return fail('TRAMITE_ADJ', adjs.error.message, adjs.error);

  return ok({
    ...(t as unknown as TramiteRow & {
      cobro_pendiente: boolean;
      cobro_estado: TramiteDetail['cobro_estado'];
      administracion: TramiteDetail['administracion'];
      consorcio: TramiteDetail['consorcio'];
      comprobante: TramiteDetail['comprobante'];
      submission: TramiteDetail['submission'];
      asignado: TramiteDetail['asignado'];
      creador: TramiteDetail['creador'];
      resolutor: TramiteDetail['resolutor'];
    }),
    comentarios: coms.data ?? [],
    eventos: evs.data ?? [],
    adjuntos: adjs.data ?? [],
  });
}

// ============================================================================
// CREATE / UPDATE
// ============================================================================
export interface CreateTramiteInput {
  titulo: string;
  descripcion?: string | null;
  categoria: TramiteCategoria;
  prioridad?: TramitePrioridad;
  administracion_id?: string | null;
  consorcio_id?: string | null;
  comprobante_id?: string | null;
  // DGG-33: removido `asignado_a` (sin asignaciones individuales). Insert
  // queda con asignado_a NULL por default de Postgres.
  vence_at?: string | null;
  solicitante_nombre?: string | null;
  solicitante_email?: string | null;
  solicitante_telefono?: string | null;
}

export async function createTramite(
  input: CreateTramiteInput,
): Promise<ApiResponse<TramiteRow>> {
  const { data: auth } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('tramites')
    .insert({
      titulo: input.titulo,
      descripcion: input.descripcion ?? null,
      categoria: input.categoria,
      prioridad: input.prioridad ?? 'normal',
      administracion_id: input.administracion_id ?? null,
      consorcio_id: input.consorcio_id ?? null,
      comprobante_id: input.comprobante_id ?? null,
      vence_at: input.vence_at ?? null,
      solicitante_nombre: input.solicitante_nombre ?? null,
      solicitante_email: input.solicitante_email ?? null,
      solicitante_telefono: input.solicitante_telefono ?? null,
      created_by: auth.user?.id ?? null,
      // codigo es generado por trigger; lo pasamos vacío para que el trigger lo
      // complete (el campo es NOT NULL pero el trigger lo setea BEFORE INSERT).
      codigo: '',
    })
    .select()
    .single();
  if (error) return fail('TRAMITE_CREATE', error.message, error);
  return ok(data);
}

export type UpdateTramitePatch = Partial<{
  titulo: string;
  descripcion: string | null;
  categoria: TramiteCategoria;
  prioridad: TramitePrioridad;
  estado: TramiteEstado;
  administracion_id: string | null;
  consorcio_id: string | null;
  comprobante_id: string | null;
  // DGG-33: removido asignado_a.
  vence_at: string | null;
  // E-GG-139 (decisión Pablo: advertir, no limitar) · permite cerrar un arancelado
  // sin comprobante como cierre NO satisfactorio ("cerrado sin cobrar") cuando el
  // gerente lo confirma tras la advertencia. Sin esto, el gate de BD lo frena.
  cierre_satisfactorio: boolean | null;
  // DEEP-1: datos del solicitante editables post-alta (drawer
  // TrackingMetadataDrawer). Antes solo se podían setear en createTramite.
  solicitante_nombre: string | null;
  solicitante_email: string | null;
  solicitante_telefono: string | null;
}>;

// DGG-34 R4 sweep · lectura puntual del administracion_id de un trámite
// (WizardActivacion la usa post-alta para decidir si dispara email de
// bienvenida al cliente). Evita traer el detalle completo.
export async function getTramiteAdministracionId(
  id: string,
): Promise<ApiResponse<string | null>> {
  const { data, error } = await supabase
    .from('tramites')
    .select('administracion_id')
    .eq('id', id)
    .maybeSingle();
  if (error) return fail('TRAMITE_GET_ADMIN_ID', error.message, error);
  return ok(data?.administracion_id ?? null);
}

export async function updateTramite(
  id: string,
  patch: UpdateTramitePatch,
): Promise<ApiResponse<TramiteRow>> {
  const { data, error } = await supabase
    .from('tramites')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('TRAMITE_UPDATE', error.message, error);
  return ok(data);
}

// ============================================================================
// DGG-95 (reporte JL 2026-07-02) · Cancelar trámite con cascada a cta cte.
// Cancelar un trámite era un UPDATE pelado que NO tocaba el comprobante → al
// cliente le quedaba deuda en vez de saldo a favor. La RPC `tramite_cancelar`
// (SECURITY DEFINER) anula atómicamente el/los comprobante(s) vinculados NO
// fiscales (lo pagado queda como saldo a favor imputable — JL-3) y OMITE los
// fiscales con CAE (requieren nota de crédito). `tramite_cobro_resumen` alimenta
// el diálogo (¿cuánto se pagó?, ¿hay CAE?) antes de decidir.
// ============================================================================
export interface TramiteCancelarResult {
  ok: boolean;
  anulados: string[];
  omitidos_cae: string[];
  saldo_a_favor: number;
}
export async function tramiteCancelar(
  tramiteId: string,
  anularComprobante: boolean,
  motivo?: string,
): Promise<ApiResponse<TramiteCancelarResult>> {
  const { data, error } = await supabase.rpc('tramite_cancelar', {
    p_tramite_id: tramiteId,
    p_anular_comprobante: anularComprobante,
    p_motivo: motivo,
  });
  if (error) return fail('TRAMITE_CANCELAR', error.message, error);
  const d = (data ?? {}) as Partial<TramiteCancelarResult>;
  return ok({
    ok: d.ok ?? true,
    anulados: d.anulados ?? [],
    omitidos_cae: d.omitidos_cae ?? [],
    saldo_a_favor: Number(d.saldo_a_favor ?? 0),
  });
}

export interface TramiteCobroResumen {
  tiene_comprobante: boolean;
  tiene_anulable: boolean;
  tiene_cae: boolean;
  /** DGG-275 F3: cantidad de comprobantes del trámite (lote DDJJ puede ser N). */
  cantidad: number;
  cantidad_anulable: number;
  pagado_anulable: number;
  saldo_pendiente: number;
}

// DGG-95 (pedido Pablo) · Info para las 2 ofertas OPT-IN tras cancelar un trámite:
// (B) avisar al cliente por mail · (A) retirar al alumno de la matrícula. No hay link
// estructural trámite→matrícula → se resuelven las matrículas ACTIVAS del alumno por su
// email (el confirm del front muestra alumno+curso para que gerencia valide).
export interface MatriculaCandidata {
  matricula_id: string;
  curso_id: string;
  curso_nombre: string;
  alumno_nombre: string | null;
}
export interface PostCancelacionInfo {
  solicitante_email: string | null;
  solicitante_nombre: string | null;
  matriculas: MatriculaCandidata[];
}
export async function tramitePostCancelacionInfo(
  tramiteId: string,
): Promise<ApiResponse<PostCancelacionInfo>> {
  const { data, error } = await supabase.rpc('tramite_post_cancelacion_info', {
    p_tramite_id: tramiteId,
  });
  if (error) return fail('TRAMITE_POST_CANCEL_INFO', error.message, error);
  const d = (data ?? {}) as Partial<PostCancelacionInfo>;
  return ok({
    solicitante_email: d.solicitante_email ?? null,
    solicitante_nombre: d.solicitante_nombre ?? null,
    matriculas: d.matriculas ?? [],
  });
}
export async function tramiteAvisarCancelacion(
  tramiteId: string,
): Promise<ApiResponse<{ ok: boolean; email: string }>> {
  const { data, error } = await supabase.rpc('tramite_avisar_cancelacion', {
    p_tramite_id: tramiteId,
  });
  if (error) return fail('TRAMITE_AVISAR_CANCEL', error.message, error);
  const d = (data ?? {}) as { ok?: boolean; email?: string };
  return ok({ ok: d.ok ?? true, email: d.email ?? '' });
}
export async function tramiteCobroResumen(
  tramiteId: string,
): Promise<ApiResponse<TramiteCobroResumen>> {
  const { data, error } = await supabase.rpc('tramite_cobro_resumen', {
    p_tramite_id: tramiteId,
  });
  if (error) return fail('TRAMITE_COBRO_RESUMEN', error.message, error);
  const d = (data ?? {}) as Partial<TramiteCobroResumen>;
  return ok({
    tiene_comprobante: d.tiene_comprobante ?? false,
    tiene_anulable: d.tiene_anulable ?? false,
    tiene_cae: d.tiene_cae ?? false,
    cantidad: Number(d.cantidad ?? 0),
    cantidad_anulable: Number(d.cantidad_anulable ?? 0),
    pagado_anulable: Number(d.pagado_anulable ?? 0),
    saldo_pendiente: Number(d.saldo_pendiente ?? 0),
  });
}

// ============================================================================
// Comentarios
// ============================================================================
export async function addComentario(
  tramite_id: string,
  contenido: string,
  visible_para: 'cliente' | 'staff' | 'todos' = 'todos',
): Promise<ApiResponse<TramiteComentarioRow>> {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return fail('NO_SESSION', 'Sin sesión activa');

  // Obtenemos role + nombre para snapshot
  const { data: profile, error: pErr } = await supabase
    .from('profiles')
    .select('role, full_name')
    .eq('id', auth.user.id)
    .single();
  if (pErr) return fail('PROFILE_LOAD', pErr.message, pErr);

  const autor_role = (profile?.role ?? 'sistema') as
    | 'gerente'
    | 'operador'
    | 'administrador'
    | 'sistema';

  // Si es administrador, RLS exige visible_para='todos'
  const effective_visible: 'cliente' | 'staff' | 'todos' =
    autor_role === 'administrador' ? 'todos' : visible_para;

  const { data, error } = await supabase
    .from('tramite_comentarios')
    .insert({
      tramite_id,
      contenido,
      visible_para: effective_visible,
      autor_id: auth.user.id,
      autor_nombre: profile?.full_name ?? auth.user.email ?? 'Usuario',
      autor_role,
    })
    .select()
    .single();
  if (error) return fail('COM_INSERT', error.message, error);
  return ok(data);
}

// ============================================================================
// Adjuntos
// ============================================================================
/**
 * @deprecated PATH MUERTO (DGG-280 / OBS JL #4-#5). Sube a `tramite_adjuntos`
 * (bucket `tramite-adjuntos`), que NINGUNA superficie viva lee → los archivos
 * quedaban invisibles en el trámite (regresión R15/E-GG-35). Para adjuntar al
 * trámite usar `subirAdjuntoTracking` + `agregarLinea` (gestor-uploads →
 * `tracking_lineas.archivos_urls`), que es lo que muestra la pestaña Documentación.
 * Sin llamadores desde el fix del wizard DDJJ. Pendiente de baja total.
 */
export async function subirAdjunto(
  tramite_id: string,
  file: File,
): Promise<ApiResponse<TramiteAdjuntoRow>> {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return fail('NO_SESSION', 'Sin sesión activa');

  // E-GG-40 sweep
  const { safeStorageKey } = await import('@/lib/storageKeys');
  const storage_path = `${tramite_id}/${Date.now()}_${safeStorageKey(file.name)}`;

  // E-GG-171: re-tipar el cuerpo — el bucket valida el type del File, no la
  // opción contentType (storage-js la ignora con Blob).
  const cuerpo = normalizarAdjunto(file);
  const upload = await supabase.storage
    .from('tramite-adjuntos')
    .upload(storage_path, cuerpo, {
      cacheControl: '3600',
      upsert: false,
    });
  if (upload.error) return fail('UPLOAD', upload.error.message, upload.error);

  const { data, error } = await supabase
    .from('tramite_adjuntos')
    .insert({
      tramite_id,
      storage_path,
      filename_original: file.name,
      mime_type: cuerpo.type || null,
      size_bytes: file.size,
      subido_por: auth.user.id,
    })
    .select()
    .single();
  if (error) {
    // best-effort: limpiar el blob que quedó huérfano
    await supabase.storage.from('tramite-adjuntos').remove([storage_path]);
    return fail('ADJ_INSERT', error.message, error);
  }
  return ok(data);
}

export async function urlFirmadaAdjunto(
  storage_path: string,
  segundos = 600,
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.storage
    .from('tramite-adjuntos')
    .createSignedUrl(storage_path, segundos);
  if (error) return fail('SIGN_URL', error.message, error);
  return ok(data.signedUrl);
}

// DGG-158 (2026-09-09) · Se eliminó `subirDocumentoFinalTramite`: el cierre ya
// no adjunta ningún archivo (el certificado de curso lo emite la plataforma y
// las constancias RPAC las manda el Estado directo al cliente). El bucket
// `tramite-documento-final` se conserva para leer los documentos de trámites
// cerrados ANTES de este cambio (se muestran en la ficha vía storageUrls).

export async function eliminarAdjunto(
  adjunto: TramiteAdjuntoRow,
): Promise<ApiResponse<true>> {
  const { error: e1 } = await supabase
    .from('tramite_adjuntos')
    .delete()
    .eq('id', adjunto.id);
  if (e1) return fail('ADJ_DELETE', e1.message, e1);

  // best-effort: borrar el blob
  await supabase.storage
    .from('tramite-adjuntos')
    .remove([adjunto.storage_path]);
  return ok(true);
}

// ============================================================================
// RPC: crear trámite desde submission
// ============================================================================
export async function crearTramiteDesdeSubmission(
  submission_id: string,
  categoria: TramiteCategoria,
  asignado_a?: string | null,
  titulo?: string | null,
  prioridad: TramitePrioridad = 'normal',
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.rpc('crear_tramite_desde_submission', {
    p_submission_id: submission_id,
    p_categoria: categoria,
    p_asignado_a: asignado_a ?? undefined,
    p_titulo: titulo ?? undefined,
    p_prioridad: prioridad,
  });
  if (error) return fail('RPC_DESDE_SUB', error.message, error);
  return ok(data as string);
}

// ============================================================================
// Incrementar vistas (analytics light)
// ============================================================================
export async function incrementarVistas(id: string): Promise<ApiResponse<true>> {
  const { error } = await supabase.rpc('tramite_incrementar_vistas', {
    p_tramite_id: id,
  });
  if (error) return fail('VIEWS', error.message, error);
  return ok(true);
}

// ============================================================================
// Helpers de UI
// ============================================================================
export interface SlaInfo {
  diasRestantes: number | null;  // null si no hay vence_at
  vencido: boolean;
  diasAbierto: number;
  // E-GG-221: resuelto/cerrado/cancelado → el objetivo SLA ya no aplica; se
  // muestra/ordena por antigüedad, no por un contador de días restantes.
  terminal: boolean;
}

export function computeSla(t: TramiteRow): SlaInfo {
  const now = Date.now();
  const created = new Date(t.created_at).getTime();
  const diasAbierto = Math.max(
    0,
    Math.floor((now - created) / (1000 * 60 * 60 * 24)),
  );
  // E-GG-138: 'cancelado' también es terminal.
  const terminal = t.estado === 'resuelto' || t.estado === 'cerrado' || t.estado === 'cancelado';
  if (!t.vence_at) return { diasRestantes: null, vencido: false, diasAbierto, terminal };
  const vence = new Date(t.vence_at).getTime();
  const diff = vence - now;
  const dias = Math.ceil(diff / (1000 * 60 * 60 * 24));
  return {
    diasRestantes: dias,
    vencido: diff < 0 && !terminal,
    diasAbierto,
    terminal,
  };
}

/**
 * Valor de orden unificado de la columna "SLA" (DGG-207 / E-GG-221).
 *
 * La celda muestra tres estados sobre un mismo eje de "necesita atención":
 * "Vencido hace Xd" (activo, pasó su objetivo), "Xd restantes" (en plazo) y
 * "Xd abierto" (sin objetivo SLA). El accessor previo ordenaba por
 * `diasRestantes`, que es `null` justo en las filas "Xd abierto" → `useSort`
 * las empujaba SIEMPRE al fondo sin reordenarlas (bug reportado por Pablo: "el
 * switch de SLA no ordena"). Este helper devuelve SIEMPRE un número, de modo que
 * el orden funciona en todas las filas y, en asc, trae arriba lo que más necesita
 * atención — coherente con las columnas `prioridad` y `estado`, donde asc también
 * pone lo más urgente/activo primero:
 *   1º Vencidos (activos): más vencido = más arriba.
 *   2º Abiertos sin objetivo SLA: MÁS ANTIGUO primero (lo que pidió Pablo, para
 *      ir evaluando el cierre de los más viejos).
 *   3º En plazo: menos días restantes = más arriba.
 * Menor número = más urgente. Los rangos (−2M / −1M) separan los tiers sin
 * solaparse para cualquier antigüedad/vencimiento real.
 */
export function slaOrden(t: TramiteRow): number {
  const { diasRestantes, vencido, diasAbierto, terminal } = computeSla(t);
  if (vencido) return -2_000_000 + (diasRestantes ?? 0);              // 1º vencido activo
  // 2º sin objetivo SLA, o terminal (resuelto/cerrado/cancelado, objetivo moot) → por antigüedad.
  if (diasRestantes === null || terminal) return -1_000_000 - diasAbierto;
  return diasRestantes;                                                // 3º en plazo → menos restantes arriba
}
