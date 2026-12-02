-- 0764 · DGG-277 · Aviso al alumno "te falta solo la encuesta para tu certificado"
-- Pedido de Pablo (2026-12-02). Dx% de alumnos que terminan todo menos la encuesta
-- de satisfacción se quedan esperando el certificado sin percatarse de que esa es
-- la condición pendiente (la encuesta se presentaba como "contanos tu experiencia").
--
-- Este archivo trae el MECANISMO reusable (columna idempotente + función + trigger
-- + plantilla de email). El copy distingue certificado AUTOMÁTICO (se emite y se
-- DESCARGA, ej. PBA) de certificado por GESTIÓN de gerencia (habilita la emisión,
-- ej. CABA) vía cert_emite_auto. Es espejo one-time de
-- private.matricula_avisar_cert_retenido (aviso de "cert retenido por pago").
--
-- La config puntual de cada curso (activar la encuesta de CABA, backfill de los
-- alumnos ya trabados) va como operación de datos aparte, no en esta migración.

-- 1) Guarda idempotente del aviso one-time.
ALTER TABLE public.curso_matriculas
  ADD COLUMN IF NOT EXISTS encuesta_pendiente_avisado_at timestamptz;

-- 2) Plantilla de email premium (manaxer-v1). {{cierre_frase}} = frase auto/gestión.
INSERT INTO public.email_templates
  (slug, nombre, asunto, from_casilla, kicker, titulo_visual, color_acento,
   mostrar_logo, body_html, body_text, cuerpo_html_visual, firma, cta_text, cta_url, layout_version,
   variables, activo)
VALUES (
  'curso-encuesta-pendiente',
  'Campus · falta la encuesta para el certificado',
  'Te falta un paso para tu certificado · {{nombre_curso}}',
  'cursos', 'CAMPUS', 'Estás a un paso de tu certificado', '#C46A10', true,
  -- body_html / body_text: fallback legacy (NOT NULL). El render real usa cuerpo_html_visual (manaxer-v1).
  '<p>¡{{nombre}}, felicitaciones por terminar {{nombre_curso}}! Te queda un último paso de 2 minutos: completar la encuesta de satisfacción. {{cierre_frase}}</p><p><a href="{{cta_url}}">Completar la encuesta</a></p>',
  '¡{{nombre}}, felicitaciones por terminar {{nombre_curso}}! Te queda un último paso de 2 minutos: completar la encuesta de satisfacción. {{cierre_frase}} Completala acá: {{cta_url}}',
  '<p style="margin:0 0 14px;">¡<strong>{{nombre}}</strong>, felicitaciones por terminar <strong>{{nombre_curso}}</strong>! 🎓</p>'
  || '<p style="margin:0 0 16px;">Te queda <strong>un último paso</strong> de 2 minutos: completar la <strong>encuesta de satisfacción</strong>. {{cierre_frase}}</p>'
  || '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 2px;"><tr><td>'
  || '<a href="{{cta_url}}" target="_blank" rel="noopener" style="display:inline-block;background:#C46A10;border-radius:8px;padding:12px 22px;font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;">📝 Completar la encuesta (2 min)</a>'
  || '</td></tr></table>',
  'Equipo de Campus · Gestión Global',
  'Ir al campus', 'https://www.gestionglobal.ar/portal/campus',
  'manaxer-v1',
  '["nombre","nombre_curso","cierre_frase","cta_url"]'::jsonb,
  true
)
ON CONFLICT (slug) DO UPDATE SET
  nombre=EXCLUDED.nombre, asunto=EXCLUDED.asunto, from_casilla=EXCLUDED.from_casilla,
  kicker=EXCLUDED.kicker, titulo_visual=EXCLUDED.titulo_visual, color_acento=EXCLUDED.color_acento,
  mostrar_logo=EXCLUDED.mostrar_logo, cuerpo_html_visual=EXCLUDED.cuerpo_html_visual,
  firma=EXCLUDED.firma, cta_text=EXCLUDED.cta_text, cta_url=EXCLUDED.cta_url,
  layout_version=EXCLUDED.layout_version, variables=EXCLUDED.variables, activo=true,
  updated_at=now();

