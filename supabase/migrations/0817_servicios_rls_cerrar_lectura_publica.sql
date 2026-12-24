-- 0817_servicios_rls_cerrar_lectura_publica.sql
-- Hardening (decisión de Pablo 2026-12-24): cerrar la lectura pública/anónima del
-- catálogo `servicios`.
--
-- Problema: la única policy de SELECT era `servicios_select_public USING (activo)`
-- para los roles {authenticated, anon}. Con la anon key (visible en el bundle del
-- front, por diseño) cualquiera SIN cuenta podía bajar por PostgREST el catálogo
-- activo entero, incluido `precio_cliente`. Ninguna superficie pública/cliente lo
-- necesita:
--   - landing = const estática (no lee la tabla);
--   - catálogo público "Solicitar servicio" = tabla `formularios` (RPC propia);
--   - portal/cliente = RPCs SECURITY DEFINER que bypassean RLS;
--   - no hay vistas sobre `servicios`, y la única función INVOKER que menciona la
--     palabra ("prospecto_nombre_pila") NO lee la tabla.
-- Las únicas lecturas directas del front son de GERENCIA (api/servicios.ts,
-- api/reportes.ts).
--
-- Efecto colateral BUENO (GAP latente que este chunk toca de cerca): con
-- USING(activo), ni gerencia veía los servicios INACTIVOS por RLS, así que el
-- toggle "Sólo activos" de la grilla quedaba a medias (destildarlo no mostraba
-- nada nuevo). Al pasar la lectura a `private.is_staff()`, el staff (gerente/
-- operador) ve TODOS los servicios (activos e inactivos) y el toggle funciona.
--
-- Aditiva/segura: no toca columnas ni datos. Las RPCs SECURITY DEFINER no se ven
-- afectadas (bypassean RLS). Las policies de escritura (is_gerente) quedan igual.

DROP POLICY IF EXISTS servicios_select_public ON public.servicios;

-- Sólo staff (gerente/operador) lee la tabla directo; ve activos E inactivos.
CREATE POLICY servicios_select_staff ON public.servicios
  FOR SELECT TO authenticated
  USING (private.is_staff());

-- Defensa en profundidad: anon ya no necesita el GRANT (no hay policy que lo deje
-- leer, pero quitamos también el privilegio de tabla).
REVOKE SELECT ON public.servicios FROM anon;
