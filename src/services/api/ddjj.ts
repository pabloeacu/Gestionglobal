// ============================================================================
// services/api/ddjj.ts · Credenciales del Portal de DDJJ (misgestiones.com.ar) — DGG-243.
//
// Fuente ÚNICA: public.credenciales_regulatorias (store cifrado, plataforma='ddjj').
// La contraseña viaja al front SÓLO en el reveal explícito del dueño/staff; nunca en
// el meta ni en un select('*'). Toda lectura/escritura por RPC SECURITY DEFINER.
// Regla 4: nunca supabase.from() en componentes — usar este módulo.
// ============================================================================
import { supabase } from '@/lib/supabase';
import { ok, fail, type ApiResponse } from '@/lib/errors';

const PLATAFORMA = 'ddjj';

// ─────────────────────────── Instructivos (asset público) ───────────────────────────
// DGG-291 · Hay DOS aplicativos de DDJJ y el cliente elige el período con una lengüeta
// en /portal/ddjj:
//   · 2022–2025 → misgestiones.com.ar (aplicativo ANTERIOR) · instructivo de 9 pasos.
//   · 2026      → ddjj.gstn.app       (aplicativo NUEVO)     · instructivo de 10 pasos.
// Las MISMAS credenciales sirven para los dos sitios (el que ya las tiene cargadas no
// necesita nada nuevo). El botón "Abrir el Portal" y el instructivo apuntan al destino
// que corresponde al período elegido.
//
// "Reemplazable": re-subir el PDF al MISMO path con upsert actualiza el instructivo para
// todos sin tocar código ni deployar (patrón guía de bienvenida).
export const INSTRUCTIVO_DDJJ_PATH = 'ddjj/instructivo-ddjj-rpac.pdf';
export const INSTRUCTIVO_DDJJ_2026_PATH = 'ddjj/instructivo-ddjj-rpac-2026.pdf';

function instructivoPublicUrl(path: string): string {
  return supabase.storage.from('formulario-descargas').getPublicUrl(path).data.publicUrl;
}
/** Instructivo del aplicativo ANTERIOR (DDJJ 2022–2025 · misgestiones.com.ar). */
export function instructivoDdjjUrl(): string { return instructivoPublicUrl(INSTRUCTIVO_DDJJ_PATH); }
/** Instructivo del aplicativo NUEVO (DDJJ 2026 · ddjj.gstn.app). */
export function instructivoDdjj2026Url(): string { return instructivoPublicUrl(INSTRUCTIVO_DDJJ_2026_PATH); }

/** Portal externo de DDJJ — aplicativo ANTERIOR (ejercicios 2022 a 2025). */
export const PORTAL_DDJJ_URL = 'https://misgestiones.com.ar/login';
/** Portal externo de DDJJ — aplicativo NUEVO (ejercicio 2026 en adelante). */
export const PORTAL_DDJJ_2026_URL = 'https://ddjj.gstn.app/';

