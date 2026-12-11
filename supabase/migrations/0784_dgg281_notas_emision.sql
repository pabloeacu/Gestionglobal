-- 0784 · DGG-281 · Emisión de Notas (cartas institucionales)
--
-- Herramienta de gerencia para componer y emitir NOTAS institucionales en PDF
-- con el formato de las constancias (membrete + firmas + pie), en dos variantes:
--   · 'fundplata'       → membrete FUNDPLATA (logo + firmas Parente/Acuña)
--   · 'gestion_global'  → membrete Gestión Global (la estrella + firma Saveriano)
-- El usuario sólo coloca destinatario (tipeado o desde la librería de usuales),
-- asunto y cuerpo; el resto (membrete, firmas, fecha, autofit) se arma solo y se
-- renderiza browser-side (reusa el renderer de la constancia + autofit).
--
-- 100% ADITIVO: tabla + RPCs + bucket PROPIOS. NO toca constancias/certificados
-- (acoplados a matrícula de alumno, por eso van aparte), ni cj_documentos.
--
-- Citas: regla 4 (queries en services/), regla 5 (RPC SD + search_path),
-- regla 6 (GRANT explícito post-0130), regla 12 (panel staff-only · gerentes),
-- clonado del patrón 0085 (Generación CJ).

-- =========================================================================
-- 1) Tabla notas
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.notas (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Membrete / subsección. Fija la identidad de marca (logo + firmas + pie).
  membrete             text NOT NULL CHECK (membrete IN ('fundplata', 'gestion_global')),

  -- Destinatario: bloque multilínea impreso + nombre corto (grilla/saludo) + email (envío)
  destinatario_bloque  text NOT NULL,
  destinatario_nombre  text NOT NULL,
  destinatario_email   text,                                  -- nullable: sin email no se puede mailear

  -- Contenido de la carta
  asunto               text NOT NULL,                         -- línea "Asunto:" impresa + título en la grilla
  cuerpo               text NOT NULL DEFAULT '',              -- párrafos \n\n, **negrita** inline
  lugar                text NOT NULL DEFAULT 'Buenos Aires',  -- "{lugar}, {fecha larga}"

  -- PDF generado (storage path en bucket notas)
  pdf_storage_path     text,
  pdf_generated_at     timestamptz,

  -- Email: cuándo/ a quién se mandó por última vez (puede mandarse N veces)
  last_emailed_at      timestamptz,
  last_emailed_to      text,

  created_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notas_membrete_created_at
  ON public.notas (membrete, created_at DESC);

ALTER TABLE public.notas ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.notas TO authenticated;

DROP POLICY IF EXISTS notas_staff_all ON public.notas;
CREATE POLICY notas_staff_all ON public.notas
  FOR ALL TO authenticated
  USING (private.is_staff())
  WITH CHECK (private.is_staff());

COMMENT ON TABLE public.notas IS
  'DGG-281 · Notas institucionales emitidas desde gerencia (membrete FUNDPLATA o Gestión Global). Cada una produce un PDF descargable + email opcional. Aditiva: no se acopla a matrícula como las constancias.';

-- =========================================================================
-- 2) Tabla nota_destinatarios (librería de destinatarios usuales)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.nota_destinatarios (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre      text NOT NULL,                    -- etiqueta corta (ej "RPAC · Lic. Carlos Capasso")
  bloque      text NOT NULL,                    -- bloque multilínea impreso
  email       text,                             -- sugerencia de email (opcional)
  orden       int NOT NULL DEFAULT 0,
  created_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.nota_destinatarios ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.nota_destinatarios TO authenticated;

DROP POLICY IF EXISTS nota_destinatarios_staff_all ON public.nota_destinatarios;
CREATE POLICY nota_destinatarios_staff_all ON public.nota_destinatarios
  FOR ALL TO authenticated
  USING (private.is_staff())
  WITH CHECK (private.is_staff());

COMMENT ON TABLE public.nota_destinatarios IS
  'DGG-281 · Destinatarios usuales reutilizables para la emisión de notas (ej. RPAC).';

-- =========================================================================
-- 3) Triggers updated_at
-- =========================================================================
CREATE OR REPLACE FUNCTION public.notas_touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END;
$$;

