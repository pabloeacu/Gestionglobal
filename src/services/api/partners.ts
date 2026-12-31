// Subsistema 6 (Documento Maestro): Partners + rendiciones (caso Funplata).
// API service · sigue el patrón ApiResponse<T> (regla 4, P-API-01).

import { supabase } from '@/lib/supabase';
import { ok, fail, type ApiResponse } from '@/lib/errors';
import type { Database } from '@/types/database';
import { hoyISO } from '@/lib/dates';

// ============================================================================
// Tipos base (regla 4 — todo query vive acá)
// ============================================================================
export type PartnerRow = Database['public']['Tables']['partners']['Row'];
export type PartnerInsert = Database['public']['Tables']['partners']['Insert'];
export type PartnerUpdate = Database['public']['Tables']['partners']['Update'];

export type PartnerConvenioRow =
  Database['public']['Tables']['partner_convenios']['Row'];
export type PartnerConvenioInsert =
  Database['public']['Tables']['partner_convenios']['Insert'];

export type PartnerRendicionRow =
  Database['public']['Tables']['partner_rendiciones']['Row'];

export type PartnerAtribucionRow =
  Database['public']['Tables']['partner_atribuciones']['Row'];

export const CONDICION_IVA = [
  'responsable_inscripto',
  'monotributo',
  'exento',
  'consumidor_final',
  'no_alcanzado',
] as const;
export type CondicionIva = (typeof CONDICION_IVA)[number];

export const CONDICION_IVA_LABEL: Record<CondicionIva, string> = {
  responsable_inscripto: 'Responsable inscripto',
  monotributo: 'Monotributo',
  exento: 'Exento',
  consumidor_final: 'Consumidor final',
  no_alcanzado: 'No alcanzado',
};

export const RENDICION_ESTADOS = [
  'borrador',
  'cerrada',
  'pagada_parcial',
  'pagada',
  'cancelada',
] as const;
export type RendicionEstado = (typeof RENDICION_ESTADOS)[number];

export const RENDICION_ESTADO_LABEL: Record<RendicionEstado, string> = {
  borrador: 'Borrador',
  cerrada: 'Cerrada',
  pagada_parcial: 'Pago parcial',
  pagada: 'Pagada',
  // Mostramos "Anulada" (no "Cancelada"): en jerga financiera "cancelada" = saldada/pagada,
  // lo que confunde. El estado en BD sigue siendo 'cancelada' (cambio sólo de display, coherente
  // con la acción "Anular" y la RPC partner_anular_rendicion).
  cancelada: 'Anulada',
};

export const RENDICION_ESTADO_BADGE: Record<RendicionEstado, string> = {
  borrador: 'bg-slate-100 text-slate-700 border-slate-200',
  cerrada: 'bg-amber-50 text-amber-700 border-amber-200',
  pagada_parcial: 'bg-sky-50 text-sky-700 border-sky-200',
  pagada: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cancelada: 'bg-red-50 text-red-700 border-red-200',
};

export const ATRIBUCION_TIPOS = ['ingreso', 'costo'] as const;
export type AtribucionTipo = (typeof ATRIBUCION_TIPOS)[number];

// ============================================================================
// Listado de partners
// ============================================================================
export interface ListPartnersParams {
  search?: string;
  activo?: boolean | 'todos';
  limit?: number;
  offset?: number;
}

export interface PartnerListItem extends PartnerRow {
  convenio_vigente_porc_ingresos: number | null;
  convenio_vigente_porc_costos: number | null;
}

// #145 · Listado mínimo para selectores (solo activos). Devuelve id + nombre.
export interface PartnerOpcion {
  id: string;
  nombre: string;
}
export async function listPartnersActivos(): Promise<ApiResponse<PartnerOpcion[]>> {
  const { data, error } = await supabase
    .from('partners')
    .select('id, nombre_legal')
    .eq('activo', true)
    .order('nombre_legal', { ascending: true });
  if (error) return fail('PARTNERS_OPCIONES', error.message, error);
  const rows = ((data ?? []) as Array<{ id: string; nombre_legal: string }>).map(
    (r) => ({ id: r.id, nombre: r.nombre_legal }),
  );
  return ok(rows);
}

// #149 · Vista del usuario role='partner': sus comprobantes asignados + rendiciones
export interface PartnerComprobanteRow {
  id: string;
  tipo: string;
  numero: number | null;
  punto_venta: number;
  fecha: string;
  vencimiento: string | null;
  total: number;
  estado: string;
  estado_cobranza: string;
  emitido_arca: boolean;
  receptor_razon_social: string;
  partner_facturado_at: string | null;
  partner_numero_externo: string | null;
}

export async function fetchPartnerMisComprobantes(): Promise<
  ApiResponse<PartnerComprobanteRow[]>
