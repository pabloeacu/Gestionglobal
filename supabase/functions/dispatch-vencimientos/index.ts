// dispatch-vencimientos · Ronda 6 (DGG-07).
//
// Cron diario disparado por pg_cron via pg_net. Auth con bearer custom
// (CRON_SECRET) — mismo patrón que las otras edge functions del proyecto.
//
// Flujo nuevo (Ronda 6):
// 1. Llama RPC `gg_vencimientos_planificar_alertas(CURRENT_DATE)` que devuelve
//    los pares (vencimiento_id, offset_dias) que matchean HOY según
//    `vencimientos.alarmas_offsets[]` (default '{30,7,2}').
// 2. Para cada match emite DOS canales:
//    a) push interno al gerente (todos los staff con suscripción) — siempre.
//    b) email al cliente administrador — solo si vencimiento.notificar_cliente.
// 3. Idempotencia: antes de cada acción consulta `dispatch_vencimientos_log`
//    por (vencimiento_id, offset_dias, canal). Si ya existe, skip.
// 4. Tras cada acción inserta una fila en `dispatch_vencimientos_log` con
//    (vencimiento_id, offset_dias, canal, resultado).
// 5. Al final inserta una fila-resumen (compat con mig 0025).
//
// Plantilla mail: `vencimiento_alerta_cliente` (seedeada en mig 0041).
//
// v2 (DGG-142 E4 · mig 0444): tercer canal `push_cliente` — campanita in-app
// + web push al usuario del portal del cliente vía RPC gg_notif_emitir_cliente
// (wrapper service-role de private.notif_emitir). Y ruteo de plantilla por
// tipo: los vencimientos del motor de ofrecimientos (renovacion_rpac,
// curso_rpa_caba) usan su plantilla de servicio (mig 0443) con CTA al
// formulario; el resto sigue con la genérica.
//
// Compat con dias_alerta_1/2/3: el motor LEGACY de mig 0025 escribe flags
// `alerta_NNd_enviada` en la propia tabla vencimientos. Acá NO escribimos
// esos flags — el nuevo motor usa alarmas_offsets per-vencimiento y la
// idempotencia es per-fila del log. Quien quiera mantener el comportamiento
// legacy debe dejar alarmas_offsets vacío y usar vencimientos_config —
// pero como la mig 0040 garantiza DEFAULT '{30,7,2}', todo vencimiento
// nuevo va por el motor nuevo.

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.46.1';

interface PlanRow {
  vencimiento_id: string;
  offset_dias: number;
  fecha_vencimiento: string;
  administracion_id: string | null;
  consorcio_id: string | null;
  notificar_cliente: boolean;
  tipo: string;
  descripcion: string | null;
}

interface AdministracionRow {
  id: string;
  nombre: string;
  email: string | null;
  responsable_nombre: string | null;
  responsable_apellido: string | null;
  user_id: string | null;
  ofrecimientos_habilitados: boolean;
}

interface ConsorcioRow {
  id: string;
  nombre: string;
}

interface ErrorLog {
  vencimiento_id?: string;
  offset_dias?: number;
  canal?: string;
  mensaje: string;
}

const TIPO_LABEL: Record<string, string> = {
  matricula_rpac: 'Matrícula RPAC',
  renovacion_rpac: 'Matrícula RPAC',
  curso_actualizacion: 'Curso de actualización',
  curso_rpa_caba: 'Actualización RPA (CABA)',
  ddjj_anual: 'Declaración Jurada Anual',
  certificado_arca: 'Certificado ARCA',
  seguro_consorcio: 'Seguro del consorcio',
  habilitacion_municipal: 'Habilitación municipal',
  libro_actas: 'Libro de actas',
  libro_administracion: 'Libro de administración',
  revision_ascensor: 'Revisión de ascensor',
  otro: 'Vencimiento',
  // DGG-231 · recordatorios sobre datos declarados por el cliente
  renovacion_matricula_declarada: 'Matrícula RPAC',
  ddjj_anual_declarada: 'Declaración Jurada Anual',
  curso_actualizacion_declarado: 'Curso de actualización',
  certificado_declarado: 'Certificado de acreditación',
};

