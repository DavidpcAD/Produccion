// Pruebas de la clasificación de costos de BC (sin base ni BC).
//
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { clasificarMovimientos, costoPorMes, esClaseAsignable, totalesPorClase, type ReglaClase } from "./clases-costo.ts";
import type { BcMovimientoMaquina } from "../compras/bc.ts";

const mov = (p: Partial<BcMovimientoMaquina>): BcMovimientoMaquina => ({
  entryNo: 1, fecha: "2026-11-03", documento: "GI-1", tipo: "Item", codigo: "FIL-01", variante: "",
  descripcion: "Filtro", cantidad: 1, unidad: "UND", costoUnitario: 100, costoTotal: 100,
  proyecto: "", tarea: "", almacen: "MAQ", proveedor: "", ...p,
});
const una = (m: Partial<BcMovimientoMaquina>, reglas: ReglaClase[] = [], cats: [string, string][] = []) => {
  const [r] = clasificarMovimientos([mov(m)], reglas, new Map(cats));
  return [r.clase, r.origen];
};

test("sin reglas guardadas: depreciación, recurso y lo que nadie conoce", () => {
  assert.deepEqual(una({ tipo: "G/L Account", codigo: "70-10-000-000-004" }), ["posesion", "base"]);
  assert.deepEqual(una({ tipo: "Resource", codigo: "OPER-1" }), ["operador", "base"]);
  assert.deepEqual(una({}), ["sin_clasificar", "base"]);
  assert.deepEqual(una({ tipo: "G/L Account", codigo: "60-10-010-000-000" }), ["sin_clasificar", "base"]);
});

test("artículos sin reglas guardadas: por la categoría de BC, y los de código fijo aunque no haya categoría", () => {
  assert.deepEqual(una({ codigo: "M20-0999" }, [], [["M20-0999", "COMBUSTIBLE"]]), ["combustible", "base"]);
  assert.deepEqual(una({ codigo: "M20-0398" }, [], [["M20-0398", "REPUESTOS"]]), ["mantenimiento", "base"]);
  assert.deepEqual(una({ codigo: "M20-0016" }), ["combustible", "base"]);
  assert.deepEqual(una({ codigo: "M20-0024" }, [], [["M20-0024", "EQUIPO_MENOR"]]), ["mantenimiento", "base"]);
  assert.deepEqual(una({ codigo: "M20-0500" }, [], [["M20-0500", "EQUIPO_MENOR"]]), ["sin_clasificar", "base"]);
});

test("gana el movimiento, después el código, después la categoría, después la base", () => {
  const categoria: ReglaClase = { alcance: "categoria", tipo: "", clave: "comb", clase: "combustible" };
  const codigo: ReglaClase = { alcance: "codigo", tipo: "Item", clave: "FIL-01", clase: "posesion" };
  const movimiento: ReglaClase = { alcance: "movimiento", tipo: "", clave: "1", clase: "mejora" };
  const cats: [string, string][] = [["FIL-01", "COMB"]];
  assert.deepEqual(una({}, [categoria], cats), ["combustible", "categoria"]);
  assert.deepEqual(una({}, [categoria, codigo], cats), ["posesion", "codigo"]);
  assert.deepEqual(una({}, [categoria, codigo, movimiento], cats), ["mejora", "movimiento"]);
  // una regla guardada le gana a la de fábrica
  assert.deepEqual(
    una({ tipo: "G/L Account", codigo: "70-10-000-000-004" }, [{ alcance: "codigo", tipo: "G/L Account", clave: "70-10-000-000-004", clase: "mejora" }]),
    ["mejora", "codigo"],
  );
});

test("la regla de código es por tipo: un artículo no toma la de una cuenta con el mismo código", () => {
  assert.deepEqual(una({ codigo: "X1" }, [{ alcance: "codigo", tipo: "G/L Account", clave: "X1", clase: "posesion" }]), ["sin_clasificar", "base"]);
});

test("los totales traen siempre las seis clases y cuadran con el total, también con reversiones", () => {
  const ms = clasificarMovimientos(
    [mov({}), mov({ entryNo: 2, costoTotal: -40 }), mov({ entryNo: 3, tipo: "Resource", costoTotal: 500 }), mov({ entryNo: 4, tipo: "G/L Account", codigo: "Z", costoTotal: 7 })],
    [], new Map([["FIL-01", "REPUESTOS"]]),
  );
  const t = totalesPorClase(ms);
  assert.equal(t.length, 6);
  assert.equal(t.reduce((s, x) => s + x.costo, 0), 567);
  assert.deepEqual(t.find((x) => x.clase === "mantenimiento"), { clase: "mantenimiento", movimientos: 2, costo: 60 });
});

test("costo por mes rellena los meses sin costos, cruza el año y corta en el máximo", () => {
  const ms = clasificarMovimientos([mov({ fecha: "2025-11-30" }), mov({ entryNo: 2, fecha: "2026-02-01" }), mov({ entryNo: 3, fecha: null })], [], new Map());
  assert.deepEqual(costoPorMes(ms), [
    { mes: "2025-11", costo: 100 }, { mes: "2025-12", costo: 0 }, { mes: "2026-01", costo: 0 }, { mes: "2026-02", costo: 100 },
  ]);
  assert.deepEqual(costoPorMes(ms, 2).map((x) => x.mes), ["2026-01", "2026-02"]);
  assert.deepEqual(costoPorMes([]), []);
});

test("solo se asignan clases que existen, y 'sin clasificar' no es una de ellas", () => {
  assert.equal(esClaseAsignable("mejora"), true);
  assert.equal(esClaseAsignable("sin_clasificar"), false);
  assert.equal(esClaseAsignable("otra"), false);
});