DROP TRIGGER IF EXISTS notas_touch ON public.notas;
CREATE TRIGGER notas_touch
  BEFORE UPDATE ON public.notas
  FOR EACH ROW EXECUTE FUNCTION public.notas_touch_updated_at();

DROP TRIGGER IF EXISTS nota_destinatarios_touch ON public.nota_destinatarios;
CREATE TRIGGER nota_destinatarios_touch
  BEFORE UPDATE ON public.nota_destinatarios
  FOR EACH ROW EXECUTE FUNCTION public.notas_touch_updated_at();

-- =========================================================================
-- 4) RPCs de notas (SECURITY DEFINER + is_staff, patrón 0085)
-- =========================================================================

CREATE OR REPLACE FUNCTION public.nota_crear(
  p_membrete            text,
  p_destinatario_bloque text,
  p_destinatario_nombre text,
  p_destinatario_email  text,
  p_asunto              text,
  p_cuerpo              text,
  p_lugar               text
)
RETURNS public.notas
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row public.notas;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo staff' USING ERRCODE = '42501';
  END IF;
  IF p_membrete NOT IN ('fundplata', 'gestion_global') THEN
    RAISE EXCEPTION 'membrete inválido' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.notas (
    membrete, destinatario_bloque, destinatario_nombre, destinatario_email,
    asunto, cuerpo, lugar, created_by
  ) VALUES (
    p_membrete, p_destinatario_bloque, p_destinatario_nombre,
    NULLIF(p_destinatario_email, ''),
    p_asunto, COALESCE(p_cuerpo, ''),
    COALESCE(NULLIF(p_lugar, ''), 'Buenos Aires'),
    auth.uid()
  ) RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;
GRANT EXECUTE ON FUNCTION public.nota_crear(text,text,text,text,text,text,text) TO authenticated;


CREATE OR REPLACE FUNCTION public.nota_actualizar(
  p_id                  uuid,
  p_membrete            text,
  p_destinatario_bloque text,
  p_destinatario_nombre text,
  p_destinatario_email  text,
  p_asunto              text,
  p_cuerpo              text,
  p_lugar               text
)
RETURNS public.notas
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row public.notas;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo staff' USING ERRCODE = '42501';
  END IF;
  IF p_membrete NOT IN ('fundplata', 'gestion_global') THEN
    RAISE EXCEPTION 'membrete inválido' USING ERRCODE = '22023';
  END IF;

  UPDATE public.notas SET
    membrete            = p_membrete,
    destinatario_bloque = p_destinatario_bloque,
    destinatario_nombre = p_destinatario_nombre,
    destinatario_email  = NULLIF(p_destinatario_email, ''),
    asunto              = p_asunto,
    cuerpo              = COALESCE(p_cuerpo, ''),
    lugar               = COALESCE(NULLIF(p_lugar, ''), 'Buenos Aires'),
    -- al editar contenido invalidamos el PDF previo (debe regenerarse)
    pdf_storage_path    = NULL,
    pdf_generated_at    = NULL
  WHERE id = p_id
  RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Nota % no encontrada', p_id USING ERRCODE = '42P01';
  END IF;
  RETURN v_row;
END;
$$;
GRANT EXECUTE ON FUNCTION public.nota_actualizar(uuid,text,text,text,text,text,text,text) TO authenticated;


-- Setea el path del PDF generado (lo llama el frontend tras subir a storage)
CREATE OR REPLACE FUNCTION public.nota_marcar_pdf(p_id uuid, p_storage_path text)
RETURNS public.notas
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row public.notas;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo staff' USING ERRCODE = '42501';
  END IF;
  UPDATE public.notas SET
    pdf_storage_path = p_storage_path,
    pdf_generated_at = now()
  WHERE id = p_id
  RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Nota % no encontrada', p_id USING ERRCODE = '42P01';
  END IF;
  RETURN v_row;
END;
$$;
GRANT EXECUTE ON FUNCTION public.nota_marcar_pdf(uuid, text) TO authenticated;