// ─────────────────────────── Períodos de presentación (lengüetas del portal) ───────────────────────────
export type DdjjPeriodoId = '2022_2025' | '2026';
export interface DdjjPeriodo {
  id: DdjjPeriodoId;
  /** Etiqueta de la lengüeta (sólo los años). */
  anios: string;
  /** Subtítulo chico de la lengüeta. */
  sublabel: string;
  /** Texto para el aviso de confirmación ("del año 2026" / "de los años 2022 a 2025"). */
  descripcion: string;
  portalUrl: string;
  /** Host visible (sin https) para el copy del launcher/aviso. */
  portalHost: string;
  instructivoUrl: () => string;
  /** Cantidad de pasos del aplicativo (para el copy del instructivo). */
  pasos: number;
  /** DGG-291 · mes/año de la última revisión del instructivo (señal de vigencia al cliente). */
  instructivoActualizado: string;
}
const DDJJ_PERIODO_2022_2025: DdjjPeriodo = {
  id: '2022_2025', anios: '2022–2025', sublabel: 'Aplicativo anterior',
  descripcion: 'de los años 2022 a 2025',
  portalUrl: PORTAL_DDJJ_URL, portalHost: 'misgestiones.com.ar',
  instructivoUrl: instructivoDdjjUrl, pasos: 9,
  instructivoActualizado: 'noviembre 2025',
};
const DDJJ_PERIODO_2026: DdjjPeriodo = {
  id: '2026', anios: '2026', sublabel: 'Aplicativo nuevo',
  descripcion: 'del año 2026',
  portalUrl: PORTAL_DDJJ_2026_URL, portalHost: 'ddjj.gstn.app',
  instructivoUrl: instructivoDdjj2026Url, pasos: 10,
  instructivoActualizado: 'diciembre 2026',
};
export const DDJJ_PERIODOS: readonly DdjjPeriodo[] = [DDJJ_PERIODO_2022_2025, DDJJ_PERIODO_2026];
/** Default: el ejercicio vigente (2026). */
export const DDJJ_PERIODO_DEFAULT: DdjjPeriodoId = '2026';
/** Resuelve el período por id (type-safe, sin index access). */
export function getDdjjPeriodo(id: DdjjPeriodoId): DdjjPeriodo {
  return id === '2022_2025' ? DDJJ_PERIODO_2022_2025 : DDJJ_PERIODO_2026;
}
/** El "otro" período (para el aviso: "cambiá a la lengüeta X"). */
export function otroDdjjPeriodo(id: DdjjPeriodoId): DdjjPeriodo {
  return id === '2022_2025' ? DDJJ_PERIODO_2026 : DDJJ_PERIODO_2022_2025;
}

export type CredencialEstado = 'borrador' | 'propuesto' | 'publicado' | 'descartado';

export interface CredencialMeta {
  existe: boolean;
  usuario: string | null;
  tienePassword: boolean;
  estado: CredencialEstado | null;
  updatedAt: string | null;
  /** F3 · hay una propuesta de gestoría en curso (sin exponer el secreto). Para el
   *  cliente marca "estamos preparando tu acceso" aunque todavía no esté publicada. */
  pendiente: boolean;
  /** DGG-253 · mostrar el banner del dashboard "credenciales DDJJ cargadas": está
   *  publicada con usuario+password y el cliente todavía no lo cerró (X ni primer ingreso). */
  bannerPendiente: boolean;
  /** DGG-293 · quién cargó la credencial vigente — para el badge de la ficha de gerencia
   *  ("cargada por el cliente"). gerencia | gestoria | cliente_portal | carga_masiva | null. */
  origen: string | null;
}

/** Carga/edición directa por GERENCIA (staff). Deja la credencial 'publicado'.
 *  usuario/password vacíos = no se tocan (COALESCE server-side). */
export async function setCredencialDdjj(input: {
  administracionId: string;
  usuario?: string | null;
  password?: string | null;
}): Promise<ApiResponse<void>> {
  const { error } = await supabase.rpc('credencial_reg_set', {
    p_administracion_id: input.administracionId,
    p_plataforma: PLATAFORMA,
    p_usuario: input.usuario ?? '',
    p_password: input.password ?? '',
  });
  if (error) return fail('CREDENCIAL_DDJJ_SET', error.message, error);
  return ok(undefined);
}

/** Metadata (SIN contraseña): usuario + si tiene password + estado. Dueño o staff (R12). */
export async function getCredencialDdjjMeta(administracionId: string): Promise<ApiResponse<CredencialMeta>> {
  const { data, error } = await supabase.rpc('credencial_reg_meta', {
    p_administracion_id: administracionId,
    p_plataforma: PLATAFORMA,
  });
  if (error) return fail('CREDENCIAL_DDJJ_META', error.message, error);
  const r = (data ?? {}) as {
    existe?: boolean; usuario?: string | null; tiene_password?: boolean;
    estado?: string | null; updated_at?: string | null; pendiente?: boolean;
    banner_pendiente?: boolean; origen?: string | null;
  };
  return ok({
    existe: !!r.existe,
    usuario: r.usuario ?? null,
    tienePassword: !!r.tiene_password,
    estado: (r.estado as CredencialEstado | null) ?? null,
    updatedAt: r.updated_at ?? null,
    pendiente: !!r.pendiente,
    bannerPendiente: !!r.banner_pendiente,
    origen: r.origen ?? null,
  });
}

