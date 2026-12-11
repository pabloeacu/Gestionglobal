-- 0785 · DGG-282 · Wizard de Presupuestos (Captación)
--
-- Herramienta de gerencia para armar PRESUPUESTOS comerciales premium: se eligen
-- uno o varios servicios del catálogo, se toma el importe de referencia
-- (servicios.precio_publico, editable por presupuesto), narrativa por servicio, y
-- se emite UN PDF premium (portada + ficha por servicio + totales/condiciones).
--
-- Lección central del knowledge pack: cada presupuesto EMITIDO congela su propia
-- copia (snapshot jsonb) de líneas+precios+narrativa+condiciones → editar el
-- catálogo/precios después NO altera un presupuesto ya emitido. El `total` lo
-- recalcula el server desde el snapshot (consistencia contable · R18).
--
-- 100% ADITIVO: tabla + RPCs + bucket + secuencia PROPIOS. De lo pre-existente
-- SÓLO suma 2 columnas de narrativa a `servicios` (nullable/default, no rompe nada).
--
-- Citas: regla 2 (RLS), regla 4 (queries en services/), regla 5 (RPC SD +
-- search_path), regla 6 (GRANT explícito), regla 12 (panel staff-only),
-- R18 (total server-side), clonado del patrón 0784 (Notas).

-- =========================================================================
-- 1) Narrativa comercial en el catálogo de servicios (aditivo)
--    Fuente única editable; el wizard la pre-carga y el snapshot la congela.
-- =========================================================================
ALTER TABLE public.servicios
  ADD COLUMN IF NOT EXISTS resumen_comercial text,
  ADD COLUMN IF NOT EXISTS incluye jsonb NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.servicios.resumen_comercial IS
  'DGG-282 · Texto de venta del servicio para presupuestos (1-2 oraciones). Editable; el wizard lo pre-carga y el snapshot lo congela.';
COMMENT ON COLUMN public.servicios.incluye IS
  'DGG-282 · Bullets "qué incluye" del servicio (jsonb array de strings) para el PDF de presupuesto.';

-- Seed de narrativa premium (voseo rioplatense, sin precios ni IVA).
UPDATE public.servicios SET
  resumen_comercial = 'Te gestionamos de punta a punta el alta de tu matrícula en el RPAC: armamos, revisamos y presentamos todo para que arranques habilitado sin perder tiempo en trámites.',
  incluye = '["Carga y validación de la documentación requerida","Presentación formal ante el RPAC","Asesoramiento personalizado en cada paso","Seguimiento del expediente hasta el alta"]'::jsonb
  WHERE codigo = 'rpac_inscripcion';

UPDATE public.servicios SET
  resumen_comercial = 'Renovamos tu matrícula año a año, al día con las nuevas exigencias y con asesoría personalizada, para que nunca se te venza ni te agarre desprevenido.',
  incluye = '["Revisión de los requisitos vigentes del año","Preparación y presentación de la renovación","Asesoría personalizada ante cambios normativos","Aviso y seguimiento para no pasarte de fecha"]'::jsonb
  WHERE codigo = 'rpac_renovacion';

UPDATE public.servicios SET
  resumen_comercial = 'Tramitamos el certificado que acredita tu matrícula vigente, el que te piden en asambleas y organismos. Lo gestionamos por vos para que lo tengas a mano y actualizado.',
  incluye = '["Solicitud del certificado ante el RPAC","Acreditación de matrícula vigente","Documento listo para asambleas y organismos","Gestión ágil cada vez que lo necesitás renovar"]'::jsonb
  WHERE codigo = 'rpac_certificado';

UPDATE public.servicios SET
  resumen_comercial = 'Presentás las declaraciones juradas de cada consorcio desde una plataforma que te guía paso a paso: orden, respaldo y cero olvidos, sin papeles sueltos ni corridas.',
  incluye = '["Plataforma digital guiada paso a paso","DDJJ organizada por cada consorcio","Respaldo documental de cada presentación","Alertas para no olvidarte ninguna"]'::jsonb
  WHERE codigo = 'rpac_ddjj';

UPDATE public.servicios SET
  resumen_comercial = 'Hacés el curso para renovar tu matrícula en CABA 100% online y a tu ritmo, con contenido al día y certificación de Gestar Educativa, desde nuestro campus virtual.',
  incluye = '["Cursado 100% asincrónico, a tu ritmo","Contenido actualizado a la normativa vigente","Campus virtual propio de Gestión Global","Certificación emitida por Gestar Educativa"]'::jsonb
  WHERE codigo = 'rpa_actualizacion';