// DGG-142 E4 · plantilla + destino del click por tipo de vencimiento del
// motor de ofrecimientos. Fallback: la genérica de mig 0041.
const TEMPLATE_BY_TIPO: Record<string, string> = {
  renovacion_rpac: 'ofrecimiento-rpac-renovacion',
  curso_rpa_caba: 'ofrecimiento-rpa-caba',
  // DGG-231 · recordatorios sobre datos declarados (voz "según sus datos")
  renovacion_matricula_declarada: 'vencimiento-declarado-cliente',
  ddjj_anual_declarada: 'vencimiento-declarado-cliente',
  curso_actualizacion_declarado: 'vencimiento-declarado-cliente',
  certificado_declarado: 'vencimiento-declarado-cliente',
};
const CLICK_URL_BY_TIPO: Record<string, string> = {
  renovacion_rpac: '/formulario/renovacion-rpac?origen=ofrecimiento',
  curso_rpa_caba: '/formulario/curso-actualizacion-caba?origen=ofrecimiento',
  // DGG-291 · la DDJJ (PBA y CABA) deep-linkea al portal DDJJ (link + credenciales + instructivo).
  ddjj_anual: '/portal/ddjj?origen=aviso',
  // DGG-231 · deep-link a la ficha regulatoria del cliente
  renovacion_matricula_declarada: '/portal/mi-ficha?origen=aviso',
  ddjj_anual_declarada: '/portal/mi-ficha?origen=aviso',
  curso_actualizacion_declarado: '/portal/mi-ficha?origen=aviso',
  certificado_declarado: '/portal/mi-ficha?origen=aviso',
};

// DGG-234 F4b · la matrícula se rotula y rutea por JURISDICCIÓN (pba/caba/neuquen).
// El edge trae `vencimientos.jurisdiccion` (col F4a, mig 0608) en un mapa; default
// 'pba' (el backfill + trigger garantizan la col, pero defendemos el fallback).
const MATRICULA_TIPOS = new Set([
  'matricula_rpac',
  // 'renovacion_rpac' NO va acá: es la oferta del MOTOR (PBA-intrínseca; plantilla
  // ofrecimiento-rpac-renovacion y CTA /formulario/renovacion-rpac FIJAS). Su etiqueta
  // debe quedar 'Matrícula RPAC' (vía TIPO_LABEL), nunca jur-aware, para que label y
  // plantilla NO diverjan si un row trajera jurisdiccion≠pba (§6 F4b A#4/C#4).
  'renovacion_matricula_declarada',
]);
const MATRICULA_LABEL: Record<string, string> = {
  pba: 'Matrícula RPAC',
  caba: 'Matrícula RPA (CABA)',
  neuquen: 'Matrícula RPA (Neuquén)',
};

function resolveLabel(tipo: string, jur: string): string {
  if (MATRICULA_TIPOS.has(tipo)) return MATRICULA_LABEL[jur] ?? MATRICULA_LABEL.pba;
  return TIPO_LABEL[tipo] ?? 'Vencimiento';
}

// Ruteo de plantilla: la renovación de matrícula DECLARADA tiene mail propio por
// jurisdicción (CABA ofrece el curso GG; Neuquén sólo aviso). El resto sigue el mapa.
function resolveTemplate(tipo: string, jur: string): string {
  if (tipo === 'renovacion_matricula_declarada') {
    if (jur === 'caba') return 'vencimiento-matricula-caba';
    if (jur === 'neuquen') return 'aviso-matricula-neuquen';
    return 'vencimiento-declarado-cliente';
  }
  // DGG-291 · plantilla dedicada de DDJJ con CTA al portal DDJJ. CABA aclara que
  // GG NO hace la gestoría (agenda profesional); PBA, que la gestiona por el cliente.
  // INVARIANTE: ddjj_anual sólo existe para jur pba (tracking_programar_vencimientos_rpac)
  // o caba (private.vencimientos_ensure_ddjj_caba). No hay mecanismo Neuquén; de aparecer
  // uno, el default cae a la plantilla PBA (revisar el copy si alguna vez se materializa).
  if (tipo === 'ddjj_anual') {
    return jur === 'caba' ? 'vencimiento-ddjj-caba' : 'vencimiento-ddjj-cliente';
  }
  return TEMPLATE_BY_TIPO[tipo] ?? 'vencimiento_alerta_cliente';
}

