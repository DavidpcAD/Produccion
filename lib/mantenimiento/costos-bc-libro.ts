// Arma el libro de Excel de costos de BC por equipo a partir de lo ya consultado.
// Aparte de costos-bc-excel.ts (que va a la base y a BC) para poder probarlo solo.
import * as XLSX from 'xlsx';
import type { BcMovimientoMaquina } from '../compras/bc.ts';

const TIPO_BC: Record<string, string> = { Item: 'Repuesto', Resource: 'Recurso', 'G/L Account': 'Cuenta' };
const ENCABEZADO = [
  'Fecha', 'Tipo', 'Código', 'Variante', 'Descripción', 'Cantidad', 'Unidad', 'Costo unitario', 'Costo total',
  'Documento', 'Proyecto', 'Tarea', 'Almacén', 'Proveedor', 'Mov. BC',
];
const ANCHOS = [12, 10, 14, 10, 44, 10, 8, 14, 14, 16, 14, 12, 10, 30, 10];

export interface ResultadoEquipoBc {
  codigo: string;
  nombre: string;
  maquinaBcNo: string;
  movimientos: BcMovimientoMaquina[];
  /** != null: BC no contestó para esa máquina (movimientos queda vacío). */
  error: string | null;
}
type Resultado = ResultadoEquipoBc;

/** Nombre de hoja válido para Excel (máx. 31, sin []:*?/\) y sin repetir. */
function nombreHoja(base: string, usados: Set<string>): string {
  const limpio = (base.replace(/[[\]:*?/\\]/g, '-').trim() || 'Equipo').slice(0, 31);
  let nombre = limpio;
  for (let n = 2; usados.has(nombre.toLowerCase()); n++) nombre = `${limpio.slice(0, 31 - String(n).length - 1)}-${n}`;
  usados.add(nombre.toLowerCase());
  return nombre;
}

const fecha = (iso: string | null) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`) : null);

function hojaEquipo(r: Resultado): XLSX.WorkSheet {
  const cabecera: (string | null)[][] = [[`${r.codigo} · ${r.nombre}`], [`Máquina en BC: ${r.maquinaBcNo}`], []];
  if (r.error != null) {
    const hoja = XLSX.utils.aoa_to_sheet([...cabecera, [`No se pudo leer de Business Central: ${r.error}`]]);
    hoja['!cols'] = [{ wch: 90 }];
    return hoja;
  }
  const filas = [...r.movimientos].sort((a, b) => (a.fecha ?? '').localeCompare(b.fecha ?? '') || a.entryNo - b.entryNo);
  const total = filas.reduce((t, m) => t + m.costoTotal, 0);
  const datos: (string | number | Date | null)[][] = [
    ...cabecera,
    ENCABEZADO,
    ...filas.map((m) => [
      fecha(m.fecha), TIPO_BC[m.tipo] ?? m.tipo, m.codigo, m.variante, m.descripcion, m.cantidad, m.unidad,
      m.costoUnitario, m.costoTotal, m.documento, m.proyecto, m.tarea, m.almacen, m.proveedor, m.entryNo,
    ]),
    filas.length ? [null, 'Total', null, null, null, null, null, null, total] : ['BC no tiene costos cargados a esta máquina.'],
  ];
  const hoja = XLSX.utils.aoa_to_sheet(datos, { cellDates: true, dateNF: 'dd/mm/yyyy' });
  hoja['!cols'] = ANCHOS.map((wch) => ({ wch }));
  if (filas.length) {
    hoja['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: cabecera.length, c: 0 }, e: { r: cabecera.length + filas.length, c: ENCABEZADO.length - 1 } }) };
  }
  return hoja;
}

export function armarLibroCostosBc(resultados: Resultado[], consultado: Date = new Date()): XLSX.WorkBook {
  const usados = new Set<string>(['resumen']);
  const nombres = resultados.map((r) => nombreHoja(r.codigo || r.maquinaBcNo, usados));

  const resumen: (string | number | Date | null)[][] = [
    [`Costos en Business Central por equipo · consultado ${consultado.toLocaleString('es-CR', { timeZone: 'America/Costa_Rica' })}`],
    [],
    ['Código', 'Equipo', 'Máquina BC', 'Hoja', 'Movimientos', 'Repuestos', 'Costo repuestos', 'Costo total', 'Último movimiento', 'Nota'],
  ];
  let granTotal = 0;
  let granRepuestos = 0;
  resultados.forEach((r, i) => {
    if (r.error != null) {
      resumen.push([r.codigo, r.nombre, r.maquinaBcNo, nombres[i], null, null, null, null, null, `Error: ${r.error}`]);
      return;
    }
    const items = r.movimientos.filter((m) => m.tipo === 'Item');
    const costoRep = items.reduce((t, m) => t + m.costoTotal, 0);
    const costo = r.movimientos.reduce((t, m) => t + m.costoTotal, 0);
    const ultimo = r.movimientos.reduce<string | null>((u, m) => (m.fecha && (!u || m.fecha > u) ? m.fecha : u), null);
    granTotal += costo;
    granRepuestos += costoRep;
    resumen.push([r.codigo, r.nombre, r.maquinaBcNo, nombres[i], r.movimientos.length, items.length, costoRep, costo, fecha(ultimo), null]);
  });
  resumen.push([null, 'Total', null, null, null, null, granRepuestos, granTotal]);

  const wb = XLSX.utils.book_new();
  const hojaResumen = XLSX.utils.aoa_to_sheet(resumen, { cellDates: true, dateNF: 'dd/mm/yyyy' });
  hojaResumen['!cols'] = [10, 44, 12, 12, 12, 10, 16, 16, 16, 50].map((wch) => ({ wch }));
  if (resultados.length) {
    hojaResumen['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 2, c: 0 }, e: { r: 2 + resultados.length, c: 9 } }) };
  }
  XLSX.utils.book_append_sheet(wb, hojaResumen, 'Resumen');
  resultados.forEach((r, i) => XLSX.utils.book_append_sheet(wb, hojaEquipo(r), nombres[i]));

  return wb;
}
