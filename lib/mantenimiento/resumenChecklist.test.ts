// Resumen del checklist diario de un equipo (popup "Checklist del día").
//   node --experimental-strip-types --test lib/mantenimiento/resumenChecklist.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { haceCuanto, resumirChecklist } from "./resumenChecklist.ts";
import type { InspeccionDiaria } from "./types.ts";

// Viernes 4 de diciembre de 2026, 15:00 local.
const AHORA = new Date(2026, 11, 4, 15, 0);

let n = 0;
function insp(dia: number, hora: number, fallas: string[] = [], horometro: number | null = null, obs?: string): InspeccionDiaria {
  return {
    id: `i${++n}`,
    equipoId: "E1",
    usuarioId: "U1",
    usuarioNombre: "Operario",
    horometro,
    fotos: [],
    fecha: new Date(2026, 11, dia, hora).toISOString(),
    checklist: [
      { itemId: "a", titulo: "Aceite", hecho: !fallas.includes("Aceite"), observacion: fallas.includes("Aceite") ? obs : undefined },
      { itemId: "b", titulo: "Llantas", hecho: !fallas.includes("Llantas") },
    ],
  };
}

test("7 días: estado por día, la última del día manda y hoy es el último", () => {
  const r = resumirChecklist([insp(4, 7, ["Aceite"]), insp(4, 12), insp(3, 7), insp(1, 7, ["Llantas"])], 7, AHORA);
  assert.equal(r.dias.length, 7);
  assert.equal(r.hoy.hoy, true);
  assert.equal(r.hoy.estado, "completo"); // la de las 12:00 le gana a la de las 7:00
  assert.deepEqual(
    r.dias.map((d) => d.estado),
    ["sin", "sin", "sin", "falla", "sin", "completo", "completo"], // 28 nov … 4 dic
  );
});

test("cumplimiento: solo días hábiles; hoy sin checklist no cuenta", () => {
  // 30 nov (lun) – 4 dic (vie): checklist lun, mié y jue; hoy (vie) todavía no.
  const lunes = { ...insp(1, 7), fecha: new Date(2026, 10, 30, 7).toISOString() };
  const r = resumirChecklist([insp(3, 7), insp(2, 7), lunes], 7, AHORA);
  assert.equal(r.habilesContados, 4); // lun–jue (sáb/dom fuera, viernes sin checklist fuera)
  assert.equal(r.habilesConChecklist, 3);
  assert.equal(r.cumplimiento, 75);
});

test("racha sin falla cuenta desde el último checklist hacia atrás", () => {
  const r = resumirChecklist([insp(4, 7), insp(3, 7), insp(2, 7, ["Aceite"]), insp(1, 7)], 7, AHORA);
  assert.equal(r.rachaSinFalla, 2);
  assert.equal(r.diasConFalla, 1);
});

test("actividades que más fallan, con la última observación", () => {
  const r = resumirChecklist(
    [insp(4, 7, ["Aceite"], null, "Gotea"), insp(3, 7, ["Aceite", "Llantas"], null, "Bajo"), insp(2, 7, ["Aceite"])],
    7,
    AHORA,
  );
  assert.deepEqual(
    r.fallasFrecuentes.map((f) => [f.titulo, f.veces, f.ultimaObservacion]),
    [
      ["Aceite", 3, "Gotea"],
      ["Llantas", 1, undefined],
    ],
  );
});

test("horómetro: avisa si retrocede o salta más que las horas del reloj", () => {
  const a = insp(1, 7, [], 1000);
  const b = insp(2, 7, [], 1008); // normal
  const c = insp(3, 7, [], 990); // retrocede
  const d = insp(4, 7, [], 1200); // +210 h en 24 h
  const r = resumirChecklist([d, c, b, a], 7, AHORA);
  assert.equal(r.avisos.get(b.id), undefined);
  assert.equal(r.avisos.get(c.id)?.tipo, "retrocede");
  assert.equal(r.avisos.get(d.id)?.tipo, "salto");
  assert.equal(r.avisos.get(d.id)?.anterior, 1008); // contra la última válida, no contra la que bajó
});

test("horómetro: después de una lectura que bajó, la siguiente normal no es salto", () => {
  const a = insp(1, 7, [], 1000);
  const b = insp(2, 7, [], 900); // error de digitación
  const c = insp(3, 7, [], 1016); // normal respecto de a
  const r = resumirChecklist([c, b, a], 7, AHORA);
  assert.equal(r.avisos.get(b.id)?.tipo, "retrocede");
  assert.equal(r.avisos.get(c.id), undefined);
});

test("fuera del período no entra", () => {
  const vieja = { ...insp(1, 7), fecha: new Date(2026, 10, 1, 7).toISOString() };
  const r = resumirChecklist([vieja], 7, AHORA);
  assert.equal(r.historial.length, 0);
  assert.equal(r.ultima, undefined);
});

test("haceCuanto", () => {
  assert.equal(haceCuanto(new Date(2026, 11, 4, 13, 30).toISOString(), AHORA), "hace 1 hora");
  assert.equal(haceCuanto(new Date(2026, 11, 3, 9).toISOString(), AHORA), "ayer");
  assert.equal(haceCuanto(new Date(2026, 11, 1, 9).toISOString(), AHORA), "hace 3 días");
});
