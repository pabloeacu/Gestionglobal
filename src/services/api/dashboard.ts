import { supabase } from '@/lib/supabase';
import { fail, ok, type ApiResponse } from '@/lib/errors';
import { toISODate } from '@/lib/dates';

// Forma del JSONB devuelto por public.kpis_dashboard_global. Mantenido en
// sync con supabase/migrations/0033_kpis_dashboard.sql.
export interface DashboardKpis {
  facturado_periodo: number;
  cobrado_periodo: number;
  deuda_total: number;
  admins_morosos: number;
  tramites_abiertos: number;
  vencimientos_proximos: number;
  // DGG-249 · patrimonial: pasivo (obligaciones de egreso por pagar) + egreso devengado/pagado del período.
  pasivo_total: number;
  egreso_devengado_periodo: number;
  egreso_pagado_periodo: number;
  serie_facturado: Array<{ fecha: string; facturado: number }>;
}

// Llama a la RPC kpis_dashboard_global. Los types regenerados no la
// conocen todavía (la migración acaba de aplicarse), así que casteamos a
// un caller crudo en vez de "as any" diseminado.
type RawRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>;

// DGG-34 R4 sweep · capitalización RPC `gerencia_alarmas_hoy`
// (AlarmasHoyWidget.tsx).
export interface AlarmaHoyRow {
  id: string;
  tramite_id: string;
  tramite_codigo: string | null;
  tramite_titulo: string | null;
  descripcion: string | null;
  alerta_en: string; // ISO
  dias_vencido: number;
  administracion_nombre: string | null;
  // permitir campos extra sin romper TS si la RPC evoluciona
  [k: string]: unknown;
}

export async function listarAlarmasHoy(): Promise<ApiResponse<AlarmaHoyRow[]>> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.rpc as any)('gerencia_alarmas_hoy');
  if (error) return fail('ALARMAS_HOY', error.message, error);
  return ok((data ?? []) as unknown as AlarmaHoyRow[]);
}

export async function getDashboardGlobal(
  diasAtras = 30,
): Promise<ApiResponse<DashboardKpis>> {
  const desde = new Date();
  desde.setDate(desde.getDate() - diasAtras);
  const desdeStr = toISODate(desde);

  const rpc: RawRpc = (name, args) =>
    (supabase.rpc as unknown as RawRpc).call(supabase, name, args);

  const { data, error } = await rpc('kpis_dashboard_global', {
    p_desde: desdeStr,
  });
  if (error) return fail('DASH_KPIS', error.message, error);
  return ok(data as DashboardKpis);
}

// DGG-153 · banner "Listo para cerrar" del Inicio de gerencia. Espejo del gate
// del asistente de cierre (TrackingDetailPage) y del aviso por mail/campanita
// (mig 0453): matrículas con el plazo de gracia terminado y el trámite todavía
// abierto. La RPC se auto-gatea a staff (regla 2).
export interface ListoParaCerrarRow {
  matricula_id: string;
  tramite_id: string;
  curso_titulo: string | null;
  cliente_nombre: string;
  matricula_estado: string;
  listo_desde: string; // ISO
}

export async function fetchListoParaCerrar(): Promise<
  ApiResponse<ListoParaCerrarRow[]>
> {
  const { data, error } = await supabase.rpc('dashboard_listo_para_cerrar');
  if (error) return fail('LISTO_CERRAR', error.message, error);
  return ok((data ?? []) as ListoParaCerrarRow[]);
}

// DGG-166 · egresados de cursos SIN emisión automática de certificado (p. ej. el
// curso CABA, cuya certificación depende de terceros): completaron todas las
// condiciones pero el cert no se emite solo → gerencia debe gestionarlo.
export interface EgresadoSinCertRow {
  matricula_id: string;
  curso_id: string;
  curso_titulo: string | null;
  alumno_nombre: string;
  egreso_desde: string; // ISO
  // DGG-279: si el curso lo certifica un tercero (p.ej. 'GESTAR'), el banner
  // ofrece "Certificado entregado" en la línea; si es NULL, es un cert que emite GG.
  cert_entidad_externa: string | null;
}

export async function fetchEgresadosSinCert(): Promise<
  ApiResponse<EgresadoSinCertRow[]>
> {
  const { data, error } = await supabase.rpc('dashboard_egresados_sin_cert');
  if (error) return fail('EGRESADOS_SIN_CERT', error.message, error);
  return ok((data ?? []) as EgresadoSinCertRow[]);
}