// Nota PBA-only ("legajo RPAC → verificación oficial") que inyecta la genérica
// declarada; CABA/NEU no tienen legajo ni verificación oficial (TRAMIX es PBA).
function notaVerificacion(jur: string): string {
  return jur === 'pba'
    ? 'Además, si cargás tu legajo RPAC en tu ficha, verificamos tu matrícula con el registro oficial.'
    : 'Mantené tus datos al día en tu ficha para que tus recordatorios sean siempre exactos.';
}

// DGG-231 · helpers para los recordatorios sobre datos DECLARADOS por el cliente.
const esDeclarado = (tipo: string): boolean =>
  tipo.endsWith('_declarada') || tipo.endsWith('_declarado');

function fechaAr(iso: string): string {
  const [y, m, d] = (iso ?? '').split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

// Minúscula que PRESERVA los acrónimos y topónimos con mayúscula interna
// (RPAC, RPA, (CABA), (Neuquén)) — para no escribir "matrícula rpac" en la voz
// del aviso. Regla: una palabra se baja a minúscula sólo si su única mayúscula
// es la inicial (palabra capitalizada normal: "Matrícula"→"matrícula",
// "Jurada"→"jurada"); si tiene mayúsculas más allá de la 1ª letra se preserva
// ("RPA", "(CABA)", "(Neuquén)"). DGG-234 F4b.
function labelMinus(label: string): string {
  return label
    .split(' ')
    .map((w) => {
      const rest = w.slice(1);
      const tieneMayusInterna = rest !== rest.toLowerCase();
      return tieneMayusInterna ? w : w.toLowerCase();
    })
    .join(' ');
}

// Voz "según tus datos", situacional por el signo del offset (negativo = ya vencida).
function fraseDeclarada(tipoLabel: string, fechaIso: string, offset: number): string {
  const f = fechaAr(fechaIso);
  const t = labelMinus(tipoLabel);
  if (offset > 0) return `tu ${t} vence el ${f}`;
  if (offset === 0) return `tu ${t} vence hoy (${f})`;
  return `tu ${t} figura con vencimiento el ${f} y ya habría vencido`;
}

Deno.serve(async (req) => {
  const t0 = Date.now();

  // Auth: si CRON_SECRET está seteado lo exigimos.
  const cronSecret = Deno.env.get('CRON_SECRET');
  if (cronSecret) {
    const authHeader = req.headers.get('Authorization') ?? '';
    if (authHeader !== `Bearer ${cronSecret}`) {
      return json({ ok: false, error: 'unauthorized' }, 401);
    }
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  let pushEncolados = 0;
  let pushClienteEncolados = 0;
  let emailEncolados = 0;
  let skippedIdempotente = 0;
  const errores: ErrorLog[] = [];

  try {
    // ---------------------------------------------------------------------
    // 1. Plan del día — RPC gg_vencimientos_planificar_alertas.
    // ---------------------------------------------------------------------
    // "Hoy" en horario Argentina (Deno corre en UTC): evita que, si el cron se
    // moviera a la ventana 00-03 UTC (21-24 AR), la planificación caiga un día
    // corrido. Espejo del gate de BD `(now() AT TIME ZONE 'AR')::date`. E-GG-194 §6/C#6.
    const hoyIso = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Argentina/Buenos_Aires',
    }).format(new Date());
    const { data: planData, error: errPlan } = await supabase.rpc(
      'gg_vencimientos_planificar_alertas',
      { p_fecha: hoyIso },
    );
    if (errPlan) throw new Error(`gg_vencimientos_planificar_alertas: ${errPlan.message}`);
    const plan = (planData ?? []) as PlanRow[];

    if (plan.length === 0) {
      await registrarResumen(supabase, 0, 0, 0, errores, Date.now() - t0);
      return json({ ok: true, procesados: 0, push: 0, emails: 0, duracion_ms: Date.now() - t0 }, 200);
    }

    // ---------------------------------------------------------------------
    // 2. Bulk load: administraciones + consorcios + staff con suscripción.
    // ---------------------------------------------------------------------
    const adminIds = Array.from(
      new Set(plan.map((p) => p.administracion_id).filter((x): x is string => !!x)),
    );
    const consIds = Array.from(
      new Set(plan.map((p) => p.consorcio_id).filter((x): x is string => !!x)),
    );

    const adminsRes = adminIds.length
      ? await supabase
          .from('administraciones')
          .select('id, nombre, email, responsable_nombre, responsable_apellido, user_id, ofrecimientos_habilitados')
          .in('id', adminIds)
      : { data: [], error: null };
    if (adminsRes.error) throw new Error(`cargar admins: ${adminsRes.error.message}`);
    const adminMap = new Map<string, AdministracionRow>();
    for (const a of (adminsRes.data ?? []) as AdministracionRow[]) adminMap.set(a.id, a);

    const consRes = consIds.length
      ? await supabase.from('consorcios').select('id, nombre').in('id', consIds)
      : { data: [], error: null };
    if (consRes.error) throw new Error(`cargar consorcios: ${consRes.error.message}`);
    const consMap = new Map<string, ConsorcioRow>();
    for (const c of (consRes.data ?? []) as ConsorcioRow[]) consMap.set(c.id, c);

    // Staff IDs (gerentes). Tabla real: public.profiles · columnas (id, role).
    const { data: staffData, error: errStaff } = await supabase
      .from('profiles')
      .select('id')
      .eq('role', 'gerente')
      .eq('activo', true);
    if (errStaff) {
      errores.push({ mensaje: `profiles lookup: ${errStaff.message}` });
    }
    const staffIds = ((staffData ?? []) as Array<{ id: string }>).map((r) => r.id);

    // ---------------------------------------------------------------------
    // 3. Pre-cargar el log existente para idempotencia bulk.
    // ---------------------------------------------------------------------
    const vencIdsEnPlan = Array.from(new Set(plan.map((p) => p.vencimiento_id)));
    const { data: logExistente } = await supabase
      .from('dispatch_vencimientos_log')
      .select('vencimiento_id, offset_dias, canal, resultado')
      .in('vencimiento_id', vencIdsEnPlan)
      .not('vencimiento_id', 'is', null);
    const yaProcesado = new Set<string>();
    for (const r of (logExistente ?? []) as Array<{
      vencimiento_id: string;
      offset_dias: number;
      canal: string;
      resultado: string | null;
    }>) {
      // Idempotencia fuerte: si ya hay fila ok/skipped, no re-enviamos.
      // Si hay 'error', sí reintentamos (no marca como procesado).
      if (r.resultado !== 'error') {
        yaProcesado.add(`${r.vencimiento_id}::${r.offset_dias}::${r.canal}`);
      }
    }

    // ---------------------------------------------------------------------
    // 3-bis. Jurisdicción de cada vencimiento (DGG-234 F4b). El planner no la
    // devuelve; la traemos en bulk de la columna (mig 0608). Fallback 'pba'
    // (= comportamiento previo) si faltara o fallara el fetch — nunca rompe.
    // ---------------------------------------------------------------------
    const jurMap = new Map<string, string>();
    const { data: jurData, error: errJur } = await supabase
      .from('vencimientos')
      .select('id, jurisdiccion')
      .in('id', vencIdsEnPlan);
    // Fail-closed (§6 F4b A#3): si NO podemos leer la jurisdicción, abortamos la
    // corrida (igual que adminsRes/consRes) en vez de degradar TODO a 'pba' en
    // silencio — un CABA/NEU mal rotulado "RPAC" se loguearía 'ok' (idempotente,
    // nunca reintenta). El cron reintenta mañana; mejor no enviar que enviar mal.
    if (errJur) throw new Error(`cargar jurisdiccion: ${errJur.message}`);
    for (const v of (jurData ?? []) as Array<{ id: string; jurisdiccion: string | null }>) {
      jurMap.set(v.id, v.jurisdiccion ?? 'pba');
    }

    // ---------------------------------------------------------------------
    // 4. Procesar cada match.
    // ---------------------------------------------------------------------
    for (const p of plan) {
      const jur = jurMap.get(p.vencimiento_id) ?? 'pba'; // DGG-234 F4b
      const tipoLabel = resolveLabel(p.tipo, jur);
      const declarado = esDeclarado(p.tipo); // DGG-231
      // DGG-291/E-GG-356: la DDJJ CABA es agenda del CLIENTE (GG no la gestiona) →
      // mismo trato que 'declarado' para el push interno: sin push al gerente
      // (no ensucia /gerencia/agenda/vencimientos con algo que GG no ejecuta).
      const soloCliente = declarado || (p.tipo === 'ddjj_anual' && jur === 'caba');
      const esDdjjTipo = p.tipo === 'ddjj_anual'; // DGG-291
      const admin = p.administracion_id ? adminMap.get(p.administracion_id) : null;
      const consorcio = p.consorcio_id ? consMap.get(p.consorcio_id) : null;
      const adminONombre = consorcio?.nombre ?? admin?.nombre ?? '—';

      // -- a) push interno al gerente -------------------------------------
      // DGG-231: los recordatorios DECLARADOS no son servicios contratados con
      // GG → no notifican al gerente (no ensucian /gerencia/agenda/vencimientos).
      const pushKey = `${p.vencimiento_id}::${p.offset_dias}::push`;
      if (soloCliente) {
        // sólo avisamos al cliente; sin push interno (declarado o DDJJ CABA).
      } else if (yaProcesado.has(pushKey)) {
        skippedIdempotente++;
      } else if (staffIds.length === 0) {
        // Sin staff con suscripción — registramos skip suave.
        await registrarItem(supabase, p, 'push', 'skipped', 'sin_staff');
      } else {
        let pushOk = 0;
        let pushErr: string | null = null;
        // Insert directo en la cola (service-role bypassa RLS). Esquivamos el
        // guard de `encolar_push` que valida auth.uid() — innecesario acá
        // porque la edge function está autenticada por CRON_SECRET.
        const rows = staffIds.map((userId) => ({
          user_id: userId,
          titulo: `Vencimiento en ${p.offset_dias} días`,
          cuerpo: `${tipoLabel} · ${adminONombre} · vence el ${p.fecha_vencimiento}`,
          click_url: '/gerencia/agenda/vencimientos',
        }));
        const { error } = await supabase.from('push_notifications_queue').insert(rows);
        if (error) pushErr = error.message;
        else pushOk = rows.length;
        if (pushOk > 0) {
          pushEncolados += pushOk;
          await registrarItem(supabase, p, 'push', 'ok', null);
        } else {
          errores.push({
            vencimiento_id: p.vencimiento_id,
            offset_dias: p.offset_dias,
            canal: 'push',
            mensaje: pushErr ?? 'sin_resultado',
          });
          await registrarItem(supabase, p, 'push', 'error', pushErr);
        }
      }

      // -- b) email al cliente --------------------------------------------
      if (!p.notificar_cliente) continue;

      const nombreContacto =
        [admin?.responsable_nombre, admin?.responsable_apellido]
          .filter(Boolean)
          .join(' ')
          .trim() || admin?.nombre || '—';

      const emailKey = `${p.vencimiento_id}::${p.offset_dias}::email_cliente`;
      if (yaProcesado.has(emailKey)) {
        skippedIdempotente++;
      } else if (!admin || !admin.email || !admin.email.trim()) {
        await registrarItem(supabase, p, 'email_cliente', 'skipped', 'sin_email');
      } else {
        const variables = {
          // superset: la genérica usa nombre_contacto/tipo_label/…; las de
          // ofrecimiento (mig 0443) usan nombre/dias_restantes/fecha_vencimiento;
          // la declarada (DGG-231) usa frase_estado.
          nombre: nombreContacto,
          nombre_contacto: nombreContacto,
          tipo_label: tipoLabel,
          admin_o_consorcio: adminONombre,
          // DGG-291: la DDJJ usa plantillas premium cliente-facing → fecha en
          // dd/mm/yyyy (no ISO). El resto de tipos conserva el valor histórico.
          fecha_vencimiento: esDdjjTipo ? fechaAr(p.fecha_vencimiento) : p.fecha_vencimiento,
          dias_restantes: p.offset_dias,
          // DGG-231: frase situacional "según tus datos" para la plantilla declarada.
          frase_estado: declarado
            ? fraseDeclarada(tipoLabel, p.fecha_vencimiento, p.offset_dias)
            : '',
          // DGG-234 F4b: nota de verificación PBA-only (legajo RPAC) o neutra
          // para CABA/NEU — la usa la genérica declarada vencimiento-declarado-cliente.
          nota_verificacion: notaVerificacion(jur),
        };

        const enc = await safeEncolarEmail(supabase, {
          template: resolveTemplate(p.tipo, jur),
          toEmail: admin.email.trim(),
          toNombre: nombreContacto,
          variables,
          administracionId: p.administracion_id,
          consorcioId: p.consorcio_id,
          relatedTable: 'vencimientos',
          relatedId: p.vencimiento_id,
          prioridad: p.offset_dias <= 7 ? 2 : 5,
        });

        if (enc.ok) {
          emailEncolados++;
          await registrarItem(supabase, p, 'email_cliente', 'ok', null);
        } else {
          errores.push({
            vencimiento_id: p.vencimiento_id,
            offset_dias: p.offset_dias,
            canal: 'email_cliente',
            mensaje: enc.error,
          });
          await registrarItem(supabase, p, 'email_cliente', 'error', enc.error);
        }
      }

      // -- c) push + campanita al CLIENTE (DGG-142 E4) --------------------
      // gg_notif_emitir_cliente (mig 0444, sólo service_role) = campanita
      // in-app SIEMPRE + web push si el usuario del portal tiene suscripción.
      const pushCliKey = `${p.vencimiento_id}::${p.offset_dias}::push_cliente`;
      if (yaProcesado.has(pushCliKey)) {
        skippedIdempotente++;
      } else if (!admin || !admin.user_id) {
        await registrarItem(supabase, p, 'push_cliente', 'skipped', 'sin_usuario_portal');
      } else {
        const notifTitulo = declarado
          ? (p.offset_dias > 0
              ? `Recordatorio: tu ${tipoLabel}`
              : p.offset_dias === 0
                ? `Tu ${tipoLabel} vence hoy`
                : `Tu ${tipoLabel} figura vencida`)
          : esDdjjTipo
            ? (p.offset_dias === 0
                ? `Tu DDJJ anual vence hoy`
                : `Tu DDJJ anual vence en ${p.offset_dias} días`)
            : (p.offset_dias === 0
                ? `${tipoLabel}: vence hoy`
                : `${tipoLabel}: vence en ${p.offset_dias} días`);
        const notifCuerpo = declarado
          ? `Según el calendario de tu matrícula, ${fraseDeclarada(tipoLabel, p.fecha_vencimiento, p.offset_dias)}. Si ya la presentaste, cargá la fecha en tu ficha.`
          : esDdjjTipo
            ? (jur === 'caba'
                ? `Tu DDJJ (RPA CABA) vence el ${fechaAr(p.fecha_vencimiento)}. Te la recordamos para que no se te pase — en tu portal tenés el paso a paso para presentarla vos.`
                : `Tu DDJJ anual (RPAC) vence el ${fechaAr(p.fecha_vencimiento)}. La gestionamos por vos: ingresá a tu portal.`)
            : `Tu ${labelMinus(tipoLabel)} vence el ${p.fecha_vencimiento}. Iniciá la gestión con un click.`;
        const { error: errNotif } = await supabase.rpc('gg_notif_emitir_cliente', {
          p_user: admin.user_id,
          p_titulo: notifTitulo,
          p_cuerpo: notifCuerpo,
          p_url: CLICK_URL_BY_TIPO[p.tipo] ?? '/portal',
        });
        if (errNotif) {
          errores.push({
            vencimiento_id: p.vencimiento_id,
            offset_dias: p.offset_dias,
            canal: 'push_cliente',
            mensaje: errNotif.message,
          });
          await registrarItem(supabase, p, 'push_cliente', 'error', errNotif.message);
        } else {
          pushClienteEncolados++;
          await registrarItem(supabase, p, 'push_cliente', 'ok', null);
        }
      }
    }
  } catch (e) {
    errores.push({ mensaje: `fatal: ${(e as Error).message}` });
  }

  const duracion = Date.now() - t0;
  await registrarResumen(supabase, pushEncolados, emailEncolados, skippedIdempotente, errores, duracion);

  return json(
    {
      ok: true,
      push: pushEncolados,
      push_cliente: pushClienteEncolados,
      emails: emailEncolados,
      skipped: skippedIdempotente,
      errores_count: errores.length,
      duracion_ms: duracion,
    },
    200,
  );
});