UPDATE public.servicios SET
  resumen_comercial = 'Cursás en vivo la capacitación obligatoria para inscribirte por primera vez en el RPAC, con docentes expertos y certificación oficial vía FundPlata. El primer paso, bien dado.',
  incluye = '["Clases sincrónicas en vivo con docentes expertos","Contenido obligatorio para la inscripción inicial","Campus virtual propio de Gestión Global","Certificación oficial a través de FundPlata"]'::jsonb
  WHERE codigo = 'curso_formacion_rpac';

UPDATE public.servicios SET
  resumen_comercial = 'Renovás tu matrícula con el curso obligatorio en formato mixto: cuatro asignaturas a tu ritmo más dos clases en vivo, con manuales exclusivos y certificación vía FundPlata.',
  incluye = '["Cuatro asignaturas asincrónicas, a tu ritmo","Dos clases sincrónicas en vivo","Material y manuales exclusivos","Campus virtual propio de Gestión Global","Certificación oficial a través de FundPlata"]'::jsonb
  WHERE codigo = 'curso_actualizacion_rpac';

UPDATE public.servicios SET
  resumen_comercial = 'Administrás todos tus consorcios desde un solo lugar: ingresos, gastos, reportes y comunicaciones ordenados, con acceso online para los propietarios. Menos planilla, más gestión.',
  incluye = '["Gestión de ingresos y gastos por consorcio","Reportes y rendiciones claras","Comunicaciones con propietarios integradas","Acceso online para cada propietario","Todo en una sola plataforma web"]'::jsonb
  WHERE codigo = 'administracion_global';

UPDATE public.servicios SET
  resumen_comercial = 'Resolvé tus dudas de propiedad horizontal con abogados especializados: una respuesta documentada, con fundamento legal y aplicable a tu caso, para que decidas con respaldo.',
  incluye = '["Respuesta documentada por escrito","Fundamento legal de cada consulta","Enfoque aplicado a tu caso concreto","Equipo de abogados especializados en PH"]'::jsonb
  WHERE codigo = 'juridico_consulta';

UPDATE public.servicios SET
  resumen_comercial = 'Sumate a nuestros webinars, podcasts y charlas con especialistas: formación continua para estar siempre actualizado, sin costo. Porque somos aliados de tu tiempo.',
  incluye = '["Webinars con especialistas del sector","Podcasts y charlas a demanda","Temas de actualidad en propiedad horizontal","Acceso libre, sin costo"]'::jsonb
  WHERE codigo = 'capacitacion_gratuita';

-- =========================================================================
-- 2) Secuencia del número correlativo (P-0001, P-0002, …)
-- =========================================================================
CREATE SEQUENCE IF NOT EXISTS public.presupuesto_numero_seq START 1;

