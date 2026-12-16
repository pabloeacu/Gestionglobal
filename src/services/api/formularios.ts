import { supabase } from '@/lib/supabase';
import { ok, fail, extractEdgeFnError, type ApiResponse } from '@/lib/errors';
import type { Database } from '@/types/database';

export type FormularioRow = Database['public']['Tables']['formularios']['Row'];
export type FormularioSubmissionRow = Database['public']['Tables']['formulario_submissions']['Row'];

// Schema del formulario (estructura del jsonb).
export interface FormularioFieldDef {
  name: string;
  type:
    | 'text'
    | 'textarea'
    | 'email'
    | 'tel'
    | 'number'
    | 'date'
    | 'select'
    | 'multiselect'
    | 'radio'
    | 'checkbox'
    | 'file'
    | 'file_download'
    | 'heading'
    | 'separator'
    | 'html'
    | 'costos_info';
  label: string;
  placeholder?: string;
  required?: boolean;
  hint?: string;
  options?: string[];
  max_files?: number;
  accept?: string[];
  validation?: { min?: number; max?: number; pattern?: string };
  /**
   * DGG-126: valor inicial del campo al montar el runner (ej. el switch
   * PF/PJ arranca en "Persona física", el caso mayoritario). El prefill del
   * portal (perfil del cliente) tiene prioridad y lo pisa si matchea. Solo
   * lo setea el schema (mig 0404); el edge lo ignora — el payload siempre
   * viaja con el valor efectivo.
   */
  default?: string;
  /**
   * Si está presente, el campo solo se muestra (y solo se valida) cuando el
   * valor del campo `field` coincide con `equals`. `equals` acepta un solo
   * valor o una lista — el campo se muestra si el valor actual está en esa
   * lista. Cuando el campo no es visible, queda excluido del payload (datos
   * y archivos) y de la validación required, en runner y edge function
   * (garantizado desde DGG-123; antes esta exclusión estaba documentada
   * pero no implementada en el submit). La visibilidad cascadea: si el
   * campo referido por `field` está a su vez oculto, cuenta como vacío.
   */
  condition?: { field: string; equals: string | string[] };
  // file_download: el archivo que la gerencia provee para que el usuario
  // del formulario lo descargue. URL pública del bucket.
  download_url?: string;
  download_filename?: string;
  download_size_bytes?: number;
  // sensitive (E-GG-32 / AJL): si true, el runner renderiza el input
  // como password (con dots) + un botón ojito para mostrar/ocultar. Pensado
  // para claves fiscales y similares. Solo aplica a tipos `text` / `textarea`.
  sensitive?: boolean;
  // costos_info (E-GG-32, pedido Jose Luis 2026-06-02): bloque informativo
  // con tarifas + datos de cuenta MP para transferencia. NO se envía en el
  // payload, NO se valida.
  costos?: {
    items: Array<{
      label: string;
      precio: string;
      nota?: string;
    }>;
    nota_total?: string;
    cuenta?: {
      titular: string;
      cvu: string;
      alias: string;
      cuit_cuil: string;
    };
    nota_extra?: string;
  };
  // preview (DGG-37, pedido José Luis 2026-06-02): "ojito" al lado del
  // label con un popover que muestra una imagen de ejemplo del documento
  // que el usuario tiene que adjuntar. Sirve para campos tipo `file`
  // donde el copy + hint no alcanza (ej. constancia ARCA, ARBA IIBB).
  // - url: ruta del asset (puede ser `/form-previews/...` para assets del
  //   repo o URL pública de bucket `formulario-previews`).
  // - filename: cómo se llama el documento real (visible debajo de la
  //   imagen para que el usuario lo identifique).
  // - alt: texto alternativo para a11y.
  preview?: {
    url: string;
    filename: string;
    alt?: string;
  };
  // auto_attach (DGG-212): si el campo `when_field` vale `when_equals`, el runner
  // oculta el uploader y, al enviar, adjunta automáticamente el archivo de
  // `source_url` como si el usuario lo hubiera subido (viaja por el flujo normal
  // de adjuntos, sin tocar la edge). Caso: check "Aún no administro consorcios" →
  // se adjunta la planilla modelo en blanco que gestoría necesita para el RPAC.
  // Solo aplica a campos `file`.
  auto_attach?: {
    when_field: string;
    when_equals: boolean;
    source_url: string;
    filename: string;
  };
}

