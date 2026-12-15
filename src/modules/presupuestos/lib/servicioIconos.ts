// servicioIconos · ícono lucide por servicio del catálogo (DGG-282 · item 7).
// Resolución en el front (presentación, no dato de negocio): por `codigo` exacto
// de los servicios vigentes, con fallback por modalidad y un default elegante.
// Aditivo y sin schema: cubre los servicios actuales y cualquier alta futura vía
// fallback. Si más adelante se quiere un ícono editable por servicio, se migra a
// una columna `servicios.icono` + editor en el form de servicios.

import {
  UserPlus,
  RotateCw,
  Award,
  ClipboardList,
  MonitorPlay,
  GraduationCap,
  BookOpenCheck,
  Building2,
  Scale,
  Users,
  FileText,
  type LucideIcon,
} from 'lucide-react';

// Mapa por código de servicio (los 10 vigentes del catálogo · mig 0785).
const POR_CODIGO: Record<string, LucideIcon> = {
  rpac_inscripcion: UserPlus,
  rpac_inscripcion_juridica: UserPlus,
  rpac_renovacion: RotateCw,
  rpac_certificado: Award,
  rpac_ddjj: ClipboardList,
  rpa_actualizacion: MonitorPlay,
  curso_formacion_rpac: GraduationCap,
  curso_actualizacion_rpac: BookOpenCheck,
  administracion_global: Building2,
  juridico_consulta: Scale,
  capacitacion_gratuita: Users,
};

// Fallback por modalidad de precio, para servicios nuevos sin mapeo explícito.
function porModo(modo: string | null | undefined): LucideIcon | null {
  switch (modo) {
    case 'por_unidad_funcional':
      return Building2;
    case 'por_tramite':
      return Scale;
    case 'por_consorcio':
      return ClipboardList;
    default:
      return null;
  }
}

/** Devuelve el ícono lucide del servicio (nunca null). */
export function iconForServicio(s: {
  codigo?: string | null;
  precio_modo?: string | null;
}): LucideIcon {
  if (s.codigo && POR_CODIGO[s.codigo]) return POR_CODIGO[s.codigo]!;
  return porModo(s.precio_modo) ?? FileText;
}