-- =========================================================================
-- 3) Tabla presupuestos
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.presupuestos (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  numero             text NOT NULL UNIQUE,              -- correlativo "P-0001"
  estado             text NOT NULL DEFAULT 'borrador'
                       CHECK (estado IN ('borrador', 'emitido')),

  -- Destinatario (contexto Captación: típicamente un prospecto, texto libre)
  dest_nombre        text NOT NULL,
  dest_cuit          text,
  dest_email         text,                              -- nullable: sin email no se puede mailear
  dest_bloque        text,                              -- organización / cargo / nota libre

  -- Vínculos opcionales (informativos; no acoplan la emisión)
  prospecto_id       uuid,                              -- sin FK: el prospecto vive en varias tablas de captación
  administracion_id  uuid REFERENCES public.administraciones(id) ON DELETE SET NULL,

  -- Condiciones comerciales
  mensaje            text,                              -- intro de portada
  validez_dias       int,
  forma_pago         text,
  descuento_modo     text NOT NULL DEFAULT 'none'
                       CHECK (descuento_modo IN ('none', 'monto', 'porcentaje')),
  descuento_valor    numeric NOT NULL DEFAULT 0,
  notas              text,
  moneda             text NOT NULL DEFAULT 'ARS',

  -- Snapshot congelado (líneas + narrativa + totales) y total denormalizado
  snapshot           jsonb NOT NULL,
  total              numeric NOT NULL DEFAULT 0,

  -- PDF generado (bucket presupuestos)
  pdf_storage_path   text,
  pdf_generated_at   timestamptz,

  -- Email
  last_emailed_at    timestamptz,
  last_emailed_to    text,

  created_by         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_presupuestos_estado_created_at
  ON public.presupuestos (estado, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_presupuestos_created_at
  ON public.presupuestos (created_at DESC);
-- R11: índice por FK (Postgres NO los crea) — evita seq-scan de presupuestos al
-- borrar una administración o un auth.user (ON DELETE SET NULL).
CREATE INDEX IF NOT EXISTS idx_presupuestos_administracion
  ON public.presupuestos (administracion_id) WHERE administracion_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_presupuestos_created_by
  ON public.presupuestos (created_by) WHERE created_by IS NOT NULL;

ALTER TABLE public.presupuestos ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.presupuestos TO authenticated;

DROP POLICY IF EXISTS presupuestos_staff_all ON public.presupuestos;
CREATE POLICY presupuestos_staff_all ON public.presupuestos
  FOR ALL TO authenticated
  USING (private.is_staff())
  WITH CHECK (private.is_staff());

COMMENT ON TABLE public.presupuestos IS
  'DGG-282 · Presupuestos comerciales emitidos desde Captación. Cada uno congela su snapshot (líneas+precios+narrativa) y produce un PDF premium. El total lo recalcula el server desde el snapshot.';

-- =========================================================================
-- 4) Trigger updated_at (simple; sin SECDEF — R17 n/a)
-- =========================================================================
CREATE OR REPLACE FUNCTION public.presupuestos_touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END;
$$;

DROP TRIGGER IF EXISTS presupuestos_touch ON public.presupuestos;
CREATE TRIGGER presupuestos_touch
  BEFORE UPDATE ON public.presupuestos
  FOR EACH ROW EXECUTE FUNCTION public.presupuestos_touch_updated_at();

-- =========================================================================
-- 5) Helper interno: recalcula el snapshot (líneas+totales) — fuente de verdad
-- =========================================================================
CREATE OR REPLACE FUNCTION private.presupuesto_recalc_snapshot(
  p_snapshot        jsonb,
  p_descuento_modo  text,
  p_descuento_valor numeric,
  OUT snapshot_out  jsonb,
  OUT total_out     numeric
)
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_lineas   jsonb;
  v_subtotal numeric;
  v_desc     numeric := 0;
  v_total    numeric;
BEGIN
  -- Recalcular subtotal de CADA línea = precio_unitario × max(1,cantidad)
  SELECT COALESCE(jsonb_agg(
           e || jsonb_build_object('subtotal',
             round( (e->>'precio_unitario')::numeric
                    * GREATEST(1, COALESCE((e->>'cantidad')::numeric, 1)), 2))
           ORDER BY ord), '[]'::jsonb)
    INTO v_lineas
    FROM jsonb_array_elements(COALESCE(p_snapshot->'lineas', '[]'::jsonb))
         WITH ORDINALITY AS t(e, ord);

  SELECT COALESCE(SUM((e->>'subtotal')::numeric), 0)
    INTO v_subtotal
    FROM jsonb_array_elements(v_lineas) AS e;
  v_subtotal := round(v_subtotal, 2);

  IF p_descuento_modo = 'porcentaje' THEN
    -- % clampeado a [0,100] → el descuento nunca supera el subtotal (total >= 0).
    v_desc := round(v_subtotal * LEAST(100, GREATEST(0, COALESCE(p_descuento_valor, 0))) / 100, 2);
  ELSIF p_descuento_modo = 'monto' THEN
    v_desc := round(LEAST(GREATEST(0, COALESCE(p_descuento_valor, 0)), v_subtotal), 2);
  END IF;

  v_total := round(v_subtotal - v_desc, 2);

  snapshot_out := p_snapshot || jsonb_build_object(
    'lineas', v_lineas,
    'subtotal', v_subtotal,
    'descuento_modo', p_descuento_modo,
    'descuento_valor', COALESCE(p_descuento_valor, 0),
    'descuento_calculado', v_desc,
    'total', v_total,
    'moneda', 'ARS'
  );
  total_out := v_total;
END;
$$;