> {
  const { data, error } = await supabase.rpc('partner_mis_comprobantes' as never);
  if (error) return fail('PARTNER_MIS_COMP', error.message, error);
  return ok((data ?? []) as unknown as PartnerComprobanteRow[]);
}

// #153 · Partner marca un comprobante como facturado (sistema externo).
// Bloque G / obs 11: ahora acepta opcionalmente el PDF de la factura (URL en
// bucket partner-facturas) para que quede asociado al comprobante y descargable
// desde cliente, gerencia y partner.
// DGG-34 R4 sweep · sube el PDF de la factura del partner al bucket
// `partner-facturas` (PRIVADO desde mig 0364, E-GG-126) y devuelve la URL
// getPublicUrl como identificador persistido — los lectores la resuelven a
// signed URL on-click (src/lib/storageUrls.ts). Antes vivía como import
// dinámico de supabase en PartnerPortalPage (anti-patrón R4).
export async function subirFacturaPartner(
  comprobanteId: string,
  file: File,
): Promise<ApiResponse<string>> {
  // E-GG-40 sweep
  const { safeStorageKey } = await import('@/lib/storageKeys');
  const path = `${comprobanteId}/${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}-${safeStorageKey(file.name)}`;
  const { error } = await supabase.storage
    .from('partner-facturas')
    .upload(path, file, { upsert: false, contentType: file.type || undefined });
  if (error) return fail('PARTNER_FACTURA_UPLOAD', error.message, error);
  const { data } = supabase.storage.from('partner-facturas').getPublicUrl(path);
  return ok(data.publicUrl);
}

export async function partnerMarcarFacturado(
  comprobanteId: string,
  numeroExterno: string,
  observacion?: string,
  pdfUrl?: string,
): Promise<ApiResponse<string>> {
  const args = {
    p_comprobante_id: comprobanteId,
    p_numero_externo: numeroExterno,
    p_observacion: observacion ?? null,
    p_pdf_url: pdfUrl ?? null,
  } as unknown as Record<string, unknown>;
  const { data, error } = await supabase.rpc(
    'partner_marcar_facturado' as never,
    args as never,
  );
  if (error) return fail('PARTNER_FACTURAR', error.message, error);
  return ok(data as unknown as string);
}

export interface PartnerRendicionResumen {
  id: string;
  periodo_desde: string;
  periodo_hasta: string;
  estado: string;
  total_ingresos_brutos: number;
  total_ingresos_atribuidos: number;
  total_costos_brutos: number;
  total_costos_atribuidos: number;
}

export async function fetchPartnerMisRendiciones(): Promise<
  ApiResponse<PartnerRendicionResumen[]>
> {
  const { data, error } = await supabase.rpc('partner_mis_rendiciones' as never);
  if (error) return fail('PARTNER_MIS_REND', error.message, error);
  return ok((data ?? []) as unknown as PartnerRendicionResumen[]);
}

// Bloque D / obs 8 · Detalle pormenorizado de movimientos del partner con
// saldo evolutivo. Sirve para la vista "Mi caja" estilo cuenta corriente.
export interface PartnerMovimientoRow {
  atribucion_id: string;
  fecha: string;
  tipo: 'ingreso' | 'egreso';
  cliente_nombre: string | null;
  servicio_nombre: string | null;
  comprobante_label: string;
  monto_base: number;
  porcentaje: number;
  monto_atribuido: number;
  saldo_running: number;
}

export async function fetchPartnerMovimientos(
  desde?: string | null,
  hasta?: string | null,
): Promise<ApiResponse<PartnerMovimientoRow[]>> {
  const args: Record<string, unknown> = {};
  if (desde) args.p_desde = desde;
  if (hasta) args.p_hasta = hasta;
  const { data, error } = await supabase.rpc(
    'partner_rendicion_movimientos' as never,
    args as never,
  );
  if (error) return fail('PARTNER_MOV', error.message, error);
  return ok((data ?? []) as unknown as PartnerMovimientoRow[]);
}

export async function listPartners(
  params: ListPartnersParams = {},
): Promise<ApiResponse<{ rows: PartnerListItem[]; total: number }>> {
  const limit = params.limit ?? 100;
  const offset = params.offset ?? 0;

  let q = supabase
    .from('partners')
    .select(
      `*, partner_convenios!partner_convenios_partner_id_fkey(
        porc_ingresos, porc_costos, vigencia_desde, vigencia_hasta, activo
      )`,
      { count: 'exact' },
    )
    .order('nombre_legal', { ascending: true })
    .range(offset, offset + limit - 1);

  if (params.activo !== undefined && params.activo !== 'todos') {
    q = q.eq('activo', params.activo);
  }
  if (params.search && params.search.trim().length > 0) {
    const s = params.search.trim();
    q = q.or(`nombre_legal.ilike.%${s}%,slug.ilike.%${s}%,cuit.ilike.%${s}%`);
  }

  const { data, error, count } = await q;
  if (error) return fail('PARTNERS_LIST', error.message, error);

  type RawRow = PartnerRow & {
    partner_convenios: Array<
      Pick<
        PartnerConvenioRow,
        'porc_ingresos' | 'porc_costos' | 'vigencia_desde' | 'vigencia_hasta' | 'activo'
      >
    >;
  };

  const today = hoyISO();
  const rows: PartnerListItem[] = (data as unknown as RawRow[] | null ?? []).map(
    (r) => {
      const vigente = (r.partner_convenios ?? []).find(
        (c) =>
          c.activo &&
          c.vigencia_desde <= today &&
          (c.vigencia_hasta === null || c.vigencia_hasta >= today),
      );
      return {
        ...(r as PartnerRow),
        convenio_vigente_porc_ingresos: vigente?.porc_ingresos ?? null,
        convenio_vigente_porc_costos: vigente?.porc_costos ?? null,
      };
    },
  );

  return ok({ rows, total: count ?? 0 });
}

