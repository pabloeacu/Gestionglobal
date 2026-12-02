-- 0765 · DGG-277 fix · el aviso "falta la encuesta" no debe pasar administracion_id
-- a encolar_email. encolar_email llama private.assert_administracion_access() cuando
-- el admin NO es NULL (tenancy guard R12), que RAISE si el contexto actual no tiene
-- acceso a esa administración. El aviso se dispara desde:
--   • el alumno al cumplir una condición (su JWT, otra administración que la suya en
--     muchos casos de cursada → el guard podía fallar),
--   • un cron/recompute de asistencia (sin JWT → el guard falla),
--   • el backfill one-time (contexto admin privilegiado → el guard falla).
-- En todos esos casos el mail quedaba atrapado por el EXCEPTION y no se encolaba
-- (sí salían campanita + push). El mail del alumno NO necesita metadata de tenancy;
-- pasar NULL evita el assert y el mail igual sale por la casilla 'cursos'.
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

  IF public.matricula_cumple_encuesta(p_matricula_id) THEN RETURN; END IF;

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

  BEGIN
    PERFORM public.notificar_usuario(
      v_mat.profile_id, 'encuesta_pendiente_cert',
      'Te falta la encuesta para tu certificado', v_cuerpo, v_url,
      jsonb_build_object('matricula_id', p_matricula_id, 'curso_id', v_mat.curso_id));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'avisar_encuesta_pendiente: notificar_usuario falló (mat %): %', p_matricula_id, SQLERRM;
  END;

  IF v_email IS NOT NULL AND btrim(v_email) <> '' AND v_email NOT ILIKE '%@padron.invalid' THEN
    BEGIN
      PERFORM public.encolar_email(
        'curso-encuesta-pendiente', lower(btrim(v_email)), initcap(v_nombre),
        jsonb_build_object(
          'nombre', v_nombre, 'nombre_curso', COALESCE(v_curso,'tu curso'),
          'cierre_frase', v_cierre,
          'cta_url', 'https://www.gestionglobal.ar' || v_url),
        NULL, NULL, 'curso_matriculas', p_matricula_id, 5::smallint);  -- admin=NULL: sin tenancy assert
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'avisar_encuesta_pendiente: encolar_email falló (mat %): %', p_matricula_id, SQLERRM;
    END;
  END IF;

  UPDATE public.curso_matriculas SET encuesta_pendiente_avisado_at = now() WHERE id = p_matricula_id;
END;
$fn$;