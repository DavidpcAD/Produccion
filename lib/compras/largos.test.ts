// Un texto que no entra en su columna se dice con nombre y cantidad, no como "No se
// pudo consultar la base de datos".
import { test } from "node:test";
import assert from "node:assert/strict";
import { LARGO_ALCANCE, LARGO_COMENTARIO, exigirLargos } from "./largos.ts";
import { mensajeParaCliente } from "../errores.ts";

const linea = { itemNo: "S24-0088", descripcion: "Revisión general", unidad: "UND", almacen: "PD-AD-LOC", obra: "PD-AD-LOC", taskNo: "MG", taskDescr: "MANTENIMIENTO GENERAL" };
const mensaje = (fn: () => void): string => {
  try { fn(); } catch (e) { return mensajeParaCliente(e); }
  throw new Error("tenía que fallar");
};

test("en el tope exacto pasa; uno más, no", () => {
  exigirLargos({ notas: "x".repeat(LARGO_COMENTARIO), lineas: [{ ...linea, descripcion: "x".repeat(LARGO_ALCANCE) }] });
  assert.throws(() => exigirLargos({ notas: "x".repeat(LARGO_COMENTARIO + 1), lineas: [linea] }));
  assert.throws(() => exigirLargos({ lineas: [{ ...linea, descripcion: "x".repeat(LARGO_ALCANCE + 1) }] }));
});

test("el comentario largo dice cuánto tiene, el tope y cuánto sobra", () => {
  assert.equal(
    mensaje(() => exigirLargos({ notas: "x".repeat(620), lineas: [linea] })),
    "El comentario tiene 620 caracteres y el máximo es 500: sobran 120. Acortalo y guardá de nuevo.",
  );
  assert.match(mensaje(() => exigirLargos({ notas: "x".repeat(501) })), /sobra 1\./);
});

test("el alcance largo dice en qué línea", () => {
  const m = mensaje(() => exigirLargos({ notas: "ok", lineas: [linea, { ...linea, itemNo: "S24-0111", descripcion: "x".repeat(300) }] }));
  assert.match(m, /línea S24-0111 tiene 300 caracteres y el máximo es 250: sobran 50/);
});

test("un código de BC que no entra manda a soporte con el campo", () => {
  assert.match(mensaje(() => exigirLargos({ lineas: [{ ...linea, taskNo: "x".repeat(21) }] })), /actividad de la línea S24-0088.*Avisá a soporte/);
});

test("un código de actividad de 20 letras, el máximo de BC, entra", () => {
  // PD-AD-LOC, 15 dic 2026: con el tope en 15 este subcontrato no se guardaba nunca.
  exigirLargos({ notas: "ok", lineas: [{ ...linea, taskNo: "MANTENIMIENTO GENERA" }] });
});

test("campos vacíos, nulos o sin líneas no fallan", () => {
  exigirLargos({});
  exigirLargos({ notas: null, obra: undefined, lineas: [{ descripcion: null, variantCode: undefined }] });
});
