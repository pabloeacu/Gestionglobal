import { supabase } from '@/lib/supabase';
import { ok, fail, toApiError, type ApiResponse } from '@/lib/errors';
import type { Database } from '@/types/database';

// =============================================================================
// DGG-244 · LexPH — hub editorial (CMS de gerencia). Capa de servicio (R4).
//
// Fase 1: carga manual por staff (gerente/operador). Las tablas son staff-only
// (RLS); la lectura pública (anon) se habilita en una fase posterior detrás de
// un flag config_global + noindex. El cuerpo es HTML del editor TipTap y se
// sanitiza con DOMPurify al renderizar (ver componentes de LexPH).
//
// Guardar artículo + etiquetas es multi-tabla → va por la RPC SECURITY DEFINER
// `lexph_articulo_guardar` (R5). El resto (tags sueltos, borrado de artículo con
// cascada de etiquetas) es single-table y va directo, gateado por la policy RLS.
// =============================================================================

export type LexphArticulo = Database['public']['Tables']['lexph_articulos']['Row'];
export type LexphTag = Database['public']['Tables']['lexph_tags']['Row'];

export type LexphTipo = 'fallo' | 'normativa' | 'internacional' | 'insight';
export type LexphEstado = 'borrador' | 'publicado';
export type LexphTagTipo = 'materia' | 'jurisdiccion';

// Fuente citable de un artículo (forma del jsonb `fuentes`).
export interface LexphFuente {
  cita: string;
  url?: string | null;
}

// Artículo + sus etiquetas resueltas (para grilla / detalle / render público).
export interface LexphArticuloConTags extends LexphArticulo {
  tags: LexphTag[];
}

// Payload de guardado desde el CMS.
export interface GuardarArticuloInput {
  id?: string | null;
  tipo: LexphTipo;
  estado: LexphEstado;
  titulo: string;
  slug: string;
  resumen?: string | null;
  cuerpo?: string | null;
  campos?: Record<string, unknown> | null;
  fuentes?: LexphFuente[] | null;
  tagIds?: string[];
  imagenUrl?: string | null;
  imagenAlt?: string | null;
}

// ---------------------------------------------------------------------------
// Slug: normaliza a [a-z0-9-] (NFKD + sin diacríticos). Determinístico, estable.
// ---------------------------------------------------------------------------
export function slugify(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // diacríticos
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

// Forma del embebido que devuelve PostgREST para las etiquetas.
type ArticuloTagEmbed = {
  lexph_tags: LexphTag | null;
};

function mapArticuloConTags(
  row: LexphArticulo & { lexph_articulo_tags?: ArticuloTagEmbed[] | null },
): LexphArticuloConTags {
  const tags = (row.lexph_articulo_tags ?? [])
    .map((t) => t.lexph_tags)
    .filter((t): t is LexphTag => t !== null)
    .sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre));
  const { lexph_articulo_tags: _omit, ...rest } = row;
  void _omit;
  return { ...(rest as LexphArticulo), tags };
}

// ---------------------------------------------------------------------------
// ARTÍCULOS
// ---------------------------------------------------------------------------