-- 3) Función one-time: avisa al ALUMNO cuando SÓLO le falta la encuesta.
CREATE OR REPLACE FUNCTION private.matricula_avisar_encuesta_pendiente(p_matricula_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $fn$
DECLARE
  v_mat record; v_total int; v_pend_no_enc int; v_cnt_no_enc int;
  v_auto boolean; v_curso text; v_slug text; v_email text; v_nombre text;
  v_cierre text; v_cuerpo text; v_url text;
BEGIN
  SELECT m.* INTO v_mat FROM public.curso_matriculas m WHERE m.id = p_matricula_id;
  IF v_mat.id IS NULL OR v_mat.encuesta_pendiente_avisado_at IS NOT NULL THEN RETURN; END IF;
  IF v_mat.estado NOT IN ('activa','completada') THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.certificados ct
             WHERE ct.matricula_id = p_matricula_id AND ct.revocado_at IS NULL) THEN RETURN; END IF;

  -- La encuesta tiene que estar REQUERIDA y pendiente (true = ya cumplida o no requerida).
  IF public.matricula_cumple_encuesta(p_matricula_id) THEN RETURN; END IF;

  -- Todas las condiciones que NO son encuesta deben estar cumplidas, y debe existir
  -- al menos una (= hubo cursada real; no dispara al matricularse).
  SELECT count(*) FILTER (WHERE cc.activa),
         count(*) FILTER (WHERE cc.activa AND cc.tipo <> 'encuesta' AND NOT COALESCE(mc.cumplida,false)),
         count(*) FILTER (WHERE cc.activa AND cc.tipo <> 'encuesta')
    INTO v_total, v_pend_no_enc, v_cnt_no_enc
    FROM public.curso_condiciones_config cc
    LEFT JOIN public.matricula_condiciones mc
      ON mc.condicion_id = cc.id AND mc.matricula_id = p_matricula_id
   WHERE cc.curso_id = v_mat.curso_id;
  IF v_cnt_no_enc < 1 OR v_pend_no_enc <> 0 THEN RETURN; END IF;

  SELECT c.cert_emite_auto, c.titulo, c.slug INTO v_auto, v_curso, v_slug
    FROM public.cursos c WHERE c.id = v_mat.curso_id;
  SELECT u.email, COALESCE(NULLIF(btrim(p.full_name),''), split_part(u.email,'@',1))
    INTO v_email, v_nombre
    FROM public.profiles p LEFT JOIN auth.users u ON u.id = p.id
   WHERE p.id = v_mat.profile_id;

  v_url := '/portal/campus/' || COALESCE(v_slug,'');
  IF COALESCE(v_auto, true) THEN
    v_cierre := 'Apenas la completes, tu certificado se emite automáticamente y vas a poder descargarlo desde el campus.';
    v_cuerpo := 'Terminaste ' || COALESCE(v_curso,'tu curso') || '. Completá la encuesta (2 min) y tu certificado queda listo para descargar.';
  ELSE
    v_cierre := 'Es el último requisito para habilitar tu certificado; una vez emitido te avisamos para que lo descargues.';
    v_cuerpo := 'Terminaste ' || COALESCE(v_curso,'tu curso') || '. Completá la encuesta (2 min) para habilitar tu certificado.';
  END IF;

  -- Campanita + push (no bloquea).
  BEGIN
    PERFORM public.notificar_usuario(
      v_mat.profile_id, 'encuesta_pendiente_cert',
      'Te falta la encuesta para tu certificado', v_cuerpo, v_url,
      jsonb_build_object('matricula_id', p_matricula_id, 'curso_id', v_mat.curso_id));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'avisar_encuesta_pendiente: notificar_usuario falló (mat %): %', p_matricula_id, SQLERRM;
  END;

  -- Mail transaccional (sólo con email válido; no bloquea).
  IF v_email IS NOT NULL AND btrim(v_email) <> '' AND v_email NOT ILIKE '%@padron.invalid' THEN
    BEGIN
      PERFORM public.encolar_email(
        'curso-encuesta-pendiente', lower(btrim(v_email)), initcap(v_nombre),
        jsonb_build_object(
          'nombre', v_nombre, 'nombre_curso', COALESCE(v_curso,'tu curso'),
          'cierre_frase', v_cierre,
          'cta_url', 'https://www.gestionglobal.ar' || v_url),
        v_mat.administracion_id, NULL, 'curso_matriculas', p_matricula_id, 5::smallint);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'avisar_encuesta_pendiente: encolar_email falló (mat %): %', p_matricula_id, SQLERRM;
    END;
  END IF;

  UPDATE public.curso_matriculas SET encuesta_pendiente_avisado_at = now() WHERE id = p_matricula_id;
END;
$fn$;

-- 4) Trigger: cuando una condición pasa a cumplida (false→true), re-evaluar.
--    Si la que se cumplió fue la ÚLTIMA no-encuesta, la función dispara el aviso;
--    si fue la encuesta misma, matricula_cumple_encuesta ya da true y no avisa.
CREATE OR REPLACE FUNCTION private.tg_matricula_cond_avisar_encuesta()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $tg$
BEGIN
  BEGIN
    PERFORM private.matricula_avisar_encuesta_pendiente(NEW.matricula_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'tg_matricula_cond_avisar_encuesta: % (mat %)', SQLERRM, NEW.matricula_id;
  END;
  RETURN NULL;
END;
$tg$;

DROP TRIGGER IF EXISTS trg_matricula_cond_avisar_encuesta ON public.matricula_condiciones;
CREATE TRIGGER trg_matricula_cond_avisar_encuesta
AFTER UPDATE OF cumplida ON public.matricula_condiciones
FOR EACH ROW WHEN (NEW.cumplida AND NOT COALESCE(OLD.cumplida, false))
EXECUTE FUNCTION private.tg_matricula_cond_avisar_encuesta();