CREATE OR REPLACE FUNCTION public.nota_eliminar(p_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo staff' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.notas WHERE id = p_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.nota_eliminar(uuid) TO authenticated;


-- Nota: el marcado de "enviada" (last_emailed_at/to) lo hace la edge
-- nota-enviar-pdf con un UPDATE directo bajo service_role (bypassa RLS), NO una
-- RPC: una RPC gateada con is_staff() falla bajo service_role (auth.uid()=NULL)
-- → E-GG-325. Patrón de cj-enviar-pdf.


-- Listado para la grilla (filtrado por membrete/subsección)
CREATE OR REPLACE FUNCTION public.notas_listar(p_membrete text)
RETURNS TABLE (
  id                   uuid,
  membrete             text,
  asunto               text,
  destinatario_nombre  text,
  destinatario_email   text,
  pdf_storage_path     text,
  pdf_generated_at     timestamptz,
  last_emailed_at      timestamptz,
  last_emailed_to      text,
  created_at           timestamptz
)
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
STABLE
AS $$
  SELECT id, membrete, asunto, destinatario_nombre, destinatario_email,
         pdf_storage_path, pdf_generated_at, last_emailed_at, last_emailed_to,
         created_at
  FROM public.notas
  WHERE private.is_staff()
    AND (p_membrete IS NULL OR membrete = p_membrete)
  ORDER BY created_at DESC;
$$;
GRANT EXECUTE ON FUNCTION public.notas_listar(text) TO authenticated;


-- Get full por id (para reabrir editor)
CREATE OR REPLACE FUNCTION public.nota_get(p_id uuid)
RETURNS public.notas
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
STABLE
AS $$
  SELECT * FROM public.notas
   WHERE id = p_id AND private.is_staff()
   LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION public.nota_get(uuid) TO authenticated;

-- =========================================================================
-- 5) RPCs de destinatarios usuales
-- =========================================================================
CREATE OR REPLACE FUNCTION public.nota_destinatarios_listar()
RETURNS SETOF public.nota_destinatarios
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
STABLE
AS $$
  SELECT * FROM public.nota_destinatarios
   WHERE private.is_staff()
   ORDER BY orden ASC, nombre ASC;
$$;
GRANT EXECUTE ON FUNCTION public.nota_destinatarios_listar() TO authenticated;


CREATE OR REPLACE FUNCTION public.nota_destinatario_crear(
  p_nombre text, p_bloque text, p_email text
)
RETURNS public.nota_destinatarios
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row public.nota_destinatarios;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo staff' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.nota_destinatarios (nombre, bloque, email, created_by)
  VALUES (p_nombre, p_bloque, NULLIF(p_email, ''), auth.uid())
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;
GRANT EXECUTE ON FUNCTION public.nota_destinatario_crear(text, text, text) TO authenticated;


CREATE OR REPLACE FUNCTION public.nota_destinatario_eliminar(p_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo staff' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.nota_destinatarios WHERE id = p_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.nota_destinatario_eliminar(uuid) TO authenticated;

-- =========================================================================
-- 6) Storage bucket privado notas
-- =========================================================================
INSERT INTO storage.buckets (id, name, public)
VALUES ('notas', 'notas', false)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "notas_staff_read" ON storage.objects;
CREATE POLICY "notas_staff_read" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'notas' AND private.is_staff());

DROP POLICY IF EXISTS "notas_staff_write" ON storage.objects;
CREATE POLICY "notas_staff_write" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'notas' AND private.is_staff());

DROP POLICY IF EXISTS "notas_staff_update" ON storage.objects;
CREATE POLICY "notas_staff_update" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'notas' AND private.is_staff())
  WITH CHECK (bucket_id = 'notas' AND private.is_staff());

DROP POLICY IF EXISTS "notas_staff_delete" ON storage.objects;
CREATE POLICY "notas_staff_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'notas' AND private.is_staff());

-- =========================================================================
-- 7) Seed: destinatario usual del RPAC (igual que el bloque de las constancias)
-- =========================================================================
INSERT INTO public.nota_destinatarios (nombre, bloque, email, orden)
SELECT
  'RPAC · Lic. Carlos Capasso',
  E'Responsable Ejecutivo\nde la Unidad de Coordinación\ndel Registro Público de Administradores\nde Consorcios de Propiedad Horizontal\nde la Provincia de Buenos Aires (RPAC)\nLic. Carlos Capasso\nS____________/____________D',
  NULL,
  0
WHERE NOT EXISTS (
  SELECT 1 FROM public.nota_destinatarios WHERE nombre = 'RPAC · Lic. Carlos Capasso'
);
