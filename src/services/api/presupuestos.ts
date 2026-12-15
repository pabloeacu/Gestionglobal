// presupuestos · service del Wizard de Presupuestos (Captación · DGG-282).
// Calca el patrón de api/notas.ts (DGG-281): CRUD por RPC SECURITY DEFINER,
// PDF browser-side subido a Storage + marcado, envío por edge.
//
// Lección central del knowledge pack: cada presupuesto EMITIDO congela su propia
// copia (snapshot jsonb) de líneas+precios+narrativa+condiciones. Editar el
// catálogo/precios después NO altera un presupuesto ya emitido.
//
// Citas: regla 4 (queries en services/), regla 5 (RPC SD + search_path),
// regla 12 (panel staff-only), R18 (el total lo recalcula el server desde el
// snapshot), consistencia contable (una sola fuente de verdad del total).

import { supabase } from '@/lib/supabase';
import { ok, fail, extractEdgeFnError, type ApiResponse } from '@/lib/errors';
import type { PrecioModo } from '@/services/api/servicios';

const BUCKET = 'presupuestos';

// =========================================================================
// Tipos del snapshot (contrato compartido: service ↔ render ↔ wizard)
// =========================================================================

export type DescuentoModo = 'none' | 'monto' | 'porcentaje';
export type PresupuestoEstado = 'borrador' | 'emitido';

/** Una línea de servicio, tal como queda CONGELADA en el snapshot. */
export interface PresupuestoLinea {
  servicio_id: string | null; // ref al catálogo (null = servicio libre)
  codigo: string;
  categoria: string; // nombre de categoría (kicker de la ficha)
  nombre: string;
  precio_modo: PrecioModo;
  precio_unitario: number; // editable por presupuesto (default = servicios.precio_publico)
  cantidad: number; // 1 salvo por_consorcio / por_unidad_funcional / por_tramite
  unidad_label: string | null; // "consorcios" | "unidades funcionales" | "trámites" | null
  subtotal: number; // precio_unitario × cantidad (redondeado a 2)
  resumen: string; // narrativa de venta (editable, default = servicios.resumen_comercial)
  incluye: string[]; // bullets "qué incluye" (editable)
  mostrar_incluye: boolean; // toggle on/off de los bullets en el PDF
}

/** Posición de una sección narrativa en el documento. */
export type SeccionPosicion = 'inicio' | 'final';

/** Una sección de presentación editable (Quiénes somos / Beneficios / Libre). */
export interface PresupuestoSeccion {
  visible: boolean; // "ojito": si va o no en el render
  posicion: SeccionPosicion; // al principio o al final del documento
  titulo: string; // editable (default = nombre institucional)
  texto: string; // cuerpo editable HTML (negrita/itálica/subrayado/color/viñetas)
  // Banner premium de la sección. Default = asset de marca (/presupuestos/*.jpg);
  // reemplazable en el wizard (se guarda como data URL inline, inmutable en el
  // snapshot). null = sin banner. Opcional por retro-compat.
  imagen?: string | null;
}

/** Secciones institucionales del presupuesto (congeladas en el snapshot). */
export interface PresupuestoSecciones {
  quienes_somos: PresupuestoSeccion;
  beneficios: PresupuestoSeccion;
  // Sección libre: el gerente pone título + imagen + texto como quiera. Off por
  // defecto. Opcional por retro-compat con presupuestos previos a la ronda 2.
  libre?: PresupuestoSeccion;
}

/**
 * Visibilidad por campo de las condiciones (ojito · DGG-282 ronda 2). Si un campo
 * está en false, NO aparece en el PDF aunque tenga valor; el render reacomoda.
 * Opcional + default true (presupuestos previos muestran todo lo que tenga valor).
 */
export interface PresupuestoVisibilidad {
  mensaje: boolean; // mensaje de portada
  validez: boolean; // validez en días
  forma_pago: boolean; // forma de pago
  notas: boolean; // notas adicionales
}

/** El snapshot completo del presupuesto (lo que se renderiza y se congela). */
export interface PresupuestoSnapshot {
  lineas: PresupuestoLinea[];
  subtotal: number;
  descuento_modo: DescuentoModo;
  descuento_valor: number; // monto o % según modo
  descuento_calculado: number; // monto efectivo descontado
  total: number;
  validez_dias: number | null;
  forma_pago: string | null;
  notas: string | null;
  mensaje: string | null; // intro de portada
  moneda: 'ARS';
  // DGG-282 · Secciones de presentación (Quiénes somos / Beneficios / Libre).
  // Opcional por retro-compat con presupuestos emitidos antes de esta feature; el
  // server las preserva por merge `||` (no reconstruye el snapshot). El render y
  // el wizard caen a los defaults institucionales cuando falta.
  secciones?: PresupuestoSecciones;
  // DGG-282 ronda 2 · ojito por campo de condiciones. Opcional + default todo
  // visible (el server lo preserva por merge `||`).
  vis?: PresupuestoVisibilidad;
}