-- =========================================================================
-- 6) RPCs (SECURITY DEFINER + is_staff, patrón 0784)
-- =========================================================================
CREATE OR REPLACE FUNCTION public.presupuesto_crear(
  p_estado            text,
  p_dest_nombre       text,
  p_dest_cuit         text,
  p_dest_email        text,
  p_dest_bloque       text,
  p_prospecto_id      uuid,
  p_administracion_id uuid,
  p_mensaje           text,
  p_validez_dias      int,
  p_forma_pago        text,
  p_descuento_modo    text,
  p_descuento_valor   numeric,
  p_notas             text,
  p_snapshot          jsonb
)
RETURNS public.presupuestos
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row      public.presupuestos;
  v_snapshot jsonb;
  v_total    numeric;
  v_numero   text;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo staff' USING ERRCODE = '42501';
  END IF;
  IF p_estado NOT IN ('borrador', 'emitido') THEN
    RAISE EXCEPTION 'estado inválido' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(btrim(p_dest_nombre), '') = '' THEN
    RAISE EXCEPTION 'El destinatario es obligatorio' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(COALESCE(p_snapshot->'lineas', '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'El presupuesto necesita al menos un servicio' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_snapshot, v_total
    FROM private.presupuesto_recalc_snapshot(p_snapshot, p_descuento_modo, p_descuento_valor);

  v_numero := 'P-' || lpad(nextval('public.presupuesto_numero_seq')::text, 4, '0');

  INSERT INTO public.presupuestos (
    numero, estado, dest_nombre, dest_cuit, dest_email, dest_bloque,
    prospecto_id, administracion_id, mensaje, validez_dias, forma_pago,
    descuento_modo, descuento_valor, notas, snapshot, total, created_by
  ) VALUES (
    v_numero, p_estado, p_dest_nombre, NULLIF(p_dest_cuit, ''), NULLIF(p_dest_email, ''),
    NULLIF(p_dest_bloque, ''), p_prospecto_id, p_administracion_id, NULLIF(p_mensaje, ''),
    p_validez_dias, NULLIF(p_forma_pago, ''), COALESCE(p_descuento_modo, 'none'),
    COALESCE(p_descuento_valor, 0), NULLIF(p_notas, ''), v_snapshot, v_total, auth.uid()
  ) RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;
GRANT EXECUTE ON FUNCTION public.presupuesto_crear(text,text,text,text,text,uuid,uuid,text,int,text,text,numeric,text,jsonb) TO authenticated;


CREATE OR REPLACE FUNCTION public.presupuesto_actualizar(
  p_id                uuid,
  p_estado            text,
  p_dest_nombre       text,
  p_dest_cuit         text,
  p_dest_email        text,
  p_dest_bloque       text,
  p_prospecto_id      uuid,
  p_administracion_id uuid,
  p_mensaje           text,
  p_validez_dias      int,
  p_forma_pago        text,
  p_descuento_modo    text,
  p_descuento_valor   numeric,
  p_notas             text,
  p_snapshot          jsonb
)
RETURNS public.presupuestos
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row      public.presupuestos;
  v_snapshot jsonb;
  v_total    numeric;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo staff' USING ERRCODE = '42501';
  END IF;
  IF p_estado NOT IN ('borrador', 'emitido') THEN
    RAISE EXCEPTION 'estado inválido' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(btrim(p_dest_nombre), '') = '' THEN
    RAISE EXCEPTION 'El destinatario es obligatorio' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(COALESCE(p_snapshot->'lineas', '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'El presupuesto necesita al menos un servicio' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_snapshot, v_total
    FROM private.presupuesto_recalc_snapshot(p_snapshot, p_descuento_modo, p_descuento_valor);

  UPDATE public.presupuestos SET
    estado            = p_estado,
    dest_nombre       = p_dest_nombre,
    dest_cuit         = NULLIF(p_dest_cuit, ''),
    dest_email        = NULLIF(p_dest_email, ''),
    dest_bloque       = NULLIF(p_dest_bloque, ''),
    prospecto_id      = p_prospecto_id,
    administracion_id = p_administracion_id,
    mensaje           = NULLIF(p_mensaje, ''),
    validez_dias      = p_validez_dias,
    forma_pago        = NULLIF(p_forma_pago, ''),
    descuento_modo    = COALESCE(p_descuento_modo, 'none'),
    descuento_valor   = COALESCE(p_descuento_valor, 0),
    notas             = NULLIF(p_notas, ''),
    snapshot          = v_snapshot,
    total             = v_total,
    -- al editar, el PDF previo queda obsoleto → debe regenerarse
    pdf_storage_path  = NULL,
    pdf_generated_at  = NULL
  WHERE id = p_id
  RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Presupuesto % no encontrado', p_id USING ERRCODE = '42P01';
  END IF;
  RETURN v_row;
END;
$$;
GRANT EXECUTE ON FUNCTION public.presupuesto_actualizar(uuid,text,text,text,text,text,uuid,uuid,text,int,text,text,numeric,text,jsonb) TO authenticated;


CREATE OR REPLACE FUNCTION public.presupuesto_marcar_pdf(p_id uuid, p_storage_path text)
RETURNS public.presupuestos
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row public.presupuestos;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo staff' USING ERRCODE = '42501';
  END IF;
  UPDATE public.presupuestos SET
    pdf_storage_path = p_storage_path,
    pdf_generated_at = now()
  WHERE id = p_id
  RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Presupuesto % no encontrado', p_id USING ERRCODE = '42P01';
  END IF;
  RETURN v_row;
END;
$$;
GRANT EXECUTE ON FUNCTION public.presupuesto_marcar_pdf(uuid, text) TO authenticated;


CREATE OR REPLACE FUNCTION public.presupuesto_eliminar(p_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo staff' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.presupuestos WHERE id = p_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.presupuesto_eliminar(uuid) TO authenticated;


-- Nota: el marcado de "enviado" (last_emailed_at/to) lo hace la edge
-- presupuesto-enviar-pdf con UPDATE directo bajo service_role (NO una RPC con
-- is_staff() → auth.uid()=NULL → 42501 silencioso, E-GG-334/325).


-- Get full por id (para reabrir el wizard)
CREATE OR REPLACE FUNCTION public.presupuesto_get(p_id uuid)
RETURNS public.presupuestos
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
STABLE
AS $$
  SELECT * FROM public.presupuestos
   WHERE id = p_id AND private.is_staff()
   LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION public.presupuesto_get(uuid) TO authenticated;


-- Listado paginado para la grilla (KPIs los calcula el front sobre el universo;
-- acá server-side con count total por ventana · R19). Devuelve total_count.
CREATE OR REPLACE FUNCTION public.presupuestos_listar(
  p_search text DEFAULT NULL,
  p_estado text DEFAULT NULL,
  p_desde  date DEFAULT NULL,
  p_hasta  date DEFAULT NULL,
  p_limit  int  DEFAULT 50,
  p_offset int  DEFAULT 0
)
RETURNS TABLE (
  id                 uuid,
  numero             text,
  estado             text,
  dest_nombre        text,
  dest_email         text,
  servicios_resumen  text,
  cantidad_servicios int,
  total              numeric,
  pdf_storage_path   text,
  pdf_generated_at   timestamptz,
  last_emailed_at    timestamptz,
  last_emailed_to    text,
  created_at         timestamptz,
  total_count        bigint
)
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
STABLE
AS $$
  WITH filtrados AS (
    SELECT p.*,
      (SELECT string_agg(e->>'nombre', ' · ')
         FROM jsonb_array_elements(p.snapshot->'lineas') AS e) AS serv_resumen,
      COALESCE(jsonb_array_length(p.snapshot->'lineas'), 0) AS serv_cant
    FROM public.presupuestos p
    WHERE private.is_staff()
      AND (p_estado IS NULL OR p.estado = p_estado)
      AND (p_desde IS NULL OR p.created_at >= p_desde::timestamptz)
      AND (p_hasta IS NULL OR p.created_at < (p_hasta::timestamptz + interval '1 day'))
      AND (
        p_search IS NULL OR btrim(p_search) = '' OR
        p.numero ILIKE '%' || btrim(p_search) || '%' OR
        p.dest_nombre ILIKE '%' || btrim(p_search) || '%' OR
        COALESCE(p.dest_email, '') ILIKE '%' || btrim(p_search) || '%'
      )
  )
  SELECT
    f.id, f.numero, f.estado, f.dest_nombre, f.dest_email,
    f.serv_resumen, f.serv_cant, f.total,
    f.pdf_storage_path, f.pdf_generated_at, f.last_emailed_at, f.last_emailed_to,
    f.created_at,
    count(*) OVER () AS total_count
  FROM filtrados f
  ORDER BY f.created_at DESC
  LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 200))
  OFFSET GREATEST(0, COALESCE(p_offset, 0));
$$;
GRANT EXECUTE ON FUNCTION public.presupuestos_listar(text,text,date,date,int,int) TO authenticated;

-- =========================================================================
-- 7) Storage bucket privado presupuestos
-- =========================================================================
INSERT INTO storage.buckets (id, name, public)
VALUES ('presupuestos', 'presupuestos', false)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "presupuestos_staff_read" ON storage.objects;
CREATE POLICY "presupuestos_staff_read" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'presupuestos' AND private.is_staff());

DROP POLICY IF EXISTS "presupuestos_staff_write" ON storage.objects;
CREATE POLICY "presupuestos_staff_write" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'presupuestos' AND private.is_staff());

DROP POLICY IF EXISTS "presupuestos_staff_update" ON storage.objects;
CREATE POLICY "presupuestos_staff_update" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'presupuestos' AND private.is_staff())
  WITH CHECK (bucket_id = 'presupuestos' AND private.is_staff());

DROP POLICY IF EXISTS "presupuestos_staff_delete" ON storage.objects;
CREATE POLICY "presupuestos_staff_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'presupuestos' AND private.is_staff());