export async function getPartner(
  id: string,
): Promise<ApiResponse<PartnerRow>> {
  const { data, error } = await supabase
    .from('partners')
    .select('*')
    .eq('id', id)
    .single();
  if (error) return fail('PARTNER_GET', error.message, error);
  return ok(data);
}

// ============================================================================
// CRUD partners
// ============================================================================
export interface CrearPartnerInput {
  slug: string;
  nombre_legal: string;
  cuit?: string | null;
  condicion_iva?: CondicionIva | null;
  email?: string | null;
  telefono?: string | null;
  domicilio?: string | null;
  observaciones?: string | null;
  // DGG-295 F2 · caja bancaria del partner (de donde se drena la liquidación).
  caja_id?: string | null;
}

export async function crearPartner(
  input: CrearPartnerInput,
): Promise<ApiResponse<PartnerRow>> {
  const { data, error } = await supabase
    .from('partners')
    .insert({
      slug: input.slug,
      nombre_legal: input.nombre_legal,
      cuit: input.cuit ?? null,
      condicion_iva: input.condicion_iva ?? null,
      email: input.email ?? null,
      telefono: input.telefono ?? null,
      domicilio: input.domicilio ?? null,
      observaciones: input.observaciones ?? null,
      caja_id: input.caja_id ?? null,
    } as PartnerInsert)
    .select()
    .single();
  if (error) return fail('PARTNER_CREATE', error.message, error);
  return ok(data);
}

export type ActualizarPartnerPatch = Partial<{
  nombre_legal: string;
  cuit: string | null;
  condicion_iva: CondicionIva | null;
  email: string | null;
  telefono: string | null;
  domicilio: string | null;
  observaciones: string | null;
  // DGG-295 F2 · caja bancaria del partner.
  caja_id: string | null;
}>;

export async function actualizarPartner(
  id: string,
  patch: ActualizarPartnerPatch,
): Promise<ApiResponse<PartnerRow>> {
  const { data, error } = await supabase
    .from('partners')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('PARTNER_UPDATE', error.message, error);
  return ok(data);
}

export async function setPartnerActivo(
  id: string,
  activo: boolean,
): Promise<ApiResponse<true>> {
  const { error } = await supabase
    .from('partners')
    .update({ activo })
    .eq('id', id);
  if (error) return fail('PARTNER_ACTIVO', error.message, error);
  return ok(true);
}

// ============================================================================
// Convenios
// ============================================================================
export async function listConvenios(
  partnerId: string,
): Promise<ApiResponse<PartnerConvenioRow[]>> {
  const { data, error } = await supabase
    .from('partner_convenios')
    .select('*')
    .eq('partner_id', partnerId)
    .order('vigencia_desde', { ascending: false });
  if (error) return fail('PCONV_LIST', error.message, error);
  return ok((data ?? []) as PartnerConvenioRow[]);
}

export interface CrearConvenioInput {
  partner_id: string;
  vigencia_desde: string;
  vigencia_hasta?: string | null;
  porc_ingresos: number;
  porc_costos: number;
  moneda?: 'ARS' | 'USD';
  observaciones?: string | null;
}

export async function crearConvenio(
  input: CrearConvenioInput,
): Promise<ApiResponse<PartnerConvenioRow>> {
  const { data, error } = await supabase
    .from('partner_convenios')
    .insert({
      partner_id: input.partner_id,
      vigencia_desde: input.vigencia_desde,
      vigencia_hasta: input.vigencia_hasta ?? null,
      porc_ingresos: input.porc_ingresos,
      porc_costos: input.porc_costos,
      moneda: input.moneda ?? 'ARS',
      activo: true,
      observaciones: input.observaciones ?? null,
    })
    .select()
    .single();
  if (error) return fail('PCONV_CREATE', error.message, error);
  return ok(data);
}

