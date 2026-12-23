import { supabase } from '@/lib/supabase';
import { ok, fail, type ApiResponse } from '@/lib/errors';
import type { Json } from '@/types/database';

// ============================================================================
// Service · Wizard autónomo "Presentación de DDJJ externa" (DGG-275 F4).
// Abre un trámite DDJJ (categoria 'dj', servicio rpac_ddjj) resolviendo o
// creando el cliente vía la RPC tramite_ddjj_externa_iniciar (mig 0753), que
// reusa el dup-check DGG-123 compartido (private.administracion_resolver_o_crear,
// mig 0752). NO crea el usuario de auth: eso es el edge alta-cliente-portal
// (idempotente), que el wizard invoca después con el administracion_id devuelto.
// El comprobante se emite al cierre (WizardCierreDdjj / F3), no acá.
// ============================================================================

/** Datos para crear un cliente nuevo (mismo molde que solicitudes.CrearClienteInput).
 *  Se omiten los vacíos; el dup-check DGG-123 corre server-side. */
export interface DdjjCrearClienteInput {
  nombre: string;
  cuit?: string | null;
  email?: string | null;
  telefono?: string | null;
  direccion?: string | null;
  localidad?: string | null;
  provincia?: string | null;
  codigo_postal?: string | null;
  condicion_iva?: string | null;
  domicilio_fiscal?: string | null;
  responsable_nombre?: string | null;
  responsable_apellido?: string | null;
  observaciones?: string | null;
}

export interface DdjjExternaIniciarInput {
  /** Vincular a un cliente existente (excluyente con crearCliente). */
  clienteId?: string | null;
  /** Datos para dar de alta un cliente nuevo (excluyente con clienteId). */
  crearCliente?: DdjjCrearClienteInput | null;
  periodo?: string | null;
  fechaInicio?: string | null; // YYYY-MM-DD
}

export interface DdjjExternaResult {
  tramite_id: string;
  administracion_id: string;
  cliente_creado: boolean;
  servicio_id: string;
  email_cliente: string | null;
  nombre_cliente: string | null;
}

export interface DdjjComunicarResult {
  enviado: boolean;
  /** true cuando ya había un aviso sent/pending (idempotencia): el front ofrece reenvío. */
  ya_comunicado?: boolean;
  email: string;
  cantidad: number;
  importe_total_fmt: string;
}

/** Botón de gerencia "Comunicar al cliente" (F5): envía el mail premium
 *  `ddjj-presentacion-realizada` con el resumen escalar. GATEADO server-side por
 *  config_global.ddjj_avisos_habilitados; idempotente (sent/pending salvo forzar). */
export async function comunicarPresentacionDdjj(
  tramiteId: string,
  forzar = false,
): Promise<ApiResponse<DdjjComunicarResult>> {
  const { data, error } = await supabase.rpc('tramite_ddjj_comunicar_presentacion', {
    p_tramite_id: tramiteId,
    p_forzar: forzar,
  } as never);
  if (error) return fail('DDJJ_COMUNICAR_RPC', error.message, error);
  return ok(data as unknown as DdjjComunicarResult);
}

/** DGG-290 · Estado de la secuencia DDJJ (acuse adjunto → facturado → comunicado)
 *  para el banner-guía y los badges del detalle de trámite. Fuente única (RPC
 *  `tramite_ddjj_estado`, staff-only). `es_ddjj=false` para trámites no-DDJJ. */
export interface DdjjEstado {
  es_ddjj: boolean;
  /** Conteo informativo de documentos visibles al cliente (cualquier categoría). */
  docs_visibles?: number;
  /** DGG-291: acuse REAL adjunto (categoría 'ddjj_presentacion') — misma definición
   *  que el guard del backend. Gatea el botón "Comunicar" y el paso "Acuse adjunto". */
  tiene_acuse?: boolean;
  comprobantes?: number;
  importe_total_fmt?: string | null;
  /** ISO timestamptz del último aviso de presentación (sent/pending), o null si nunca se comunicó. */
  comunicado_at?: string | null;
  tiene_email?: boolean;
}

export async function fetchDdjjEstado(tramiteId: string): Promise<ApiResponse<DdjjEstado>> {
  const { data, error } = await supabase.rpc('tramite_ddjj_estado', {
    p_tramite_id: tramiteId,
  } as never);
  if (error) return fail('DDJJ_ESTADO_RPC', error.message, error);
  return ok(data as unknown as DdjjEstado);
}

export async function iniciarDdjjExterna(
  input: DdjjExternaIniciarInput,
): Promise<ApiResponse<DdjjExternaResult>> {
  if (!input.clienteId && !input.crearCliente) {
    return fail('DDJJ_EXT_SIN_CLIENTE', 'Indicá un cliente existente o los datos para crear uno nuevo');
  }
  const { data, error } = await supabase.rpc('tramite_ddjj_externa_iniciar', {
    p_cliente_id: input.clienteId ?? null,
    p_crear_cliente_input: (input.crearCliente ?? null) as unknown as Json | null,
    p_periodo: input.periodo ?? null,
    p_fecha_inicio: input.fechaInicio ?? null,
  } as never);
  if (error) return fail('DDJJ_EXT_RPC', error.message, error);
  return ok(data as unknown as DdjjExternaResult);
}

/** DGG-289/290 · Registra en el trámite DDJJ los documentos de la presentación como
 *  una línea `ddjj_presentacion` ("Acuse de presentación"), **visible al cliente** por
 *  defecto (aparece en el Portal y queda descargable), SIN disparar el aviso genérico —
 *  el canal de notificación es el botón premium "Comunicar al cliente" (F5). La
 *  visibilidad se logra silenciosamente (insert interno + UPDATE; no hay trigger
 *  de UPDATE). Devuelve el id de la línea creada. */
export async function adjuntarDocDdjjExterna(
  tramiteId: string,
  descripcion: string,
  archivosUrls: string[],
  visibleCliente = true,
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.rpc('tramite_ddjj_externa_adjuntar_doc', {
    p_tramite_id: tramiteId,
    p_descripcion: descripcion,
    p_archivos_urls: archivosUrls,
    p_visible_cliente: visibleCliente,
  } as never);
  if (error) return fail('DDJJ_EXT_ADJUNTAR_RPC', error.message, error);
  return ok(data as unknown as string);
}
