-- 0807_dgg291_ddjj_caba_agenda_y_templates.sql
-- DGG-291 · Bloque B (fixes del repaso DDJJ), parte 2:
--
--   #4 (E-GG-356) — CABA sin aviso proactivo. Hasta hoy sólo PBA tenía filas
--      `vencimientos` tipo 'ddjj_anual' (las crea `tracking_programar_vencimientos_rpac`
--      al cerrar inscripción/renovación — flujo que CABA no tiene porque GG NO
--      hace su gestoría). Resultado: el cliente CABA sólo veía el banner pasivo
--      de /portal/ddjj, nunca un mail/push proactivo. Pablo: que reciba aviso
--      proactivo REAL, aclarando que GG NO hace la gestoría CABA (a diferencia
--      de PBA) y que es un servicio de "agenda profesional para que nada se le
--      pase". Mecanismo: función idempotente `private.vencimientos_ensure_ddjj_caba()`
--      que materializa una fila ddjj_anual (jurisdiccion='caba', origen=
--      'gestion_global', notificar_cliente=true, alarmas {60,30,15}) en el
--      próximo 30/11 (fecha DDJJ CABA que ya infiere `perfil_regulatorio_calc`),
--      para cada CABA matriculado con email+portal y SIN fila vigente futura.
--      Se corre ahora (materializa las 3) + cron mensual (auto-refresca cada año).
--
--   #2 (E-GG-357) — coherencia home↔/portal/ddjj para CABA. Al existir la fila,
--      `perfil_regulatorio_calc` la toma como 'confirmado' (misma fecha que ya
--      mostraba por inferencia → cero cambio visible), el dashboard "Próximos
--      vencimientos" la incluye cuando entra en la ventana de 90d, y la tarjeta
--      de oportunidad 'ddjj_proxima' (≤60d) ahora también aplica a CABA. Antes
--      el home CABA estaba MUDO sobre la DDJJ mientras /portal/ddjj la mostraba.
--
--   #5 (E-GG-358) — el mail de vencimiento DDJJ usaba la plantilla genérica
--      `vencimiento_alerta_cliente` (sin CTA, sin deep-link al portal DDJJ) y la
--      campanita caía a /portal. Dos plantillas dedicadas con CTA → /portal/ddjj:
--      'vencimiento-ddjj-cliente' (PBA: "la gestionamos por vos") y
--      'vencimiento-ddjj-caba' (CABA: "esta la presentás vos, te la recordamos").
--      El ruteo por tipo/jurisdicción + deep-link viven en el edge dispatch-
--      vencimientos (se redeploya aparte; drift R7 = sólo comentarios, verificado).
--
-- Aditivo. Sin cambio de firmas de RPC públicas. R18: smoke e2e de la función de
-- materialización en BEGIN/ROLLBACK tras aplicar.

-- ---------------------------------------------------------------------------
-- #5 · Plantillas de email dedicadas (layout manaxer-v1, estilo fragmento).
-- ---------------------------------------------------------------------------
INSERT INTO public.email_templates
  (slug, nombre, asunto, kicker, titulo_visual, color_acento, mostrar_logo,
   body_html, cuerpo_html_visual, firma, incluir_tabla_envio, cta_text, cta_url, layout_version, activo, variables, from_casilla)
VALUES
  ('vencimiento-ddjj-cliente',
   'Vencimiento DDJJ anual (cliente PBA)',
   'Tu DDJJ anual vence el {{fecha_vencimiento}} · Gestión Global',
   'OBLIGACIÓN ANUAL',
   'Se acerca tu Declaración Jurada anual, {{nombre_contacto}}',
   '#009ECA', true,
   '<!-- manaxer-v1 -->',
   '<p style="margin:0 0 12px;color:#1e293b;">Tu <strong>Declaración Jurada anual</strong> ante el RPAC vence el <strong>{{fecha_vencimiento}}</strong> (en {{dias_restantes}} días).</p>'
   '<p style="margin:0 0 12px;background:#E7F1F9;border-left:4px solid #009ECA;border-radius:8px;padding:12px 14px;color:#155e75;">La <strong>gestionamos por vos</strong>. Ingresá a tu portal para ver el estado, tus credenciales y el paso a paso.</p>'
   '<p style="margin:0;color:#475569;font-size:14px;">Si ya la presentaste, ignorá este aviso. Ante cualquier duda, respondé a este correo y te ayudamos.</p>',
   'Equipo Gestión Global', false,
   'Ir a mi DDJJ', 'https://gestionglobal.ar/portal/ddjj?origen=aviso',
   'manaxer-v1', true,
   '["nombre_contacto","fecha_vencimiento","dias_restantes"]'::jsonb, 'general'),

  ('vencimiento-ddjj-caba',
   'Vencimiento DDJJ anual (cliente CABA · agenda)',
   'Recordatorio: tu DDJJ anual (CABA) vence el {{fecha_vencimiento}} · Gestión Global',
   'TU AGENDA PROFESIONAL',
   'Se acerca tu DDJJ anual (RPA CABA), {{nombre_contacto}}',
   '#009ECA', true,
   '<!-- manaxer-v1 -->',
   '<p style="margin:0 0 12px;color:#1e293b;">Tu <strong>Declaración Jurada anual</strong> ante el RPA de la Ciudad de Buenos Aires vence el <strong>{{fecha_vencimiento}}</strong> (en {{dias_restantes}} días).</p>'
   '<p style="margin:0 0 12px;background:#FFF7ED;border-left:4px solid #C46A10;border-radius:8px;padding:12px 14px;color:#9a3412;">A diferencia de PBA, <strong>esta presentación no la gestionamos nosotros</strong>: la realizás vos ante el RPA de CABA. Te la recordamos como parte de tu <strong>agenda profesional</strong>, para que nada se te pase.</p>'
   '<p style="margin:0;color:#475569;font-size:14px;">En tu portal tenés el acceso y el paso a paso para presentarla sin vueltas.</p>',
   'Equipo Gestión Global', false,
   'Ver cómo presentarla', 'https://gestionglobal.ar/portal/ddjj?origen=aviso',
   'manaxer-v1', true,
   '["nombre_contacto","fecha_vencimiento","dias_restantes"]'::jsonb, 'general')