export async function cerrarConvenio(
  id: string,
  fechaHasta: string,
): Promise<ApiResponse<PartnerConvenioRow>> {
  const { data, error } = await supabase
    .from('partner_convenios')
    .update({ vigencia_hasta: fechaHasta, activo: false })
    .eq('id', id)
    .select()
    .single();
  if (error) return fail('PCONV_CERRAR', error.message, error);
  return ok(data);
}

// ============================================================================
// Atribuciones
// ============================================================================
export interface ListAtribucionesParams {
  partnerId?: string;
  rendicionId?: string;
  tipo?: AtribucionTipo;
  desde?: string;
  hasta?: string;
}

/** DGG-249/250: estado de pago de la obligación de egreso atribuida (null si la línea no es obligación). */
export type AtribEstadoPagoEgreso = 'pendiente' | 'parcial' | 'pagado' | 'anulado';

export interface AtribucionListItem extends PartnerAtribucionRow {
  comprobante_resumen: string | null;
  movimiento_resumen: string | null;
  // DGG-250 · obligación de egreso atribuida (devengada): etiqueta + estado de pago vivo.
  egreso_resumen: string | null;
  egreso_estado_pago: AtribEstadoPagoEgreso | null;
  egreso_saldo: number | null;
  egreso_vencimiento: string | null;
}

export async function listAtribuciones(
  params: ListAtribucionesParams = {},
): Promise<ApiResponse<AtribucionListItem[]>> {
  let q = supabase
    .from('partner_atribuciones')
    .select(
      `*,
       comprobantes(id, tipo, numero, total, fecha, receptor_razon_social, items_comprobantes(descripcion)),
       movimientos(id, fecha, monto, descripcion, tipo),
       egresos(id, proveedor_nombre, concepto, total, saldo_pendiente, estado_pago, fecha, vencimiento)`,
    )
    .order('created_at', { ascending: false })
    .limit(500);

  if (params.partnerId) q = q.eq('partner_id', params.partnerId);
  if (params.rendicionId) q = q.eq('rendicion_id', params.rendicionId);
  if (params.tipo) q = q.eq('tipo', params.tipo);

  const { data, error } = await q;
  if (error) return fail('PAT_LIST', error.message, error);

  type RawRow = PartnerAtribucionRow & {
    comprobantes: {
      id: string;
      tipo: string;
      numero: number | null;
      total: number;
      fecha: string;
      receptor_razon_social: string | null;
      items_comprobantes: { descripcion: string | null }[] | null;
    } | null;
    movimientos: {
      id: string;
      fecha: string;
      monto: number;
      descripcion: string | null;
      tipo: string;
    } | null;
    egresos: {
      id: string;
      proveedor_nombre: string;
      concepto: string;
      total: number;
      saldo_pendiente: number;
      estado_pago: string;
      fecha: string;
      vencimiento: string | null;
    } | null;
  };

  const rows: AtribucionListItem[] = (data as unknown as RawRow[] | null ?? [])
    .filter(
      (r) =>
        !params.desde ||
        !params.hasta ||
        (r.comprobantes
          ? r.comprobantes.fecha >= params.desde &&
            r.comprobantes.fecha <= params.hasta
          : r.movimientos
            ? r.movimientos.fecha >= params.desde &&
              r.movimientos.fecha <= params.hasta
            : r.egresos
              ? r.egresos.fecha >= params.desde && r.egresos.fecha <= params.hasta
              : true),
    )
    .map((r) => ({
      ...(r as PartnerAtribucionRow),
      // DGG-295 · detalle legible del ingreso: apellido/nombre del alumno (receptor)
      // + tipo de curso (descripción del ítem, coincide con el trámite). Fallback al
      // identificador del comprobante si el comprobante no trae receptor/ítem.
      comprobante_resumen: r.comprobantes
        ? (() => {
            const receptor = r.comprobantes.receptor_razon_social?.trim();
            const curso = (r.comprobantes.items_comprobantes ?? [])
              .map((it) => it.descripcion?.trim())
              .find((d): d is string => !!d);
            const partes = [receptor, curso].filter(Boolean);
            return partes.length > 0
              ? partes.join(' · ')
              : `${r.comprobantes.tipo} ${r.comprobantes.numero ?? '—'} · $${r.comprobantes.total}`;
          })()
        : null,
      movimiento_resumen: r.movimientos
        ? `${r.movimientos.fecha} · $${r.movimientos.monto} · ${r.movimientos.descripcion ?? ''}`.trim()
        : null,
      egreso_resumen: r.egresos
        ? `Obligación · ${r.egresos.proveedor_nombre} · ${r.egresos.concepto}`
        : null,
      egreso_estado_pago: r.egresos
        ? (r.egresos.estado_pago as AtribEstadoPagoEgreso)
        : null,
      egreso_saldo: r.egresos ? Number(r.egresos.saldo_pendiente) : null,
      egreso_vencimiento: r.egresos ? r.egresos.vencimiento : null,
    }));

  return ok(rows);
}