async function registrarItem(
  supabase: SupabaseClient,
  p: PlanRow,
  canal: 'push' | 'email_cliente' | 'push_cliente',
  resultado: 'ok' | 'skipped' | 'error',
  detalle: string | null,
): Promise<void> {
  // upsert por unique (vencimiento_id, offset_dias, canal). Si ya existía
  // como 'error', queda re-escrito al nuevo resultado.
  const { error } = await supabase
    .from('dispatch_vencimientos_log')
    .upsert(
      {
        vencimiento_id: p.vencimiento_id,
        offset_dias: p.offset_dias,
        canal,
        resultado,
        vencimientos_procesados: 0,
        emails_encolados: 0,
        errores: detalle ? [{ mensaje: detalle }] : [],
      },
      { onConflict: 'vencimiento_id,offset_dias,canal' },
    );
  if (error) {
    // No rompemos por un error de log; lo dejamos visible.
    console.error('log_item upsert', error.message);
  }
}

async function registrarResumen(
  supabase: SupabaseClient,
  push: number,
  emails: number,
  skipped: number,
  errores: ErrorLog[],
  duracion: number,
): Promise<void> {
  await supabase.from('dispatch_vencimientos_log').insert({
    vencimientos_procesados: push + emails + skipped,
    emails_encolados: emails,
    errores: errores as unknown as Record<string, unknown>[],
    duracion_ms: duracion,
    // vencimiento_id queda NULL → es una fila-resumen.
  });
}

