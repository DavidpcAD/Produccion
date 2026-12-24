// Pruebas del Excel general de costos de BC por equipo (sin base ni BC).
//
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { armarLibroCostosBc, type ResultadoEquipoBc } from "./costos-bc-libro.ts";
import type { MovimientoClasificado } from "./clases-costo.ts";

const mov = (p: Partial<MovimientoClasificado>): MovimientoClasificado => ({
  entryNo: 1, fecha: "2026-11-03", documento: "CONS-1", tipo: "Item", codigo: "FIL-01", variante: "",
  descripcion: "Filtro de aceite", cantidad: 2, unidad: "UND", costoUnitario: 5000, costoTotal: 10000,
  proyecto: "P-1", tarea: "T-1", almacen: "MAQ", proveedor: "",
  categoria: null, clase: "mantenimiento", origen: "base", ...p,
});

function releer(resultados: ResultadoEquipoBc[]) {
  const buf = XLSX.write(armarLibroCostosBc(resultados, new Date("2026-12-18T15:00:00Z")), { type: "buffer", bookType: "xlsx" });
  return XLSX.read(buf, { cellDates: true });
}

test("una hoja por equipo más el resumen, con totales y fechas como fecha", () => {
  const wb = releer([
    {
      codigo: "CAM-06", nombre: "Camión VW", maquinaBcNo: "MAQ00023", error: null,
      movimientos: [
        mov({ entryNo: 2, fecha: "2026-12-01", tipo: "Resource", clase: "operador", descripcion: "Operario", costoTotal: 3000 }),
        mov({ entryNo: 1 }),
      ],
    },
    { codigo: "GRUA-01", nombre: "Grúa HB240", maquinaBcNo: "MAQ00056", error: null, movimientos: [] },
  ]);
  assert.deepEqual(wb.SheetNames, ["Resumen", "CAM-06", "GRUA-01"]);

  const cam = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets["CAM-06"], { header: 1, raw: true });
  assert.equal(cam[3][0], "Fecha");
  // ordenado por fecha: el del 3/11 va primero aunque venga segundo
  assert.ok(cam[4][0] instanceof Date);
  assert.equal(cam[4][5], "Filtro de aceite");
  assert.deepEqual([cam[5][1], cam[5][2]], ["Operador", "Recurso"]);
  assert.deepEqual([cam[6][1], cam[6][9]], ["Total", 13000]);

  const res = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Resumen, { header: 1, raw: true });
  assert.deepEqual(res[2].slice(5, 12), ["Posesión", "Operador", "Combustible", "Mantenimiento", "Mejoras", "Sin clasificar", "Costo total"]);
  assert.deepEqual(res[3].slice(0, 12), ["CAM-06", "Camión VW", "MAQ00023", "CAM-06", 2, 0, 3000, 0, 10000, 0, 0, 13000]);
  assert.equal(res[4][4], 0);
  assert.deepEqual([res[5][1], res[5][8], res[5][11]], ["Total", 10000, 13000]);

  const grua = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets["GRUA-01"], { header: 1, raw: true });
  assert.match(String(grua.at(-1)?.[0]), /no tiene costos/);
});

test("si BC falla en una máquina, el resto sale y el error queda en su hoja y en el resumen", () => {
  const wb = releer([
    { codigo: "CAM-01", nombre: "Hyundai", maquinaBcNo: "MAQ00018", error: "timeout", movimientos: [] },
    { codigo: "CAM-03", nombre: "JAC", maquinaBcNo: "MAQ00020", error: null, movimientos: [mov({})] },
  ]);
  const res = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Resumen, { header: 1, raw: true });
  assert.match(String(res[3][13]), /Error: timeout/);
  assert.equal(res[4][11], 10000);
  const cam1 = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets["CAM-01"], { header: 1, raw: true });
  assert.match(String(cam1.at(-1)?.[0]), /timeout/);
});

test("nombres de hoja válidos para Excel y sin repetir", () => {
  const wb = releer([
    { codigo: "A/B:1", nombre: "x", maquinaBcNo: "MAQ1", error: null, movimientos: [] },
    { codigo: "A-B-1", nombre: "y", maquinaBcNo: "MAQ2", error: null, movimientos: [] },
    { codigo: "resumen", nombre: "z", maquinaBcNo: "MAQ3", error: null, movimientos: [] },
    { codigo: "X".repeat(40), nombre: "w", maquinaBcNo: "MAQ4", error: null, movimientos: [] },
  ]);
  assert.deepEqual(wb.SheetNames, ["Resumen", "A-B-1", "A-B-1-2", "resumen-2", "X".repeat(31)]);
});