// ============================================================================
// Rendiciones · RPCs
// ============================================================================
export async function crearRendicion(
  partnerId: string,
  desde: string,
  hasta: string,
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.rpc('partner_crear_rendicion', {
    p_partner_id: partnerId,
    p_desde: desde,
    p_hasta: hasta,
  });
  if (error) return fail('PREND_CREATE', error.message, error);
  return ok(data as string);
}

export async function cerrarRendicion(
  id: string,
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.rpc('partner_cerrar_rendicion', {
    p_rendicion_id: id,
  });
  if (error) return fail('PREND_CERRAR', error.message, error);
  return ok(data as string);
}

export async function anularRendicion(
  id: string,
  motivo: string,
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.rpc('partner_anular_rendicion', {
    p_rendicion_id: id,
    p_motivo: motivo,
  });
  if (error) return fail('PREND_ANULAR', error.message, error);
  return ok(data as string);
}

// DGG-295 F2 · El estado 'pagada' ahora lo deriva la máquina de estados
// (partner_rendicion_recompute_estado) a partir de los pagos reales. Se retiró
// marcarRendicionPagada() (UPDATE directo que seteaba estado='pagada' salteando
// el recompute) — era dead-code sin callers y un riesgo latente de marcar
// 'pagada' sin pagos asentados.

// ============================================================================
// Listado rendiciones
// ============================================================================
export interface ListRendicionesParams {
  partnerId?: string;
  estado?: RendicionEstado | 'todos';
  limit?: number;
}

export interface RendicionListItem extends PartnerRendicionRow {
  partner_nombre: string | null;
}

export async function listRendiciones(
  params: ListRendicionesParams = {},
): Promise<ApiResponse<RendicionListItem[]>> {
  let q = supabase
    .from('partner_rendiciones')
    .select(`*, partners(id, nombre_legal, slug)`)
    .order('periodo_desde', { ascending: false })
    .limit(params.limit ?? 100);

  if (params.partnerId) q = q.eq('partner_id', params.partnerId);
  if (params.estado && params.estado !== 'todos') q = q.eq('estado', params.estado);

  const { data, error } = await q;
  if (error) return fail('PREND_LIST', error.message, error);

  type RawRow = PartnerRendicionRow & {
    partners: { id: string; nombre_legal: string; slug: string } | null;
  };

  const rows: RendicionListItem[] = (data as unknown as RawRow[] | null ?? []).map(
    (r) => ({
      ...(r as PartnerRendicionRow),
      partner_nombre: r.partners?.nombre_legal ?? null,
    }),
  );
  return ok(rows);
}

export interface RendicionConDetalle {
  rendicion: PartnerRendicionRow;
  partner: PartnerRow | null;
  atribuciones: AtribucionListItem[];
}

export async function getRendicion(
  id: string,
): Promise<ApiResponse<RendicionConDetalle>> {
  const { data: rend, error: e1 } = await supabase
    .from('partner_rendiciones')
    .select('*, partners(*)')
    .eq('id', id)
    .single();
  if (e1) return fail('PREND_GET', e1.message, e1);

  const atribRes = await listAtribuciones({ rendicionId: id });
  if (!atribRes.ok) return atribRes;

  type RawRow = PartnerRendicionRow & { partners: PartnerRow | null };
  const raw = rend as unknown as RawRow;

  return ok({
    rendicion: { ...(raw as PartnerRendicionRow) },
    partner: raw.partners ?? null,
    atribuciones: atribRes.data,
  });
}

// ============================================================================
// DGG-250 · Resumen "devengado vs pagado" de una rendición.
// La participación del partner es DEVENGADA (sobre el costo incurrido), pero parte
// de ese costo puede estar aún impago por GG. Esta data expone, con honestidad, cuánto
// de los costos imputados ya pagó GG y cuánto queda pendiente — para la cabecera + gráficos.
// ============================================================================
export interface RendicionResumenPago {
  ingresos_atribuidos: number;
  costos_atribuidos: number;
  costos_brutos: number;
  neto: number;
  costo_pendiente_bruto: number;
  costo_pagado_bruto: number;
  costo_pendiente_atribuido: number;
  costo_pagado_atribuido: number;
  tiene_pendiente: boolean;
}