ON CONFLICT (slug) DO UPDATE SET
  nombre=EXCLUDED.nombre, asunto=EXCLUDED.asunto, kicker=EXCLUDED.kicker,
  titulo_visual=EXCLUDED.titulo_visual, color_acento=EXCLUDED.color_acento,
  mostrar_logo=EXCLUDED.mostrar_logo, cuerpo_html_visual=EXCLUDED.cuerpo_html_visual,
  firma=EXCLUDED.firma, incluir_tabla_envio=EXCLUDED.incluir_tabla_envio,
  cta_text=EXCLUDED.cta_text, cta_url=EXCLUDED.cta_url, layout_version=EXCLUDED.layout_version,
  activo=true, variables=EXCLUDED.variables, from_casilla=EXCLUDED.from_casilla, updated_at=now();

-- ---------------------------------------------------------------------------
-- #4 · Materializador idempotente de la DDJJ CABA (agenda profesional).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.vencimientos_ensure_ddjj_caba()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
DECLARE
  v_count int := 0;
  r record;
  v_fecha date;
BEGIN
  -- Tidy: las filas CABA ya vencidas (vigentes pero con fecha pasada) pasan a
  -- 'vencido' para no acumular ruido año a año. Acotado a CABA ddjj_anual.
  UPDATE public.vencimientos
     SET estado = 'vencido'
   WHERE tipo = 'ddjj_anual' AND jurisdiccion = 'caba'
     AND estado = 'vigente' AND fecha_vencimiento < CURRENT_DATE;

  -- Próximo 30/11 (fecha DDJJ CABA, espejo de perfil_regulatorio_calc).
  v_fecha := CASE
    WHEN make_date(EXTRACT(YEAR FROM CURRENT_DATE)::int, 11, 30) >= CURRENT_DATE
      THEN make_date(EXTRACT(YEAR FROM CURRENT_DATE)::int, 11, 30)
    ELSE make_date(EXTRACT(YEAR FROM CURRENT_DATE)::int + 1, 11, 30)
  END;

  FOR r IN
    SELECT DISTINCT me.administracion_id AS admin_id
    FROM public.matricula_extra me
    JOIN public.administraciones a ON a.id = me.administracion_id
    WHERE me.jurisdiccion = 'caba'
      AND a.matricula_rpac IS NULL                 -- CABA puro (no PBA)
      AND nullif(btrim(a.email), '') IS NOT NULL   -- con email
      AND a.user_id IS NOT NULL                    -- con portal (para push/campanita)
      AND NOT EXISTS (
        SELECT 1 FROM public.vencimientos v
        WHERE v.administracion_id = me.administracion_id
          AND v.tipo = 'ddjj_anual' AND v.estado = 'vigente'
          AND v.fecha_vencimiento >= CURRENT_DATE
      )
  LOOP
    INSERT INTO public.vencimientos
      (tipo, sujeto, sujeto_id, administracion_id, fecha_vencimiento, fecha_emision,
       descripcion, estado, alarmas_offsets, notificar_cliente, origen, jurisdiccion)
    VALUES
      ('ddjj_anual', 'administracion', r.admin_id, r.admin_id, v_fecha, CURRENT_DATE,
       'DDJJ anual RPA (CABA) · agenda profesional', 'vigente', '{60,30,15}'::int[],
       true, 'gestion_global', 'caba');
    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$function$;

COMMENT ON FUNCTION private.vencimientos_ensure_ddjj_caba() IS
  'DGG-291/E-GG-356: materializa la DDJJ CABA (30/11) como vencimiento de agenda para cada CABA matriculado sin fila vigente futura. Idempotente. Corrida por cron mensual gg-ddjj-caba-ensure.';

-- Materializar ahora (las 3 CABA actuales → 30/11 próximo).
SELECT private.vencimientos_ensure_ddjj_caba();

-- Cron mensual (1 de cada mes, 06:00 UTC = 03:00 AR) para auto-refrescar tras
-- cada 30/11 y cubrir altas CABA futuras. Idempotente: si ya hay fila vigente
-- futura, no crea nada.
SELECT cron.schedule(
  'gg-ddjj-caba-ensure',
  '0 6 1 * *',
  $$ SELECT private.vencimientos_ensure_ddjj_caba(); $$
);