export interface FormularioSectionDef {
  title?: string;
  subtitle?: string;
  fields: FormularioFieldDef[];
}

export interface FormularioSchemaDef {
  sections: FormularioSectionDef[];
  submit_label?: string;
  post_submit?: {
    message?: string;
    redirect_url?: string | null;
    derivar_a_formulario_slug?: string;
  };
}

// Lectura pública del formulario (anon puede SELECT si publico=true).
export async function getFormularioPorSlug(
  slug: string,
): Promise<ApiResponse<FormularioRow>> {
  const { data, error } = await supabase
    .from('formularios')
    .select('*')
    .eq('slug', slug)
    .eq('activo', true)
    .single();
  if (error) return fail('FORM_GET', error.message, error);
  return ok(data);
}

// DGG-284 · Modo próximamente: registra a un interesado (captura de email de la
// pantalla "próximamente"). La RPC es pública (anon+authenticated) y SECURITY
// DEFINER: valida que el form esté en modo_proximamente, hace upsert idempotente
// y encola el mail de confirmación. Devuelve ok() sin datos.
export async function registrarInteres(input: {
  slug: string;
  email: string;
  nombre?: string;
  telefono?: string;
}): Promise<ApiResponse<null>> {
  const { error } = await supabase.rpc('formulario_interes_registrar', {
    p_slug: input.slug,
    p_email: input.email,
    p_nombre: input.nombre?.trim() || undefined,
    p_telefono: input.telefono?.trim() || undefined,
  });
  if (error) return fail('FORM_INTERES', error.message, error);
  return ok(null);
}

export interface SubmitFormularioInput {
  slug: string;
  datos: Record<string, unknown>;
  files?: Array<{ field: string; file: File }>;
  /** Origen de la solicitud: 'publico' (landing) o 'cliente' (portal). Determina qué precio se aplica y qué vouchers son válidos. */
  origen_canal?: 'publico' | 'cliente';
  /** Código de voucher opcional. El servidor lo valida y aplica el descuento. */
  voucher_codigo?: string;
}

export interface SubmitFormularioResult {
  submission_id: string;
  mensaje: string;
  redirect_url: string | null;
  adjuntos: number;
}

export async function submitFormulario(
  input: SubmitFormularioInput,
): Promise<ApiResponse<SubmitFormularioResult>> {
  // Convertir archivos a base64 para enviarlos al edge function
  const filesB64: Array<{ field: string; base64: string; filename: string; mime: string }> = [];
  if (input.files && input.files.length > 0) {
    for (const { field, file } of input.files) {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
      filesB64.push({
        field,
        base64: btoa(bin),
        filename: file.name,
        mime: file.type,
      });
    }
  }

  const { data, error } = await supabase.functions.invoke<{
    ok: boolean;
    error?: string;
    submission_id: string;
    mensaje: string;
    redirect_url: string | null;
    adjuntos: number;
  }>('submit-formulario', {
    body: {
      slug: input.slug,
      datos: input.datos,
      files: filesB64,
      origen_canal: input.origen_canal,
      voucher_codigo: input.voucher_codigo,
    },
  });

  if (error) {
    // FunctionsHttpError trae .context.response con el body real (4xx/5xx).
    // Sin esto, el toast muestra "Edge Function returned a non-2xx status
    // code" y el usuario nunca sabe qué campo le faltó. Mismo patrón que
    // extractInvokeError de services/api/arca.ts (commit 86cac19).
    const msg = await extractEdgeFnError(error);
    return fail('FORM_SUBMIT', msg, error);
  }
  if (!data?.ok) return fail('FORM_SUBMIT', data?.error ?? 'Error al enviar', data);
  return ok({
    submission_id: data.submission_id,
    mensaje: data.mensaje,
    redirect_url: data.redirect_url,
    adjuntos: data.adjuntos,
  });
}