export async function getRendicionResumenPago(
  rendicionId: string,
): Promise<ApiResponse<RendicionResumenPago>> {
  // raw-rpc: los types regenerados aún no conocen esta RPC nueva (mismo patrón que egresos.ts).
  type RawRpc = (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
  const rpc: RawRpc = (name, args) =>
    (supabase.rpc as unknown as RawRpc).call(supabase, name, args);
  const { data, error } = await rpc('partner_rendicion_resumen_pago', {
    p_rendicion_id: rendicionId,
  });
  if (error) return fail('PREND_RESUMEN_PAGO', error.message, error);
  const j = (data ?? {}) as Record<string, unknown>;
  return ok({
    ingresos_atribuidos: Number(j.ingresos_atribuidos ?? 0),
    costos_atribuidos: Number(j.costos_atribuidos ?? 0),
    costos_brutos: Number(j.costos_brutos ?? 0),
    neto: Number(j.neto ?? 0),
    costo_pendiente_bruto: Number(j.costo_pendiente_bruto ?? 0),
    costo_pagado_bruto: Number(j.costo_pagado_bruto ?? 0),
    costo_pendiente_atribuido: Number(j.costo_pendiente_atribuido ?? 0),
    costo_pagado_atribuido: Number(j.costo_pagado_atribuido ?? 0),
    tiene_pendiente: Boolean(j.tiene_pendiente ?? false),
  });
}

// ============================================================================
// DGG-85 · Sábana / resumen de cuenta del partner (RPC partner_sabana).
// Base COBRADO. Misma RPC para gerencia (pasa partnerId) y portal (usa su JWT) →
// paridad garantizada.
// ============================================================================
export interface SabanaLinea {
  fecha: string;
  tipo: 'ingreso' | 'egreso';
  descripcion: string;
  comprobante_id: string | null;
  comprobante_label: string | null;
  cliente_nombre: string | null;
  comprobante_total: number | null;
  comprobante_saldo: number | null;
  operacion_monto: number;
  chip: 'total' | 'parcial' | 'pagado' | 'impago'; // DGG-249: obligaciones de egreso suman pagado/impago
  porcentaje: number;
  participacion_monto: number;
  saldo_participacion: number;
  movimiento_id: string | null;
  adjuntos_count: number;
}

export async function fetchPartnerSabana(
  params: { partnerId?: string | null; desde?: string | null; hasta?: string | null } = {},
): Promise<ApiResponse<SabanaLinea[]>> {
  const { data, error } = await supabase.rpc('partner_sabana', {
    p_partner_id: params.partnerId ?? undefined,
    p_desde: params.desde ?? undefined,
    p_hasta: params.hasta ?? undefined,
  });
  if (error) return fail('PARTNER_SABANA', error.message, error);
  return ok((data ?? []) as unknown as SabanaLinea[]);
}

export interface SabanaAdjunto {
  id: string;
  filename_original: string;
  storage_path: string;
}

// Adjuntos de un movimiento (constancias). RLS: staff ve todo; el partner ve los
// de movimientos donde participa → sirve a gerencia y portal con la misma fn.
export async function fetchAdjuntosMovimiento(
  movimientoId: string,
): Promise<ApiResponse<SabanaAdjunto[]>> {
  const { data, error } = await supabase
    .from('movimiento_adjuntos')
    .select('id, filename_original, storage_path')
    .eq('movimiento_id', movimientoId)
    .order('uploaded_at', { ascending: false });
  if (error) return fail('SABANA_ADJ', error.message, error);
  return ok((data ?? []) as SabanaAdjunto[]);
}

// URL firmada de un adjunto de egreso (constancia) — el partner la usa en su sábana.
export async function urlAdjuntoMovimientoPartner(
  storagePath: string,
  segundos = 600,
): Promise<ApiResponse<string>> {
  const { data, error } = await supabase.storage
    .from('movimiento-adjuntos')
    .createSignedUrl(storagePath, segundos);
  if (error) return fail('MOVADJ_SIGN', error.message, error);
  return ok(data.signedUrl);
}

// ============================================================================
// DGG-295 F2B · Liquidación de la rendición (conceptos + pagos + estado machine)
// 100% aditivo: los pagos son egresos/transferencias reales con
// partner_id_atribucion = NULL → el devengado nunca los cuenta.
// ============================================================================
export type ConceptoTipo = 'utilidad_partner' | 'utilidad_gg' | 'reintegro_gg' | 'otro';
export type FlujoPago = 'egreso_tercero' | 'transferencia_entre_cuentas';

export interface RendicionConcepto {
  id: string;
  rendicion_id: string;
  tipo: ConceptoTipo;
  descripcion: string;
  monto: number;
  flujo: FlujoPago;
  caja_destino_id: string | null;
  orden: number;
  es_auto: boolean;
}

export interface RendicionPago {
  id: string;
  rendicion_id: string;
  concepto_id: string | null;
  monto: number;
  fecha: string;
  caja_id: string;
  flujo: FlujoPago;
  caja_destino_id: string | null;
  movimiento_id: string | null;
  transferencia_pair_id: string | null;
  descripcion: string | null;
  estado: 'activo' | 'revertido';
  motivo_reversion: string | null;
  revertido_at: string | null;
  // DGG-295 F2C · true = linkea un egreso YA existente (no creó movimiento nuevo).
  es_vinculado: boolean;
}

export interface LiquidacionData {
  conceptos: RendicionConcepto[];
  pagos: RendicionPago[];
  total_conceptos: number;
  total_pagado: number;
}

// raw-rpc: las RPCs nuevas aún no están en los types (mismo patrón que resumen_pago).
type RawRpcFn = (
  name: string,
  args?: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
function partnerRawRpc(): RawRpcFn {
  return (name, args) => (supabase.rpc as unknown as RawRpcFn).call(supabase, name, args);
}

function mapConcepto(r: unknown): RendicionConcepto {
  const o = r as Record<string, unknown>;
  return {
    id: String(o.id),
    rendicion_id: String(o.rendicion_id),
    tipo: (o.tipo as ConceptoTipo) ?? 'otro',
    descripcion: String(o.descripcion ?? ''),
    monto: Number(o.monto ?? 0),
    flujo: (o.flujo as FlujoPago) ?? 'egreso_tercero',
    caja_destino_id: (o.caja_destino_id as string | null) ?? null,
    orden: Number(o.orden ?? 0),
    es_auto: Boolean(o.es_auto),
  };
}

function mapPago(r: unknown): RendicionPago {
  const o = r as Record<string, unknown>;
  return {
    id: String(o.id),
    rendicion_id: String(o.rendicion_id),
    concepto_id: (o.concepto_id as string | null) ?? null,
    monto: Number(o.monto ?? 0),
    fecha: String(o.fecha ?? ''),
    caja_id: String(o.caja_id),
    flujo: (o.flujo as FlujoPago) ?? 'egreso_tercero',
    caja_destino_id: (o.caja_destino_id as string | null) ?? null,
    movimiento_id: (o.movimiento_id as string | null) ?? null,
    transferencia_pair_id: (o.transferencia_pair_id as string | null) ?? null,
    descripcion: (o.descripcion as string | null) ?? null,
    estado: (o.estado as 'activo' | 'revertido') ?? 'activo',
    motivo_reversion: (o.motivo_reversion as string | null) ?? null,
    revertido_at: (o.revertido_at as string | null) ?? null,
    es_vinculado: Boolean(o.es_vinculado),
  };
}

export async function getLiquidacion(
  rendicionId: string,
): Promise<ApiResponse<LiquidacionData>> {
  const { data, error } = await partnerRawRpc()('partner_rendicion_liquidacion_get', {
    p_rendicion_id: rendicionId,
  });
  if (error) return fail('PREND_LIQ_GET', error.message, error);
  const j = (data ?? {}) as Record<string, unknown>;
  return ok({
    conceptos: ((j.conceptos ?? []) as unknown[]).map(mapConcepto),
    pagos: ((j.pagos ?? []) as unknown[]).map(mapPago),
    total_conceptos: Number(j.total_conceptos ?? 0),
    total_pagado: Number(j.total_pagado ?? 0),
  });
}

// DGG-295 · Invariante de cierre "la caja del partner debería proyectar $0".
// CHECK informativo (no candado): se muestra en el panel de liquidación.
export interface CierreCheck {
  sin_caja: boolean;
  caja_snapshot: number | null;
  caja_viva: number | null;
  conceptos_total: number;
  pagado_total: number;
  pendiente: number;
  pendiente_gg: number;
  caja_proyectada_post: number | null;
  ok_cierre: boolean | null;
}

export async function getCierreCheck(
  rendicionId: string,
): Promise<ApiResponse<CierreCheck>> {
  const { data, error } = await partnerRawRpc()('partner_rendicion_cierre_check', {
    p_rendicion_id: rendicionId,
  });
  if (error) return fail('PREND_CIERRE_CHECK', error.message, error);
  const j = (data ?? {}) as Record<string, unknown>;
  return ok({
    sin_caja: Boolean(j.sin_caja),
    caja_snapshot: j.caja_snapshot == null ? null : Number(j.caja_snapshot),
    caja_viva: j.caja_viva == null ? null : Number(j.caja_viva),
    conceptos_total: Number(j.conceptos_total ?? 0),
    pagado_total: Number(j.pagado_total ?? 0),
    pendiente: Number(j.pendiente ?? 0),
    pendiente_gg: Number(j.pendiente_gg ?? 0),
    caja_proyectada_post: j.caja_proyectada_post == null ? null : Number(j.caja_proyectada_post),
    ok_cierre: j.ok_cierre == null ? null : Boolean(j.ok_cierre),
  });
}

export async function seedConceptos(rendicionId: string): Promise<ApiResponse<number>> {
  const { data, error } = await partnerRawRpc()('partner_rendicion_conceptos_seed', {
    p_rendicion_id: rendicionId,
  });
  if (error) return fail('PREND_SEED', error.message, error);
  return ok(Number(data ?? 0));
}

export interface ConceptoUpsertInput {
  rendicionId: string;
  conceptoId?: string | null;
  tipo: ConceptoTipo;
  descripcion: string;
  monto: number;
  flujo: FlujoPago;
  cajaDestinoId?: string | null;
  orden?: number;
}

export async function upsertConcepto(
  input: ConceptoUpsertInput,
): Promise<ApiResponse<string>> {
  const { data, error } = await partnerRawRpc()('partner_rendicion_concepto_upsert', {
    p_rendicion_id: input.rendicionId,
    p_concepto_id: input.conceptoId ?? null,
    p_tipo: input.tipo,
    p_descripcion: input.descripcion,
    p_monto: input.monto,
    p_flujo: input.flujo,
    p_caja_destino_id: input.cajaDestinoId ?? null,
    p_orden: input.orden ?? 0,
  });
  if (error) return fail('PREND_CONCEPTO_UPSERT', error.message, error);
  return ok(String(data ?? ''));
}

export async function deleteConcepto(conceptoId: string): Promise<ApiResponse<true>> {
  const { error } = await partnerRawRpc()('partner_rendicion_concepto_delete', {
    p_concepto_id: conceptoId,
  });
  if (error) return fail('PREND_CONCEPTO_DEL', error.message, error);
  return ok(true);
}

export interface RegistrarPagoInput {
  rendicionId: string;
  conceptoId?: string | null;
  monto: number;
  fecha?: string | null;
  flujo: FlujoPago;
  cajaDestinoId?: string | null;
  descripcionSufijo?: string | null;
}

export async function registrarPago(
  input: RegistrarPagoInput,
): Promise<ApiResponse<string>> {
  const { data, error } = await partnerRawRpc()('partner_rendicion_registrar_pago', {
    p_rendicion_id: input.rendicionId,
    p_concepto_id: input.conceptoId ?? null,
    p_monto: input.monto,
    p_fecha: input.fecha ?? null,
    p_flujo: input.flujo,
    p_caja_destino_id: input.cajaDestinoId ?? null,
    p_descripcion_sufijo: input.descripcionSufijo ?? null,
  });
  if (error) return fail('PREND_PAGO', error.message, error);
  return ok(String(data ?? ''));
}

export async function revertirPago(
  pagoId: string,
  motivo?: string | null,
): Promise<ApiResponse<true>> {
  const { error } = await partnerRawRpc()('partner_rendicion_revertir_pago', {
    p_pago_id: pagoId,
    p_motivo: motivo ?? null,
  });
  if (error) return fail('PREND_PAGO_REV', error.message, error);
  return ok(true);
}

// Devuelve ok(true) si reabrió; ok(false) si está bloqueada por pagos activos
// (para que la UI ofrezca el modal de reversión). Otros errores → fail.
export async function reabrirRendicion(
  rendicionId: string,
): Promise<ApiResponse<boolean>> {
  const { error } = await partnerRawRpc()('partner_rendicion_reabrir', {
    p_rendicion_id: rendicionId,
  });
  if (error) {
    const bloqueada =
      error.code === 'P0001' || /asentado|revertilos/i.test(error.message);
    if (bloqueada) return ok(false);
    return fail('PREND_REABRIR', error.message, error);
  }
  return ok(true);
}

// DGG-295 F2C · Egresos reales de la caja del partner, sin vincular, para el
// guardrail anti doble-pago + el picker de "vincular pago existente".
export interface EgresoVinculable {
  id: string;
  fecha: string;
  monto: number;
  descripcion: string | null;
}

export async function getEgresosVinculables(
  rendicionId: string,
): Promise<ApiResponse<EgresoVinculable[]>> {
  const { data, error } = await partnerRawRpc()(
    'partner_rendicion_egresos_vinculables',
    { p_rendicion_id: rendicionId },
  );
  if (error) return fail('PREND_VINCULABLES', error.message, error);
  const arr = (data ?? []) as unknown[];
  return ok(
    arr.map((r) => {
      const o = r as Record<string, unknown>;
      return {
        id: String(o.id),
        fecha: String(o.fecha ?? ''),
        monto: Number(o.monto ?? 0),
        descripcion: (o.descripcion as string | null) ?? null,
      } satisfies EgresoVinculable;
    }),
  );
}

// Vincula un egreso YA asentado a un concepto (no crea un movimiento nuevo).
export async function linkearPagoExistente(input: {
  rendicionId: string;
  conceptoId: string;
  movimientoId: string;
}): Promise<ApiResponse<string>> {
  const { data, error } = await partnerRawRpc()(
    'partner_rendicion_linkear_pago_existente',
    {
      p_rendicion_id: input.rendicionId,
      p_concepto_id: input.conceptoId,
      p_movimiento_id: input.movimientoId,
    },
  );
  if (error) return fail('PREND_LINKEAR', error.message, error);
  return ok(String(data ?? ''));
}

// ============================================================================
// Helpers UI
// ============================================================================
export function fmtPct(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return `${Number(n).toFixed(n % 1 === 0 ? 0 : 2)}%`;
}

export function fmtMoneda(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 2,
  }).format(Number(n));
}