/** Fila completa de la tabla presupuestos. */
export interface Presupuesto {
  id: string;
  numero: string;
  estado: PresupuestoEstado;
  dest_nombre: string;
  dest_cuit: string | null;
  dest_email: string | null;
  dest_bloque: string | null; // organización / cargo libre
  prospecto_id: string | null;
  administracion_id: string | null;
  mensaje: string | null;
  validez_dias: number | null;
  forma_pago: string | null;
  descuento_modo: DescuentoModo;
  descuento_valor: number;
  notas: string | null;
  moneda: string;
  snapshot: PresupuestoSnapshot;
  total: number;
  pdf_storage_path: string | null;
  pdf_generated_at: string | null;
  last_emailed_at: string | null;
  last_emailed_to: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PresupuestoListItem {
  id: string;
  numero: string;
  estado: PresupuestoEstado;
  dest_nombre: string;
  dest_email: string | null;
  servicios_resumen: string; // "Inscripción RPAC · DDJJ · +2" (derivado del snapshot)
  cantidad_servicios: number;
  total: number;
  pdf_storage_path: string | null;
  pdf_generated_at: string | null;
  last_emailed_at: string | null;
  last_emailed_to: string | null;
  created_at: string;
}

/** Lo que el wizard arma y manda a crear/actualizar. */
export interface PresupuestoInput {
  estado: PresupuestoEstado;
  dest_nombre: string;
  dest_cuit: string | null;
  dest_email: string | null;
  dest_bloque: string | null;
  prospecto_id: string | null;
  administracion_id: string | null;
  mensaje: string | null;
  validez_dias: number | null;
  forma_pago: string | null;
  descuento_modo: DescuentoModo;
  descuento_valor: number;
  notas: string | null;
  snapshot: PresupuestoSnapshot;
}

// =========================================================================
// Motor de totales (fuente de verdad en el front; el server lo revalida)
// =========================================================================

export function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/** Unidad por modalidad (rótulo de cantidad). null = no se pregunta cantidad. */
export function unidadLabelPorModo(modo: PrecioModo): string | null {
  switch (modo) {
    case 'por_consorcio':
      return 'consorcios';
    case 'por_unidad_funcional':
      return 'unidades funcionales';
    case 'por_tramite':
      return 'trámites';
    default:
      return null; // fijo / convenio / preferencial → cantidad 1
  }
}

export function calcSubtotalLinea(precioUnitario: number, cantidad: number): number {
  return round2(Number(precioUnitario || 0) * Math.max(1, Number(cantidad || 1)));
}

/** Recalcula subtotal/descuento/total del snapshot. MISMA fórmula que la RPC. */
export function recalcSnapshot(snap: PresupuestoSnapshot): PresupuestoSnapshot {
  const lineas = snap.lineas.map((l) => ({
    ...l,
    subtotal: calcSubtotalLinea(l.precio_unitario, l.cantidad),
  }));
  const subtotal = round2(lineas.reduce((acc, l) => acc + l.subtotal, 0));
  let descuento_calculado = 0;
  if (snap.descuento_modo === 'porcentaje') {
    // % clampeado a [0,100] → el descuento nunca supera el subtotal (total >= 0).
    // MISMA fórmula que private.presupuesto_recalc_snapshot (consistencia contable).
    descuento_calculado = round2((subtotal * Math.min(100, Math.max(0, Number(snap.descuento_valor || 0)))) / 100);
  } else if (snap.descuento_modo === 'monto') {
    descuento_calculado = round2(Math.min(Math.max(0, Number(snap.descuento_valor || 0)), subtotal));
  }
  const total = round2(subtotal - descuento_calculado);
  return { ...snap, lineas, subtotal, descuento_calculado, total };
}

// =========================================================================
// Listado / get
// =========================================================================

export interface ListPresupuestosParams {
  search?: string | null;
  estado?: PresupuestoEstado | null;
  desde?: string | null; // ISO date
  hasta?: string | null; // ISO date
  limit?: number;
  offset?: number;
}

export async function listPresupuestos(
  params: ListPresupuestosParams = {},
): Promise<ApiResponse<{ rows: PresupuestoListItem[]; total: number }>> {
  const { data, error } = await supabase.rpc('presupuestos_listar', {
    p_search: params.search ?? undefined,
    p_estado: params.estado ?? undefined,
    p_desde: params.desde ?? undefined,
    p_hasta: params.hasta ?? undefined,
    p_limit: params.limit ?? 50,
    p_offset: params.offset ?? 0,
  });
  if (error) return fail('PRESU_LIST', error.message, error);
  const rows = (data ?? []) as Array<PresupuestoListItem & { total_count: number }>;
  const total = rows.length > 0 ? Number(rows[0]!.total_count) : 0;
  return ok({ rows: rows.map(({ total_count, ...r }) => r), total });
}

export async function getPresupuesto(id: string): Promise<ApiResponse<Presupuesto>> {
  const { data, error } = await supabase.rpc('presupuesto_get', { p_id: id });
  if (error) return fail('PRESU_GET', error.message, error);
  if (!data) return fail('PRESU_NOT_FOUND', 'Presupuesto no encontrado');
  return ok(data as unknown as Presupuesto);
}

// =========================================================================
// CRUD
// =========================================================================

function rpcArgs(input: PresupuestoInput) {
  return {
    p_estado: input.estado,
    p_dest_nombre: input.dest_nombre,
    p_dest_cuit: input.dest_cuit ?? '',
    p_dest_email: input.dest_email ?? '',
    p_dest_bloque: input.dest_bloque ?? '',
    p_prospecto_id: input.prospecto_id,
    p_administracion_id: input.administracion_id,
    p_mensaje: input.mensaje ?? '',
    p_validez_dias: input.validez_dias,
    p_forma_pago: input.forma_pago ?? '',
    p_descuento_modo: input.descuento_modo,
    p_descuento_valor: input.descuento_valor ?? 0,
    p_notas: input.notas ?? '',
    p_snapshot: input.snapshot as unknown as Record<string, unknown>,
  };
}

export async function crearPresupuesto(input: PresupuestoInput): Promise<ApiResponse<Presupuesto>> {
  // Cast de args: los types generados tipan los params uuid/int como no-nulos
  // (no hay DEFAULT en la firma), pero SQL los acepta NULL. Patrón del repo.
  const { data, error } = await supabase.rpc('presupuesto_crear', rpcArgs(input) as never);
  if (error) return fail('PRESU_CREATE', error.message, error);
  return ok(data as unknown as Presupuesto);
}

export async function actualizarPresupuesto(
  id: string,
  input: PresupuestoInput,
): Promise<ApiResponse<Presupuesto>> {
  const { data, error } = await supabase.rpc('presupuesto_actualizar', {
    p_id: id,
    ...rpcArgs(input),
  } as never);
  if (error) return fail('PRESU_UPDATE', error.message, error);
  return ok(data as unknown as Presupuesto);
}

export async function eliminarPresupuesto(id: string): Promise<ApiResponse<true>> {
  // Borra también el PDF del storage (si no, quedan huérfanos). Patrón notas/DGG-132.
  const { data: files } = await supabase.storage.from(BUCKET).list(id);
  if (files && files.length > 0) {
    await supabase.storage.from(BUCKET).remove(files.map((f) => `${id}/${f.name}`));
  }
  const { error } = await supabase.rpc('presupuesto_eliminar', { p_id: id });
  if (error) return fail('PRESU_DELETE', error.message, error);
  return ok(true);
}

// =========================================================================
// PDF · upload a Storage + marcar en BD
// =========================================================================

export async function subirPdfYMarcar(
  presupuestoId: string,
  pdfBlob: Blob,
): Promise<ApiResponse<{ storage_path: string }>> {
  const path = `${presupuestoId}/presupuesto.pdf`; // path FIJO + upsert (no acumula)
  const { error: errUp } = await supabase.storage
    .from(BUCKET)
    .upload(path, pdfBlob, { contentType: 'application/pdf', upsert: true });
  if (errUp) return fail('PRESU_PDF_UPLOAD', errUp.message, errUp);

  const { error: errMark } = await supabase.rpc('presupuesto_marcar_pdf', {
    p_id: presupuestoId,
    p_storage_path: path,
  });
  if (errMark) return fail('PRESU_PDF_MARK', errMark.message, errMark);
  return ok({ storage_path: path });
}

export async function descargarPdf(storagePath: string): Promise<ApiResponse<Blob>> {
  const { data, error } = await supabase.storage.from(BUCKET).download(storagePath);
  if (error) return fail('PRESU_PDF_DOWNLOAD', error.message, error);
  if (!data) return fail('PRESU_PDF_DOWNLOAD', 'sin contenido');
  return ok(data);
}

// =========================================================================
// Envío email con PDF adjunto (via edge presupuesto-enviar-pdf)
// =========================================================================

export async function enviarPdfPorEmail(
  presupuestoId: string,
): Promise<ApiResponse<{ message_id: string | null }>> {
  const { data, error } = await supabase.functions.invoke('presupuesto-enviar-pdf', {
    body: { presupuesto_id: presupuestoId },
  });
  if (error) {
    const msg = await extractEdgeFnError(error);
    return fail('PRESU_SEND', msg, error);
  }
  if (!data?.ok) return fail('PRESU_SEND', data?.error ?? 'Error desconocido', data);
  return ok({ message_id: data.message_id ?? null });
}
