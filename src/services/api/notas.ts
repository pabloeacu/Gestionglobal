// notas · service para Emisión de Notas (cartas institucionales · DGG-281).
// Clona el patrón de cj-documentos (Generación CJ).
// Citas: regla 4 (queries en services/), regla 5 (RPC SD+search_path),
// regla 12 (panel staff-only · gerentes).

import { supabase } from '@/lib/supabase';
import { ok, fail, extractEdgeFnError, type ApiResponse } from '@/lib/errors';

const BUCKET = 'notas';

// =========================================================================
// Tipos
// =========================================================================

export type NotaMembrete = 'fundplata' | 'gestion_global';

export interface Nota {
  id: string;
  membrete: NotaMembrete;
  destinatario_bloque: string;
  destinatario_nombre: string;
  destinatario_email: string | null;
  asunto: string;
  cuerpo: string;
  lugar: string;
  pdf_storage_path: string | null;
  pdf_generated_at: string | null;
  last_emailed_at: string | null;
  last_emailed_to: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface NotaListItem {
  id: string;
  membrete: NotaMembrete;
  asunto: string;
  destinatario_nombre: string;
  destinatario_email: string | null;
  pdf_storage_path: string | null;
  pdf_generated_at: string | null;
  last_emailed_at: string | null;
  last_emailed_to: string | null;
  created_at: string;
}

export interface NotaInput {
  membrete: NotaMembrete;
  destinatario_bloque: string;
  destinatario_nombre: string;
  destinatario_email: string | null;
  asunto: string;
  cuerpo: string;
  lugar: string;
}

export interface NotaDestinatario {
  id: string;
  nombre: string;
  bloque: string;
  email: string | null;
  orden: number;
  created_at: string;
  updated_at: string;
}

// =========================================================================
// Listado / get
// =========================================================================

export async function listarNotas(membrete: NotaMembrete): Promise<ApiResponse<NotaListItem[]>> {
  const { data, error } = await supabase.rpc('notas_listar', { p_membrete: membrete });
  if (error) return fail('NOTA_LIST', error.message, error);
  return ok((data ?? []) as NotaListItem[]);
}

export async function getNota(id: string): Promise<ApiResponse<Nota>> {
  const { data, error } = await supabase.rpc('nota_get', { p_id: id });
  if (error) return fail('NOTA_GET', error.message, error);
  if (!data) return fail('NOTA_NOT_FOUND', 'Nota no encontrada');
  return ok(data as unknown as Nota);
}

// =========================================================================
// CRUD
// =========================================================================

export async function crearNota(input: NotaInput): Promise<ApiResponse<Nota>> {
  const { data, error } = await supabase.rpc('nota_crear', {
    p_membrete: input.membrete,
    p_destinatario_bloque: input.destinatario_bloque,
    p_destinatario_nombre: input.destinatario_nombre,
    p_destinatario_email: input.destinatario_email ?? '',
    p_asunto: input.asunto,
    p_cuerpo: input.cuerpo,
    p_lugar: input.lugar,
  });
  if (error) return fail('NOTA_CREATE', error.message, error);
  return ok(data as unknown as Nota);
}

export async function actualizarNota(id: string, input: NotaInput): Promise<ApiResponse<Nota>> {
  const { data, error } = await supabase.rpc('nota_actualizar', {
    p_id: id,
    p_membrete: input.membrete,
    p_destinatario_bloque: input.destinatario_bloque,
    p_destinatario_nombre: input.destinatario_nombre,
    p_destinatario_email: input.destinatario_email ?? '',
    p_asunto: input.asunto,
    p_cuerpo: input.cuerpo,
    p_lugar: input.lugar,
  });
  if (error) return fail('NOTA_UPDATE', error.message, error);
  return ok(data as unknown as Nota);
}

export async function eliminarNota(id: string): Promise<ApiResponse<true>> {
  // Borrar también el PDF del storage (el confirm promete "y su PDF";
  // si no, quedan huérfanos para siempre). Patrón DGG-132 de cj-documentos.
  const { data: files } = await supabase.storage.from(BUCKET).list(id);
  if (files && files.length > 0) {
    await supabase.storage.from(BUCKET).remove(files.map((f) => `${id}/${f.name}`));
  }
  const { error } = await supabase.rpc('nota_eliminar', { p_id: id });
  if (error) return fail('NOTA_DELETE', error.message, error);
  return ok(true);
}

// =========================================================================
// PDF · upload a Storage + marcar en BD
// =========================================================================

export async function subirPdfYMarcar(notaId: string, pdfBlob: Blob): Promise<ApiResponse<{ storage_path: string }>> {
  // Path FIJO por nota + upsert — regenerar reemplaza el PDF anterior en lugar
  // de acumular huérfanos. (Patrón DGG-132.)
  const path = `${notaId}/nota.pdf`;
  const { error: errUp } = await supabase.storage
    .from(BUCKET)
    .upload(path, pdfBlob, { contentType: 'application/pdf', upsert: true });
  if (errUp) return fail('NOTA_PDF_UPLOAD', errUp.message, errUp);

  const { error: errMark } = await supabase.rpc('nota_marcar_pdf', {
    p_id: notaId,
    p_storage_path: path,
  });
  if (errMark) return fail('NOTA_PDF_MARK', errMark.message, errMark);
  return ok({ storage_path: path });
}

export async function descargarPdf(storagePath: string): Promise<ApiResponse<Blob>> {
  const { data, error } = await supabase.storage.from(BUCKET).download(storagePath);
  if (error) return fail('NOTA_PDF_DOWNLOAD', error.message, error);
  if (!data) return fail('NOTA_PDF_DOWNLOAD', 'sin contenido');
  return ok(data);
}

// =========================================================================
// Envío email con PDF adjunto (via edge function nota-enviar-pdf)
// =========================================================================

export async function enviarPdfPorEmail(notaId: string): Promise<ApiResponse<{ message_id: string | null }>> {
  const { data, error } = await supabase.functions.invoke('nota-enviar-pdf', {
    body: { nota_id: notaId },
  });
  if (error) {
    const msg = await extractEdgeFnError(error);
    return fail('NOTA_SEND', msg, error);
  }
  if (!data?.ok) return fail('NOTA_SEND', data?.error ?? 'Error desconocido', data);
  return ok({ message_id: data.message_id ?? null });
}

// =========================================================================
// Destinatarios usuales (librería)
// =========================================================================

export async function listarDestinatarios(): Promise<ApiResponse<NotaDestinatario[]>> {
  const { data, error } = await supabase.rpc('nota_destinatarios_listar');
  if (error) return fail('NOTA_DEST_LIST', error.message, error);
  return ok((data ?? []) as NotaDestinatario[]);
}

export async function crearDestinatario(
  nombre: string, bloque: string, email: string | null,
): Promise<ApiResponse<NotaDestinatario>> {
  const { data, error } = await supabase.rpc('nota_destinatario_crear', {
    p_nombre: nombre,
    p_bloque: bloque,
    p_email: email ?? '',
  });
  if (error) return fail('NOTA_DEST_CREATE', error.message, error);
  return ok(data as unknown as NotaDestinatario);
}

export async function eliminarDestinatario(id: string): Promise<ApiResponse<true>> {
  const { error } = await supabase.rpc('nota_destinatario_eliminar', { p_id: id });
  if (error) return fail('NOTA_DEST_DELETE', error.message, error);
  return ok(true);
}