// Universo COMPLETO (todos los estados) — los KPIs y filtros se calculan en
// memoria sobre este dataset (R19). No filtrar por estado en el backend.
export async function listArticulos(): Promise<ApiResponse<LexphArticuloConTags[]>> {
  try {
    const { data, error } = await supabase
      .from('lexph_articulos')
      .select('*, lexph_articulo_tags(lexph_tags(*))')
      .order('created_at', { ascending: false });
    if (error) throw error;
    const rows = (data ?? []) as Array<
      LexphArticulo & { lexph_articulo_tags?: ArticuloTagEmbed[] | null }
    >;
    return ok(rows.map(mapArticuloConTags));
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}

export async function getArticulo(
  id: string,
): Promise<ApiResponse<LexphArticuloConTags>> {
  try {
    const { data, error } = await supabase
      .from('lexph_articulos')
      .select('*, lexph_articulo_tags(lexph_tags(*))')
      .eq('id', id)
      .single();
    if (error) throw error;
    return ok(
      mapArticuloConTags(
        data as LexphArticulo & { lexph_articulo_tags?: ArticuloTagEmbed[] | null },
      ),
    );
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}

export async function guardarArticulo(
  input: GuardarArticuloInput,
): Promise<ApiResponse<string>> {
  try {
    // pg-meta tipa `p_campos`/`p_fuentes` como Json; casteamos el objeto completo
    // al tipo Args generado a través de `unknown` (patrón del repo para RPCs).
    const args = {
      p_tipo: input.tipo,
      p_estado: input.estado,
      p_titulo: input.titulo,
      p_slug: input.slug,
      p_resumen: input.resumen ?? null,
      p_cuerpo: input.cuerpo ?? null,
      p_campos: input.campos ?? {},
      p_fuentes: input.fuentes ?? [],
      p_tag_ids: input.tagIds ?? [],
      p_imagen_url: input.imagenUrl ?? null,
      p_imagen_alt: input.imagenAlt ?? null,
      p_id: input.id ?? undefined,
    } as unknown as Database['public']['Functions']['lexph_articulo_guardar']['Args'];
    const { data, error } = await supabase.rpc('lexph_articulo_guardar', args);
    if (error) throw error;
    return ok(String(data));
  } catch (e) {
    const err = toApiError(e);
    // Código propio para que humanizeError use el mensaje del server (slug dup, etc.).
    return fail('LEXPH_GUARDAR', err.message, err.details);
  }
}

export async function eliminarArticulo(id: string): Promise<ApiResponse<null>> {
  try {
    const { error } = await supabase.from('lexph_articulos').delete().eq('id', id);
    if (error) throw error;
    return ok(null);
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}

// ---------------------------------------------------------------------------
// EDICIONES (volúmenes) · DGG-244 F2b
// El digest (intro/resumen/tendencias/editorial) es POR EDICIÓN y se pisa; las notas
// se acumulan (edicion_id = edición de debut, auto-asignada por trigger al publicar).
// Guardar/cerrar = RPC SECURITY DEFINER staff-only (R5).
// ---------------------------------------------------------------------------
export type LexphEdicion = Database['public']['Tables']['lexph_ediciones']['Row'];

export interface LexphDigestBulletInput {
  titulo: string;
  texto: string;
}
export interface LexphDigestTendenciaInput {
  materia: string;
  texto: string;
}
export interface LexphEditorialInput {
  kicker?: string;
  titulo?: string;
  cuerpo?: string;
}
export interface GuardarEdicionInput {
  id: string;
  tituloInterno?: string | null;
  intro?: string | null;
  resumen: LexphDigestBulletInput[];
  tendencias: LexphDigestTendenciaInput[];
  editorial: LexphEditorialInput;
  destacadoArticuloId?: string | null;
}

// Edición EN CURSO (mayor seq) para el CMS. null si no es staff / no hay ediciones.
export async function getEdicionActualStaff(): Promise<ApiResponse<LexphEdicion | null>> {
  try {
    const { data, error } = await supabase.rpc('lexph_edicion_actual_staff');
    if (error) throw error;
    return ok((data ?? null) as unknown as LexphEdicion | null);
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}

export async function guardarEdicion(input: GuardarEdicionInput): Promise<ApiResponse<string>> {
  try {
    const args = {
      p_id: input.id,
      p_titulo_interno: input.tituloInterno ?? null,
      p_intro: input.intro ?? null,
      p_resumen: input.resumen ?? [],
      p_tendencias: input.tendencias ?? [],
      p_editorial: input.editorial ?? {},
      p_destacado_articulo_id: input.destacadoArticuloId ?? null,
    } as unknown as Database['public']['Functions']['lexph_edicion_guardar']['Args'];
    const { data, error } = await supabase.rpc('lexph_edicion_guardar', args);
    if (error) throw error;
    return ok(String(data));
  } catch (e) {
    const err = toApiError(e);
    return fail('LEXPH_EDICION_GUARDAR', err.message, err.details);
  }
}

// Cierra la edición en curso y abre la próxima (devuelve la nueva).
export async function cerrarEdicion(id: string): Promise<ApiResponse<LexphEdicion>> {
  try {
    const { data, error } = await supabase.rpc('lexph_edicion_cerrar', { p_id: id });
    if (error) throw error;
    return ok(data as unknown as LexphEdicion);
  } catch (e) {
    const err = toApiError(e);
    return fail('LEXPH_EDICION_CERRAR', err.message, err.details);
  }
}

// Envía el newsletter (teaser) de una edición a los suscriptores confirmados. Staff.
export interface LexphNewsletterResult {
  enviados: number;
  reenvio: boolean;
}
export async function enviarNewsletter(edicionId: string): Promise<ApiResponse<LexphNewsletterResult>> {
  try {
    const { data, error } = await supabase.rpc('lexph_newsletter_enviar', { p_edicion_id: edicionId });
    if (error) throw error;
    const d = data as { enviados?: number; reenvio?: boolean } | null;
    return ok({ enviados: Number(d?.enviados ?? 0), reenvio: Boolean(d?.reenvio) });
  } catch (e) {
    const err = toApiError(e);
    return fail('LEXPH_NEWSLETTER', err.message, err.details);
  }
}

// Envía el newsletter de una edición a una lista de mails ESPECÍFICOS (ad-hoc). Staff.
// Asegura un suscriptor por mail (hermético), saltea suprimidos, encola con goteo.
export async function enviarNewsletterEspecifico(
  edicionId: string,
  emails: string[],
): Promise<ApiResponse<{ enviados: number }>> {
  try {
    const { data, error } = await supabase.rpc('lexph_newsletter_enviar_especifico', {
      p_edicion_id: edicionId,
      p_emails: emails,
    });
    if (error) throw error;
    const d = data as { enviados?: number } | null;
    return ok({ enviados: Number(d?.enviados ?? 0) });
  } catch (e) {
    const err = toApiError(e);
    return fail('LEXPH_NEWSLETTER_ESPECIFICO', err.message, err.details);
  }
}

// Conteo de suscriptores del newsletter (staff; tabla RLS staff-only). R19: universo completo.
export interface LexphSuscriptoresStats {
  total: number;
  confirmados: number;
  pendientes: number;
  /** DGG-257 · confirmados que REALMENTE reciben = confirmados − suprimidos por
   *  cualquier vía. Es el universo exacto del INSERT de lexph_newsletter_enviar, así
   *  que el estimado/confirm de envío no "miente" (§6-e aviso↔display). */
  confirmadosReciben: number;
}
export async function getSuscriptoresStats(): Promise<ApiResponse<LexphSuscriptoresStats>> {
  try {
    // R19 · universo COMPLETO. Antes hacía `.select('estado')` y contaba el array,
    // pero PostgREST corta en db-max-rows (1000) → sub-contaba cuando la base supera 1000
    // (p.ej. "1000 confirmados" con 3027 reales, y el diálogo de envío mentía el N° de
    // destinatarios). Conteo exacto con head:true: no transfiere filas y respeta RLS.
    const base = () => supabase.from('lexph_suscriptores').select('*', { count: 'exact', head: true });
    const [tot, conf, pend, reciben] = await Promise.all([
      base(),
      base().eq('estado', 'confirmado'),
      base().eq('estado', 'pendiente'),
      supabase.rpc('lexph_confirmados_reciben'), // neto de supresión (universo real del envío)
    ]);
    if (tot.error) throw tot.error;
    if (conf.error) throw conf.error;
    if (pend.error) throw pend.error;
    if (reciben.error) throw reciben.error;
    return ok({
      total: tot.count ?? 0,
      confirmados: conf.count ?? 0,
      pendientes: pend.count ?? 0,
      confirmadosReciben: Number(reciben.data ?? 0),
    });
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}

// Listado de suscriptores para gerencia (tabla RLS staff-only). R19: universo completo,
// filtros/paginación/KPIs en memoria. No exponemos tokens ni email_norm a la UI.
export interface LexphSuscriptorItem {
  id: string;
  email: string;
  estado: string; // 'pendiente' | 'confirmado' | 'baja'
  origen: string | null;
  created_at: string;
  confirmed_at: string | null;
  baja_at: string | null;
  // last_email_at (cooldown del opt-in) se removió del SELECT: ya no se muestra;
  // "último envío" real se calcula aparte vía getUltimoEnvioNewsletter (E-GG-327).
}
export async function listSuscriptores(): Promise<ApiResponse<LexphSuscriptorItem[]>> {
  try {
    // R19 · universo COMPLETO. PostgREST corta en db-max-rows (1000) por request, así que
    // paginamos por rangos hasta traer TODO (la página deriva KPIs/tabs/búsqueda/CSV de este
    // array en memoria; si quedaba capado en 1000, los contadores mentían y el buscador no
    // encontraba a nadie más allá de la fila 1000). Orden estable (created_at desc, id) para
    // que los rangos no se solapen. Tope de seguridad: más allá, conviene listado server-side.
    const PAGE = 1000;
    const MAX = 100000;
    const all: LexphSuscriptorItem[] = [];
    for (let from = 0; from <= MAX; from += PAGE) {
      const { data, error } = await supabase
        .from('lexph_suscriptores')
        .select('id,email,estado,origen,created_at,confirmed_at,baja_at')
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw error;
      const chunk = (data ?? []) as LexphSuscriptorItem[];
      all.push(...chunk);
      if (chunk.length < PAGE) break;
    }
    return ok(all);
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}

// DGG-256 · Baja MANUAL por gerencia de un suscriptor (para quien pidió la baja
// por fuera del link del mail). Setea estado='baja' + baja_at Y suprime el email
// en email_suppression (opt-out GLOBAL: corta el newsletter LexPH y toda otra vía).
// RPC staff-gated (is_staff) de la mig 0694; replica la baja self-service sin token.
export async function bajaSuscriptorLexph(id: string): Promise<ApiResponse<{ ok: boolean; email?: string; error?: string }>> {
  try {
    const { data, error } = await supabase.rpc('lexph_suscripcion_baja_staff', { p_id: id });
    if (error) throw error;
    return ok(data as unknown as { ok: boolean; email?: string; error?: string });
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}

// DGG-257 · REACTIVAR manual por gerencia (inverso de la baja). Quita el email de
// email_suppression Y lo devuelve a los envíos en todas las superficies, vía la RPC
// global `email_reactivar` (acá: lexph_suscriptores.estado='confirmado'+baja_at=NULL).
// Guarda de bloqueo duro: si la casilla está muerta (rebote/queja/inválida/descarte)
// devuelve {ok:false, error:'bloqueo_duro', motivo} — ese override se hace, consciente,
// en Configuración → Correos suprimidos. RPC staff-gated (is_staff) de la mig 0695.
export async function reactivarSuscriptorLexph(
  id: string,
): Promise<ApiResponse<{ ok: boolean; email?: string; error?: string; motivo?: string }>> {
  try {
    const { data, error } = await supabase.rpc('lexph_suscripcion_reactivar_staff', { p_id: id });
    if (error) throw error;
    return ok(data as unknown as { ok: boolean; email?: string; error?: string; motivo?: string });
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}

// DGG-257 (cierre display E-GG-281) · Para cada suscriptor LexPH cuyo email está
// en email_suppression (por CUALQUIER vía: baja en captación, rebote, queja,
// descarte), devuelve {email (normalizado), motivo, es_hard}. El panel lo cruza
// en memoria para mostrar que "no recibe" aunque su estado local sea 'confirmado'
// (el envío es fail-closed: filtra NOT EXISTS email_suppression). Staff-gated.
export interface LexphSuprimido {
  email: string; // email_norm (lower(btrim))
  motivo: string;
  es_hard: boolean;
}
export async function getSuscriptoresSuprimidos(): Promise<ApiResponse<LexphSuprimido[]>> {
  try {
    const { data, error } = await supabase.rpc('lexph_suscriptores_suprimidos');
    if (error) throw error;
    return ok((data ?? []) as unknown as LexphSuprimido[]);
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}

// E-GG-327 · "Último envío" REAL del panel: última EDICIÓN del newsletter que le
// llegó a cada casilla (max enviado_at de sent_emails con template_slug
// lexph-newsletter%, EXCLUYENDO los previews %-preview que van sólo a Pablo),
// cruzado por email_norm. NO usamos lexph_suscriptores.last_email_at para esto:
// ese campo es sólo el cooldown del opt-in y queda NULL para quien no re-pidió la
// confirmación (13.137/13.146 filas), así que mostraba "—" (nunca contactado)
// para ~11.8k suscriptores que SÍ recibieron ediciones.
// RPC de sólo lectura, staff-gated (mig 0767). Se trae on-demand al exportar el
// CSV (único consumidor), no en cada carga, para no sumar ~12k filas al mount.
export interface LexphUltimoEnvio {
  email_norm: string;
  ultimo_envio_at: string;
}
export async function getUltimoEnvioNewsletter(): Promise<ApiResponse<LexphUltimoEnvio[]>> {
  try {
    // PostgREST corta en db-max-rows (1000) por request y la RPC devuelve ~12.960
    // filas → paginamos por .range() hasta agotar (mismo patrón que listSuscriptores).
    // La RPC trae ORDER BY email_norm estable para que los rangos no se solapen.
    // (El e2e directo por SQL NO tiene este tope; el truncado sólo aparece vía API,
    // por eso lo cazó la prueba en vivo del CSV — E-GG-327.)
    const PAGE = 1000;
    const MAX = 100000;
    const all: LexphUltimoEnvio[] = [];
    for (let from = 0; from <= MAX; from += PAGE) {
      const { data, error } = await supabase
        .rpc('lexph_ultimo_envio_newsletter')
        .range(from, from + PAGE - 1);
      if (error) throw error;
      const chunk = (data ?? []) as unknown as LexphUltimoEnvio[];
      all.push(...chunk);
      if (chunk.length < PAGE) break;
    }
    return ok(all);
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}

// ---------------------------------------------------------------------------
// ETIQUETAS (single-table → directo, gateado por RLS staff)
// ---------------------------------------------------------------------------

export async function listTags(): Promise<ApiResponse<LexphTag[]>> {
  try {
    const { data, error } = await supabase
      .from('lexph_tags')
      .select('*')
      .order('tipo', { ascending: true })
      .order('orden', { ascending: true })
      .order('nombre', { ascending: true });
    if (error) throw error;
    return ok((data ?? []) as LexphTag[]);
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}

export interface GuardarTagInput {
  id?: string | null;
  nombre: string;
  tipo: LexphTagTipo;
  slug?: string;
  orden?: number;
  activo?: boolean;
}

export async function guardarTag(input: GuardarTagInput): Promise<ApiResponse<string>> {
  try {
    const slug = input.slug?.trim() ? slugify(input.slug) : slugify(input.nombre);
    if (!slug) return fail('LEXPH_TAG', 'La etiqueta necesita un nombre válido.');
    if (input.id) {
      const { error } = await supabase
        .from('lexph_tags')
        .update({
          nombre: input.nombre,
          tipo: input.tipo,
          slug,
          orden: input.orden ?? 0,
          activo: input.activo ?? true,
        })
        .eq('id', input.id);
      if (error) throw error;
      return ok(input.id);
    }
    const { data, error } = await supabase
      .from('lexph_tags')
      .insert({
        nombre: input.nombre,
        tipo: input.tipo,
        slug,
        orden: input.orden ?? 0,
        activo: input.activo ?? true,
      })
      .select('id')
      .single();
    if (error) throw error;
    return ok((data as { id: string }).id);
  } catch (e) {
    const err = toApiError(e);
    return fail('LEXPH_TAG', err.message, err.details);
  }
}

export async function eliminarTag(id: string): Promise<ApiResponse<null>> {
  try {
    const { error } = await supabase.from('lexph_tags').delete().eq('id', id);
    if (error) throw error;
    return ok(null);
  } catch (e) {
    const err = toApiError(e);
    return fail(err.code, err.message, err.details);
  }
}
