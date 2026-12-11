// Valor ganado de una obra (presupuesto vs real).
//   node --experimental-strip-types --test lib/obras/valor-ganado.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { calcularValorGanado, metricas, partidaDeTarea } from "./valor-ganado.ts";

const cerca = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-6, `${a} ≠ ${b}`);

test("metricas: las nueve fórmulas con un caso a mano", () => {
  // BAC 1000, 40 % construido, gastado 500 → EV 400, CPI 0,8.
  const m = metricas(1000, 500, 400);
  assert.equal(m.avancePct, 40);
  assert.equal(m.cv, -100);
  cerca(m.cpi, 0.8);
  cerca(m.etc, 750);   // (1000 − 400) ÷ 0,8
  cerca(m.eac, 1250);  // 500 + 750
  cerca(m.vac, -250);  // 1000 − 1250
});

test("metricas: sin gasto todavía no hay rendimiento y lo que falta cuesta lo presupuestado", () => {
  const m = metricas(1000, 0, 300);
  assert.equal(m.cpi, null);
  assert.equal(m.etc, 700);
  assert.equal(m.eac, 700);
  assert.equal(m.vac, 300);
});

test("metricas: gasto con cero avance no se proyecta", () => {
  const m = metricas(1000, 200, 0);
  assert.equal(m.cpi, 0);
  assert.equal(m.etc, null);
  assert.equal(m.eac, null);
  assert.equal(m.vac, null);
});

test("metricas: pasado de 100 % no queda nada por gastar", () => {
  const m = metricas(1000, 900, 1100);
  assert.equal(m.etc, 0);
  assert.equal(m.eac, 900);
});

test("metricas: gasto en una partida sin presupuesto es todo sobrecosto", () => {
  const m = metricas(0, 150, 0);
  assert.equal(m.etc, 0);
  assert.equal(m.vac, -150);
});

test("partidaDeTarea: igual, subtarea (la más larga) o fuera", () => {
  const cods = ["1.1", "1.10", "2.1"];
  assert.equal(partidaDeTarea("1.1", cods), "1.1");
  assert.equal(partidaDeTarea("1.10.02", cods), "1.10");
  assert.equal(partidaDeTarea("1.1.03", cods), "1.1");
  assert.equal(partidaDeTarea("1.11", cods), null);
  assert.equal(partidaDeTarea("CMAQ", cods), null);
});

test("calcularValorGanado: grupos y total se agregan por BAC/AC/EV, no sumando CPI", () => {
  const r = calcularValorGanado(
    [
      { codigo: "1.1", nombre: "Fundaciones", grupo: "Obra Gris", bac: 1000 },
      { codigo: "1.2", nombre: "Muros", grupo: "Obra Gris", bac: 3000 },
      { codigo: "2.1", nombre: "Repellos", grupo: "Acabados", bac: 1000 },
    ],
    [
      { tarea: "1.1", tipo: "Item", costo: 600, fecha: "2026-11-02" },
      { tarea: "1.1", tipo: "Resource", costo: 400, fecha: "2026-12-01" },
      { tarea: "1.2.01", tipo: "G/L Account", costo: 1000, fecha: "2026-10-15" },
      { tarea: "CMAQ", tipo: "Item", costo: 50, fecha: "2026-09-01" },
    ],
    [
      { tarea: "1.1", fraccion: 1 },
      { tarea: "1.2", fraccion: 0.5 },
    ],
  );
  const [gris, acabados] = r.grupos;
  assert.equal(gris.nombre, "Obra Gris");
  assert.equal(gris.bac, 4000);
  assert.equal(gris.ac, 2000);
  assert.equal(gris.ev, 2500);
  cerca(gris.cpi, 1.25);
  assert.equal(acabados.partidas[0].sinLineaAvance, true);
  assert.equal(acabados.ev, 0);
  assert.equal(r.total.ac, 2000);           // CMAQ queda fuera
  assert.deepEqual(r.fuera, [{ tarea: "CMAQ", costo: 50 }]);
  assert.equal(r.fueraTotal, 50);
  assert.equal(r.partidasSinLineaAvance, 1);
  assert.equal(r.ultimoMovimiento, "2026-12-01");
  assert.deepEqual(r.porTipo.map((t) => t.tipo), ["G/L Account", "Item", "Resource"]);
  cerca(r.total.avancePct, 50);              // 2500 ÷ 5000
});