/** DGG-293 · AUTO-CARGA de credenciales del Portal de DDJJ por el PROPIO CLIENTE (dueño),
 *  desde /portal/ddjj. Escribe en la MISMA tabla única (credenciales_regulatorias) que ve
 *  el launcher, la ficha de gerencia y el banner — vía RPC owner-gated (R12). Publica directo
 *  y sella los avisos (el cliente no se auto-avisa). Gemela de setCredencialDdjj pero sin
 *  gate de staff: la RPC exige que sea su propia administración. Ambos campos obligatorios. */
export async function autocargarCredencialDdjj(input: {
  administracionId: string;
  usuario: string;
  password: string;
}): Promise<ApiResponse<void>> {
  const { error } = await supabase.rpc('credencial_reg_autocargar', {
    p_administracion_id: input.administracionId,
    p_usuario: input.usuario,
    p_password: input.password,
  });
  if (error) return fail('CREDENCIAL_DDJJ_AUTOCARGAR', error.message, error);
  return ok(undefined);
}

/** DGG-253 · Cierra el banner "credenciales DDJJ cargadas" (X del banner o primer
 *  ingreso a /portal/ddjj). Persiste cross-device (aviso_banner_visto_at). Dueño o staff. */
export async function descartarBannerDdjj(administracionId: string): Promise<ApiResponse<void>> {
  const { error } = await supabase.rpc('credencial_ddjj_banner_descartar', {
    p_administracion_id: administracionId,
  });
  if (error) return fail('CREDENCIAL_DDJJ_BANNER_DESCARTAR', error.message, error);
  return ok(undefined);
}

/** DGG-290 (F1) → DGG-292 (reporte JL #4) · TODAS las DDJJ presentadas del cliente
 *  (acuse VISIBLE, no el cierre administrativo), cada una con su `periodo`, SIN límite.
 *  La "verdad de servidor" es tener un acuse visible; el tenant se deriva del
 *  `auth.uid()` server-side (no recibe admin_id). La página filtra por lengüeta en
 *  memoria (R19) para que el banner "presentada" apunte a la DDJJ del AÑO que el
 *  cliente está mirando — antes la RPC singular devolvía "la última" y el banner
 *  siempre aterrizaba ahí, dejando las otras presentaciones inalcanzables. */
export interface DdjjPresentadaItem {
  tramite_id: string;
  periodo: string | null;
  presentada_at: string | null;
}
export async function fetchDdjjPresentadasCliente(): Promise<ApiResponse<DdjjPresentadaItem[]>> {
  const { data, error } = await supabase.rpc('cliente_ddjj_presentadas');
  if (error) return fail('CLIENTE_DDJJ_PRESENTADAS', error.message, error);
  return ok((data as unknown as DdjjPresentadaItem[]) ?? []);
}

/** Mapea el período (año) de una gestión DDJJ a la lengüeta del portal:
 *  2022–2025 → aplicativo anterior (misgestiones) · 2026+ → aplicativo nuevo (ddjj.gstn.app). */
export function periodoLenguetaId(periodo: string | null | undefined): DdjjPeriodoId | null {
  if (!periodo) return null;
  const y = parseInt(periodo, 10);
  if (!Number.isFinite(y)) return null;
  return y >= 2026 ? '2026' : '2022_2025';
}

/** Revela la contraseña descifrada on-demand (dueño o staff). Auditado server-side. */
export async function revelarCredencialDdjj(administracionId: string): Promise<ApiResponse<string | null>> {
  const { data, error } = await supabase.rpc('credencial_reg_revelar', {
    p_administracion_id: administracionId,
    p_plataforma: PLATAFORMA,
  });
  if (error) return fail('CREDENCIAL_DDJJ_REVELAR', error.message, error);
  return ok((data as string | null) ?? null);
}

/** Borra el usuario+contraseña DDJJ del cliente (staff). Gated/auditado server-side
 *  (credencial_reg_borrar, R12). Repone la capacidad de LIMPIAR — `setCredencialDdjj`
 *  con vacío CONSERVA (COALESCE), no borra. Gemelo de `setClaveArca(id, null)`. */
export async function borrarCredencialDdjj(administracionId: string): Promise<ApiResponse<void>> {
  const { error } = await supabase.rpc('credencial_reg_borrar', {
    p_administracion_id: administracionId,
    p_plataforma: PLATAFORMA,
  });
  if (error) return fail('CREDENCIAL_DDJJ_BORRAR', error.message, error);
  return ok(undefined);
}

