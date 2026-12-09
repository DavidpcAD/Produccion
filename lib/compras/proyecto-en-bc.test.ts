// El artículo de inventario de una obra NO lleva Proyecto/Tarea en BC: va al almacén
// de la obra y se liquida con boleta. Solo el servicio los lleva. Ver proyecto-en-bc.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { llevaProyectoEnBc } from "./proyecto-en-bc.ts";

const cd = { jobNo: "VN-L.42", jobTaskNo: "2.7" };

test("el artículo de inventario de una obra no lleva proyecto", () => {
  assert.equal(llevaProyectoEnBc(cd, "inventario"), false);
});

test("sin tipo conocido se trata como inventario: no lleva proyecto", () => {
  assert.equal(llevaProyectoEnBc(cd, undefined), false);
});

test("el servicio y el no inventariable sí llevan proyecto y tarea", () => {
  assert.equal(llevaProyectoEnBc(cd, "servicio"), true);
  assert.equal(llevaProyectoEnBc(cd, "no-inventario"), true);
});

test("sin tarea, o en un activo fijo, nunca lleva proyecto", () => {
  assert.equal(llevaProyectoEnBc({ jobNo: "VN-L.42", jobTaskNo: "" }, "servicio"), false);
  assert.equal(llevaProyectoEnBc({ ...cd, esActivo: true }, "servicio"), false);
});
