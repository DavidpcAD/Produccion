// El N.º del artículo, nunca su GUID de BC. Caso real: PED-001490 guardó el systemId
// de un artículo recién creado y BC rechazó el pedido ("You must select an existing item").
import { test } from "node:test";
import assert from "node:assert/strict";
import { corregirGuidsDeArticulo, esGuid } from "./articulo-guid.ts";

const GUID = "1af5e479-e3f7-f111-b00f-e4fade4df0d3";

test("reconoce un GUID y no confunde un N.º de BC", () => {
  assert.equal(esGuid(GUID), true);
  assert.equal(esGuid(GUID.toUpperCase()), true);
  assert.equal(esGuid(`{${GUID}}`), true);
  assert.equal(esGuid("M20-1207"), false);
  assert.equal(esGuid("AF-0001"), false);
  assert.equal(esGuid(""), false);
  assert.equal(esGuid(undefined), false);
});

test("sin GUIDs no consulta BC y devuelve las mismas líneas", async () => {
  let consultas = 0;
  const lineas = [{ itemNo: "M20-1207", descripcion: "ARRANCADOR" }];
  const out = await corregirGuidsDeArticulo(lineas, async () => { consultas++; return "X"; });
  assert.equal(out, lineas);
  assert.equal(consultas, 0);
});

test("cambia el GUID por el N.º y deja lo demás igual", async () => {
  const out = await corregirGuidsDeArticulo(
    [
      { itemNo: GUID, descripcion: "ARRANCADOR DE BOMBA 3HP 240V", cantidad: 1 },
      { itemNo: "M06-0805", descripcion: "TORNILLO", cantidad: 5 },
    ],
    async (id) => (id === GUID ? "M20-1207" : null),
  );
  assert.deepEqual(out, [
    { itemNo: "M20-1207", descripcion: "ARRANCADOR DE BOMBA 3HP 240V", cantidad: 1 },
    { itemNo: "M06-0805", descripcion: "TORNILLO", cantidad: 5 },
  ]);
});

test("el mismo GUID en dos líneas se consulta una sola vez", async () => {
  let consultas = 0;
  const out = await corregirGuidsDeArticulo(
    [{ itemNo: GUID }, { itemNo: GUID.toUpperCase() }],
    async () => { consultas++; return "M20-1207"; },
  );
  assert.equal(consultas, 1);
  assert.deepEqual(out.map((l) => l.itemNo), ["M20-1207", "M20-1207"]);
});

test("si BC no lo encuentra, no guarda y dice qué línea y qué hacer", async () => {
  await assert.rejects(
    corregirGuidsDeArticulo([{ itemNo: GUID, descripcion: "ARRANCADOR DE BOMBA 3HP 240V" }], async () => null),
    (e: Error) => /«ARRANCADOR DE BOMBA 3HP 240V»/.test(e.message) && /volvé a elegir el artículo/.test(e.message),
  );
});

test("un body sin líneas pasa tal cual (lo valida el repo)", async () => {
  assert.equal(await corregirGuidsDeArticulo(undefined as never, async () => null), undefined);
});
