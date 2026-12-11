import 'server-only';
import { bcConsumosProyecto } from '@/lib/bc-construction';
import { leerLineasObra } from '@/lib/bc/production-lines';
import { presupuestoPorPartida, type PresupuestoPorPartida } from './presupuesto-partidas';
import { calcularValorGanado, type ResultadoValorGanado } from './valor-ganado';

export interface ValorGanadoObra extends ResultadoValorGanado {
  presupuesto: Pick<PresupuestoPorPartida, 'cargado' | 'fuente' | 'compania' | 'fecha' | 'version'>;
  /** La obra no tiene ninguna línea de producción en BC: todo el avance cuenta 0. */
  sinProduccion: boolean;
  corte: string;
}

/**
 * Presupuesto vs real de una obra, todo de Business Central:
 *   · presupuesto (BAC) → presupuestoPorPartida (el mismo del modal de la obra), con
 *                         su costo indirecto (CI.SC, CI.PV) aparte
 *   · costo real (AC)   → movimientos de proyecto de consumo (jobLedgerEntries)
 *   · avance físico     → Cantidad de las líneas de producción (Obra_Production_Lines),
 *                         lo que reporta el ingeniero
 * El corte es hoy: las líneas de producción no guardan historia, así que no se puede
 * pedir el avance a una fecha pasada.
 */
export async function valorGanadoObra(worksNo: string): Promise<ValorGanadoObra> {
  const [presup, consumos, lineas] = await Promise.all([
    presupuestoPorPartida(worksNo),
    bcConsumosProyecto(worksNo),
    leerLineasObra(worksNo),
  ]);
  const posting = lineas.filter((l) => l.Task_Type !== 'Total');
  const r = calcularValorGanado(
    presup.partidas.map((p) => ({ codigo: p.codigo, nombre: p.nombre, grupo: p.grupo, bac: p.monto })),
    consumos,
    posting.map((l) => ({ tarea: String(l.Task_No), fraccion: Number(l.Quantity) || 0 })),
    presup.indirectos.map((p) => ({ codigo: p.codigo, nombre: p.nombre, grupo: p.grupo, bac: p.monto })),
  );
  return {
    ...r,
    presupuesto: {
      cargado: presup.cargado, fuente: presup.fuente, compania: presup.compania ?? null,
      fecha: presup.fecha ?? null, version: presup.version,
    },
    sinProduccion: posting.length === 0,
    corte: new Date().toISOString(),
  };
}