test("calcularValorGanado: el indirecto toma el avance del directo y suma al general", () => {
  const r = calcularValorGanado(
    [
      { codigo: "1.1", nombre: "Fundaciones", grupo: "Obra Gris", bac: 1000 },
      { codigo: "1.2", nombre: "Muros", grupo: "Obra Gris", bac: 3000 },
    ],
    [
      { tarea: "1.1", tipo: "Item", costo: 800 },
      { tarea: "CI.SC", tipo: "G/L Account", costo: 300 },
      { tarea: "CI.PV", tipo: "G/L Account", costo: 20 },
      { tarea: "ZZ.9", tipo: "Item", costo: 5 },
    ],
    [{ tarea: "1.1", fraccion: 1 }, { tarea: "1.2", fraccion: 0 }],
    [
      { codigo: "CI.PV", nombre: "Postventa", grupo: "Costo indirecto", bac: 100 },
      { codigo: "CI.SC", nombre: "Costos Servicios Centrales", grupo: "Costo indirecto", bac: 1000 },
    ],
  );
  // Directo: EV 1000 de BAC 4000 → 25 %.
  assert.equal(r.total.avancePct, 25);
  assert.equal(r.total.ac, 800);
  const ind = r.indirecto!;
  assert.equal(ind.nombre, "Costo indirecto");
  assert.equal(ind.bac, 1100);
  assert.equal(ind.ac, 320);
  assert.equal(ind.ev, 275);                       // 1100 × 25 %
  assert.equal(ind.partidas.every((p) => p.avanceProrrateado), true);
  assert.equal(ind.partidas.find((p) => p.codigo === "CI.SC")!.ev, 250);
  // General = directo + indirecto.
  assert.equal(r.general.bac, 5100);
  assert.equal(r.general.ac, 1120);
  assert.equal(r.general.ev, 1275);
  // Solo lo que no está en ningún presupuesto queda fuera.
  assert.deepEqual(r.fuera, [{ tarea: "ZZ.9", costo: 5 }]);
  assert.equal(r.porTipo.find((t) => t.tipo === "G/L Account")!.costo, 320);
});

test("calcularValorGanado: un indirecto con línea de producción propia usa la suya", () => {
  const r = calcularValorGanado(
    [{ codigo: "1.1", nombre: "Fundaciones", grupo: "Obra Gris", bac: 1000 }],
    [],
    [{ tarea: "1.1", fraccion: 0.5 }, { tarea: "CI.SC", fraccion: 0.9 }],
    [{ codigo: "CI.SC", nombre: "Servicios centrales", grupo: "Costo indirecto", bac: 100 }],
  );
  const sc = r.indirecto!.partidas[0];
  assert.equal(sc.avanceProrrateado, false);
  assert.equal(sc.ev, 90);
});

test("calcularValorGanado: sin líneas indirectas no hay bloque y el general es el directo", () => {
  const r = calcularValorGanado(
    [{ codigo: "1.1", nombre: "Fundaciones", grupo: "Obra Gris", bac: 1000 }],
    [{ tarea: "CI.SC", tipo: "G/L Account", costo: 40 }],
    [{ tarea: "1.1", fraccion: 0.5 }],
  );
  assert.equal(r.indirecto, null);
  assert.deepEqual(r.general, r.total);
  assert.deepEqual(r.fuera, [{ tarea: "CI.SC", costo: 40 }]);
});