// ============================================================================
// F2b · Carril de PROPUESTA de gestoría + MODERACIÓN (gemelo del otorgamiento).
// El secreto propuesto vive en credenciales_regulatorias.prop_* (cifrado); NUNCA
// en el tracking. La gestoría propone (por token, ver accesoExterno.ts) y gerencia
// modera: publicar (con edición opcional) / descartar.
// ============================================================================

/** Una propuesta de credenciales pendiente de moderación (sin contraseñas). */
export interface CredencialModeracionPendiente {
  administracionId: string;
  plataforma: 'ddjj' | 'arca';
  adminNombre: string | null;
  propTramiteId: string | null;
  propTramiteCodigo: string | null;
  propUsuario: string | null;
  propTienePassword: boolean;
  propOrigen: string | null;
  propPor: string | null;
  propAt: string | null;
  /** Lo PUBLICADO hoy (lo que ve el cliente); null si todavía no hay publicada. */
  actualUsuario: string | null;
  actualTienePassword: boolean;
  actualEstado: CredencialEstado | null;
}

/** Cola de propuestas de credenciales pendientes de moderación (staff). Sin contraseñas. */
export async function fetchCredencialModeracionPendientes(): Promise<ApiResponse<CredencialModeracionPendiente[]>> {
  const { data, error } = await supabase.rpc('credencial_reg_moderacion_pendientes');
  if (error) return fail('CREDENCIAL_MOD_PENDIENTES', error.message, error);
  const rows = (data ?? []) as Array<{
    administracion_id: string; plataforma: string; admin_nombre: string | null;
    prop_tramite_id: string | null; prop_tramite_codigo: string | null;
    prop_usuario: string | null; prop_tiene_password: boolean;
    prop_origen: string | null; prop_por: string | null; prop_at: string | null;
    actual_usuario: string | null; actual_tiene_password: boolean; actual_estado: string | null;
  }>;
  return ok(rows.map((r) => ({
    administracionId: r.administracion_id,
    plataforma: (r.plataforma as 'ddjj' | 'arca'),
    adminNombre: r.admin_nombre ?? null,
    propTramiteId: r.prop_tramite_id ?? null,
    propTramiteCodigo: r.prop_tramite_codigo ?? null,
    propUsuario: r.prop_usuario ?? null,
    propTienePassword: !!r.prop_tiene_password,
    propOrigen: r.prop_origen ?? null,
    propPor: r.prop_por ?? null,
    propAt: r.prop_at ?? null,
    actualUsuario: r.actual_usuario ?? null,
    actualTienePassword: !!r.actual_tiene_password,
    actualEstado: (r.actual_estado as CredencialEstado | null) ?? null,
  })));
}

/** Modera una propuesta: 'publicar' (prop→ficha, con edición opcional) o 'descartar'. Staff. */
export async function moderarCredencial(input: {
  administracionId: string;
  plataforma?: 'ddjj' | 'arca';
  accion: 'publicar' | 'descartar';
  usuario?: string | null;
  password?: string | null;
}): Promise<ApiResponse<void>> {
  const { error } = await supabase.rpc('credencial_reg_moderar', {
    p_administracion_id: input.administracionId,
    p_plataforma: input.plataforma ?? PLATAFORMA,
    p_accion: input.accion,
    // DEFAULT NULL server-side → omitir (undefined) equivale a NULL ("usar la propuesta tal cual").
    p_usuario: input.usuario ?? undefined,
    p_password: input.password ?? undefined,
  });
  if (error) return fail('CREDENCIAL_MODERAR', error.message, error);
  return ok(undefined);
}

/** Revela la contraseña PROPUESTA (staff-only) para verificarla antes de publicar. Auditado. */
export async function revelarPropuestaCredencial(
  administracionId: string,
  plataforma: 'ddjj' | 'arca' = PLATAFORMA,
): Promise<ApiResponse<string | null>> {
  const { data, error } = await supabase.rpc('credencial_reg_revelar_propuesta', {
    p_administracion_id: administracionId,
    p_plataforma: plataforma,
  });
  if (error) return fail('CREDENCIAL_REVELAR_PROP', error.message, error);
  return ok((data as string | null) ?? null);
}