// --- Para gerencia (staff) ---

export interface FormularioListItem extends FormularioRow {
  envios_recientes: number;
}

export async function listFormulariosGerencia(): Promise<
  ApiResponse<FormularioListItem[]>
> {
  const { data, error } = await supabase
    .from('formularios')
    .select('*')
    .order('orden', { ascending: true })
    .order('titulo', { ascending: true });
  if (error) return fail('FORM_LIST', error.message, error);
  return ok(
    (data ?? []).map((f) => ({
      ...(f as FormularioRow),
      envios_recientes: f.total_envios ?? 0,
    })),
  );
}

export async function listSubmissions(
  formulario_id?: string,
  limit = 50,
): Promise<ApiResponse<FormularioSubmissionRow[]>> {
  let q = supabase
    .from('formulario_submissions')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (formulario_id) q = q.eq('formulario_id', formulario_id);
  const { data, error } = await q;
  if (error) return fail('SUBM_LIST', error.message, error);
  return ok(data ?? []);
}

// ----------------------------------------------------------------------------
// AUTO-FILL: perfil del cliente logueado para pre-poblar formularios
// ----------------------------------------------------------------------------
/**
 * Devuelve dict con todos los datos del usuario logueado en aliases conocidos
 * (nombre, email, cuit, dni, matricula, telefono, dirección, etc.) para que el
 * FormularioRunner pueda hacer matching por nombre de campo y auto-poblar.
 * Si no hay usuario o falla → devuelve {} (no rompe el flujo).
 */
export async function fetchClientePerfilDatosFormulario(): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.rpc('cliente_perfil_datos_formulario' as never);
  if (error) return {};
  const perfil = (data ?? {}) as Record<string, unknown>;
  // DGG-126: preset del switch PF/PJ según la categoría del cliente logueado
  // (doctrina DGG-123: el cliente ES la persona jurídica — su CUIT de ficha
  // es el de la sociedad). §6: SOLO el CUIT de la FICHA determina la
  // categoría — la clave `cuit` del dict cae a la última submission
  // histórica cuando la ficha no lo tiene, y eso no dice quién es el
  // cliente. Sin `_cuit_ficha` (mig 0405) no se inyecta nada y rige el
  // default "Persona física" del schema.
  const { esCuitJuridico } = await import('@/lib/cuit');
  const cuitFicha = String(perfil._cuit_ficha ?? '').replace(/\D/g, '');
  if (/^\d{11}$/.test(cuitFicha)) {
    perfil.tipo_persona_solicitante = esCuitJuridico(cuitFicha)
      ? 'Persona jurídica'
      : 'Persona física';
  }
  return perfil;
}

/**
 * DGG-218 · Confirma/actualiza la fecha de vencimiento de la matrícula del
 * cliente logueado en SU ficha (OVERWRITE con tenencia R12). Lo llama el
 * FormularioRunner SOLO tras confirmación explícita del cliente (useConfirm,
 * R13) cuando editó el valor pre-cargado en renovacion-rpac / certificado-rpac.
 * El RPC propaga a `vencimientos` vía trigger (fuente única de verdad) → la
 * agenda personalizada y el motor de ofrecimientos quedan al día.
 * @param fecha ISO 'YYYY-MM-DD'.
 */
export async function confirmarVencimientoMatricula(
  fecha: string,
): Promise<ApiResponse<null>> {
  const { error } = await supabase.rpc('cliente_confirmar_vencimiento_matricula', {
    p_fecha: fecha,
  });
  if (error) return fail('VENC_MATRICULA_CONFIRMAR', error.message, error);
  return ok(null);
}