interface EncolarParams {
  template: string;
  toEmail: string;
  toNombre: string;
  variables: Record<string, unknown>;
  administracionId: string | null;
  consorcioId: string | null;
  relatedTable: string;
  relatedId: string;
  prioridad: number;
}

async function safeEncolarEmail(
  supabase: SupabaseClient,
  p: EncolarParams,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  // Reescribimos la lógica del RPC public.encolar_email (mig 0024) en JS
  // para esquivar el guard de tenancy. Service-role bypassa RLS, y este
  // edge function es internal-only (CRON_SECRET) — sin riesgo de abuso.
  try {
    const { data: tpl, error: errTpl } = await supabase
      .from('email_templates')
      .select('slug, asunto')
      .eq('slug', p.template)
      .eq('activo', true)
      .maybeSingle();
    if (errTpl) return { ok: false, error: `template_lookup: ${errTpl.message}` };
    if (!tpl) return { ok: false, error: `template_${p.template}_no_existe` };

    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from('email_queue')
      .insert({
        kind: 'workflow',
        template_slug: tpl.slug,
        to_email: p.toEmail,
        to_nombre: p.toNombre,
        variables: p.variables,
        prioridad: p.prioridad,
        programado_para: now,
        administracion_id: p.administracionId,
        consorcio_id: p.consorcioId,
        related_table: p.relatedTable,
        related_id: p.relatedId,
        subject: tpl.asunto,
        scheduled_at: now,
        comprobante_ids: [],
        parte: 1,
        partes_total: 1,
      })
      .select('id')
      .single();
    if (error) return { ok: false, error: `insert_email_queue: ${error.message}` };
    return { ok: true, id: data.id as string };
  } catch (e) {
    return { ok: false, error: `encolar_email_throw: ${(e as Error).message}` };
  }
}

function json(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
