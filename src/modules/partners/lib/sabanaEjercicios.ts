// DGG-295 Fase 3 · Agrupación de la sábana por "ejercicio" (período de rendición).
// 100% DERIVADO de datos existentes — no toca la RPC partner_sabana ni el devengado.
// Las líneas vienen ASC por fecha con saldo corrido GLOBAL (saldo_participacion); acá
// sólo se las reparte en buckets delimitados por los períodos de rendición. Lo posterior
// al último período cae en "período en curso". Elegido por Pablo (opción A, aditiva):
// no cambia la vista cronológica actual, se suma como modo opcional. Ver
// [[project_partner_rendicion_reportes]] Fase 3.
import type { SabanaLinea } from '@/services/api/partners';

export interface PeriodoRendicion {
  id: string;
  desde: string; // 'YYYY-MM-DD'
  hasta: string; // 'YYYY-MM-DD'
  estado: string; // borrador|cerrada|pagada_parcial|pagada  (cancelada se excluye aguas arriba)
}

export interface EjercicioBucket {
  key: string; // id de la rendición, o '__curso__'
  esCurso: boolean;
  estado: string | null; // estado de la rendición; null para el período en curso
  desde: string | null;
  hasta: string | null;
  lineas: SabanaLinea[]; // ASC (mismo orden del RPC)
  ingresos: number;
  egresos: number;
  neto: number; // ingresos − egresos (coincide al centavo con saldoFinal − saldoInicial)
  saldoInicial: number; // arrastre que ENTRA al ejercicio
  saldoFinal: number; // saldo corrido al cierre del ejercicio
}

// Normaliza a 'YYYY-MM-DD' (la fecha puede venir como date o como timestamp).
const d10 = (s: string): string => (s.length > 10 ? s.slice(0, 10) : s);

function signed(l: SabanaLinea): number {
  return l.tipo === 'ingreso'
    ? Number(l.participacion_monto)
    : -Number(l.participacion_monto);
}

/**
 * Reparte las líneas de la sábana en ejercicios por período de rendición.
 * - `lineas`: salida de partner_sabana, ASC por fecha, con saldo_participacion corrido.
 * - `periodos`: rendiciones NO anuladas del partner (cualquier estado menos cancelada).
 * Devuelve los buckets ASC (período más viejo primero, "en curso" al final); el componente
 * los invierte para pintar más-nuevo-arriba, como el extracto. Buckets sin movimientos se omiten.
 */
export function buildEjercicios(
  lineas: SabanaLinea[],
  periodos: PeriodoRendicion[],
): EjercicioBucket[] {
  const sorted = [...periodos].sort((a, b) => {
    const ah = d10(a.hasta);
    const bh = d10(b.hasta);
    return ah < bh ? -1 : ah > bh ? 1 : 0;
  });

  const byKey = new Map<string, SabanaLinea[]>();
  for (const p of sorted) byKey.set(p.id, []);
  byKey.set('__curso__', []);

  for (const l of lineas) {
    const f = d10(l.fecha);
    // Asignación por cota SUPERIOR (`hasta`): primer período cuya fecha de cierre no es
    // anterior a la línea; si ninguno, "en curso". Se ignora `desde` A PROPÓSITO — así una
    // línea anterior al 1er período cae en él (apertura) y una en un hueco entre dos períodos
    // cae en el siguiente, sin dejar movimientos huérfanos. La aritmética CIERRA EXACTO en
    // todos estos casos (verificado §6, E-GG-393): el orden global del RPC es ASC por fecha y
    // el índice de bucket es monótono en la fecha → cada bucket es un tramo contiguo del saldo
    // corrido. Lo único laxo es la ETIQUETA del período en esos bordes; para rendiciones
    // consecutivas (el caso real, p.ej. FundPlata desde 2026-07-01) no se dispara.
    const p = sorted.find((pp) => d10(pp.hasta) >= f);
    byKey.get(p ? p.id : '__curso__')!.push(l);
  }

  const out: EjercicioBucket[] = [];
  const pushBucket = (
    key: string,
    esCurso: boolean,
    estado: string | null,
    desde: string | null,
    hasta: string | null,
  ): void => {
    const ls = byKey.get(key) ?? [];
    if (ls.length === 0) return; // no mostramos ejercicios sin movimientos
    let ingresos = 0;
    let egresos = 0;
    for (const l of ls) {
      if (l.tipo === 'ingreso') ingresos += Number(l.participacion_monto);
      else egresos += Number(l.participacion_monto);
    }
    const first = ls[0]!;
    const last = ls[ls.length - 1]!;
    const saldoFinal = Number(last.saldo_participacion);
    const saldoInicial = Number(first.saldo_participacion) - signed(first);
    out.push({
      key,
      esCurso,
      estado,
      desde,
      hasta,
      lineas: ls,
      ingresos,
      egresos,
      neto: ingresos - egresos,
      saldoInicial,
      saldoFinal,
    });
  };

  for (const p of sorted) pushBucket(p.id, false, p.estado, p.desde, p.hasta);
  pushBucket('__curso__', true, null, null, null);
  return out;
}
