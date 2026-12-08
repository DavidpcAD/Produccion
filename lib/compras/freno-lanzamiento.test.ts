// Pruebas del FRENO DE LANZAMIENTO.
//
// Lo que protege: que no se lance en BC un pedido que quedó a nombre de OTRO
// proveedor que el de la orden. Ya pasó tres veces —CP-005183, CP-005249 y
// CP-005289— y cada una se deshizo con una nota de crédito.
//
// Lo delicado de un freno no es que frene: es que frene SOLO cuando debe. Si se
// cierra de más, tranca la operación por una consulta que falló. Por eso la mitad de
// estas pruebas verifican que NO frena, y están escritas una por una: cada `return
// null` del orquestador es una decisión deliberada que se puede romper sin que nada
// se note hasta que Proveeduría no pueda lanzar nada.
//
//   npm test
import { test, describe, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

// Se mockean `./repo.ts` y `./bc.ts` antes de importar el módulo: así no se carga
// mssql ni se toca la base ni BC. Las dos variables de abajo son lo que cada prueba
// mueve para armar su escenario.
let getOrdenImpl: (id: number) => Promise<unknown> = async () => ({ proveedorNo: "PROV-1" });
let bcEstadoImpl: (no: string) => Promise<unknown> = async () => ({ existe: true, desconocido: false, vendorNo: "PROV-1" });

mock.module("./repo.ts", { namedExports: { getOrden: (id: number) => getOrdenImpl(id) } });
mock.module("./bc.ts", { namedExports: { bcEstadoPedido: (no: string) => bcEstadoImpl(no) } });

const { cotejoProveedorParaLanzar, frenarLanzamiento, frenoProveedorActivo } =
  await import("./freno-lanzamiento.ts");

const ENV = process.env.BC_FRENO_PROVEEDOR;
beforeEach(() => {
  delete process.env.BC_FRENO_PROVEEDOR;
  getOrdenImpl = async () => ({ proveedorNo: "PROV-1" });
  bcEstadoImpl = async () => ({ existe: true, desconocido: false, vendorNo: "PROV-1" });
});
afterEach(() => {
  if (ENV === undefined) delete process.env.BC_FRENO_PROVEEDOR;
  else process.env.BC_FRENO_PROVEEDOR = ENV;
});

// ─── La decisión, sin red ───────────────────────────────────────────────────────
describe("cotejoProveedorParaLanzar: la decisión pura", () => {
  test("el mismo proveedor pasa, y queda VERIFICADO", () => {
    const r = cotejoProveedorParaLanzar("CP-005183", "PROV-1", "PROV-1");
    assert.deepEqual(r, { ok: true, verificado: true, bcVendorNo: "PROV-1" });
  });

  test("otro proveedor NO pasa", () => {
    const r = cotejoProveedorParaLanzar("CP-005183", "PROV-9", "PROV-1");
    assert.equal(r.ok, false);
    assert.equal(r.verificado, true);
    assert.equal(r.bcVendorNo, "PROV-9");
  });

  test("el mensaje nombra el pedido y los DOS proveedores, y dice qué hacer", () => {
    const m = cotejoProveedorParaLanzar("CP-005249", "PROV-9", "PROV-1").mensaje ?? "";
    assert.match(m, /CP-005249/);
    assert.match(m, /PROV-9/);
    assert.match(m, /PROV-1/);
    assert.match(m, /nota de crédito/i);
    assert.match(m, /reabra la orden/i);   // la salida, no solo el problema
  });

  test("no se traba por mayúsculas ni por espacios", () => {
    assert.equal(cotejoProveedorParaLanzar("CP-1", " prov-1 ", "PROV-1").ok, true);
    assert.equal(cotejoProveedorParaLanzar("CP-1", "PROV-1", "  prov-1").ok, true);
  });

  // "No lo sé" NO es "está bien": pasa, pero sin afirmar nada.
  test("sin número de pedido no afirma nada", () => {
    assert.deepEqual(cotejoProveedorParaLanzar("", "PROV-9", "PROV-1"), { ok: true, verificado: false });
    assert.deepEqual(cotejoProveedorParaLanzar("   ", "PROV-9", "PROV-1"), { ok: true, verificado: false });
  });

  test("sin proveedor esperado no afirma nada", () => {
    assert.deepEqual(cotejoProveedorParaLanzar("CP-1", "PROV-9", ""), { ok: true, verificado: false });
  });

  test("sin lectura de BC no afirma nada", () => {
    assert.deepEqual(cotejoProveedorParaLanzar("CP-1", undefined, "PROV-1"), { ok: true, verificado: false });
    assert.deepEqual(cotejoProveedorParaLanzar("CP-1", "", "PROV-1"), { ok: true, verificado: false });
  });
});

// ─── El interruptor de emergencia ───────────────────────────────────────────────
describe("frenoProveedorActivo: el interruptor de Azure", () => {
  test("viene ENCENDIDO si nadie lo tocó", () => {
    delete process.env.BC_FRENO_PROVEEDOR;
    assert.equal(frenoProveedorActivo(), true);
    process.env.BC_FRENO_PROVEEDOR = "";
    assert.equal(frenoProveedorActivo(), true);
  });

  test("se apaga con 0, false o no — en cualquier forma de escribirlo", () => {
    for (const v of ["0", "false", "no", "FALSE", " No ", "NO"]) {
      process.env.BC_FRENO_PROVEEDOR = v;
      assert.equal(frenoProveedorActivo(), false, `BC_FRENO_PROVEEDOR=${JSON.stringify(v)}`);
    }
  });

  test("cualquier otro valor lo deja encendido (ante la duda, protege)", () => {
    for (const v of ["1", "true", "si", "sí", "apagado"]) {
      process.env.BC_FRENO_PROVEEDOR = v;
      assert.equal(frenoProveedorActivo(), true, `BC_FRENO_PROVEEDOR=${JSON.stringify(v)}`);
    }
  });
});

// ─── Frena de verdad ────────────────────────────────────────────────────────────
describe("frenarLanzamiento: cuándo SÍ frena", () => {
  test("BC dice otro proveedor → 409 con todo lo que la pantalla necesita", async () => {
    getOrdenImpl = async () => ({ proveedorNo: "PROV-1" });
    bcEstadoImpl = async () => ({ existe: true, desconocido: false, vendorNo: "PROV-9" });
    const r = await frenarLanzamiento("CP-005289", 42);
    assert.ok(r, "tenía que frenar");
    assert.equal(r.ok, false);
    assert.equal(r.frenoProveedor, true);
    assert.equal(r.bcVendorNo, "PROV-9");
    assert.equal(r.proveedorOrden, "PROV-1");
    assert.match(r.error, /CP-005289/);
  });

  test("el proveedor esperado sale de la BASE, no de lo que mande el navegador", async () => {
    // La firma no recibe proveedor: solo `orderNo` e `ordenId`. Lo que decide es lo
    // que devuelve getOrden(id) — ésta es la regla que hace que el guard sirva.
    let idPedido: number | undefined;
    getOrdenImpl = async (id) => { idPedido = id; return { proveedorNo: "PROV-REAL" }; };
    bcEstadoImpl = async () => ({ existe: true, desconocido: false, vendorNo: "PROV-FALSO" });
    const r = await frenarLanzamiento("CP-1", 77);
    assert.equal(idPedido, 77);
    assert.equal(r?.proveedorOrden, "PROV-REAL");
  });

  test("si la orden no tiene proveedorNo, cae a proveedorId", async () => {
    getOrdenImpl = async () => ({ proveedorId: "PROV-ID" });
    bcEstadoImpl = async () => ({ existe: true, desconocido: false, vendorNo: "PROV-9" });
    assert.equal((await frenarLanzamiento("CP-1", 1))?.proveedorOrden, "PROV-ID");
  });
});

// ─── Falla ABIERTO: trabar de más sería peor que el problema ────────────────────
describe("frenarLanzamiento: cuándo NO frena (cada caso es deliberado)", () => {
  const otroProveedor = () => {
    getOrdenImpl = async () => ({ proveedorNo: "PROV-1" });
    bcEstadoImpl = async () => ({ existe: true, desconocido: false, vendorNo: "PROV-9" });
  };

  test("el mismo proveedor pasa", async () => {
    assert.equal(await frenarLanzamiento("CP-1", 1), null);
  });

  test("apagado desde Azure no frena, ni con el proveedor cambiado", async () => {
    otroProveedor();
    process.env.BC_FRENO_PROVEEDOR = "0";
    assert.equal(await frenarLanzamiento("CP-1", 1), null);
  });

  test("sin ordenId no aplica: los llamadores viejos siguen igual", async () => {
    otroProveedor();
    for (const id of [undefined, null, 0, -1, "", "abc", {}]) {
      assert.equal(await frenarLanzamiento("CP-1", id), null, `ordenId=${JSON.stringify(id)}`);
    }
  });

  test("si la BASE no contesta, no se frena", async () => {
    getOrdenImpl = async () => { throw new Error("SQL caído"); };
    bcEstadoImpl = async () => ({ existe: true, desconocido: false, vendorNo: "PROV-9" });
    assert.equal(await frenarLanzamiento("CP-1", 1), null);
  });

  test("si la orden no tiene proveedor, no hay nada contra qué cotejar", async () => {
    getOrdenImpl = async () => ({});
    bcEstadoImpl = async () => ({ existe: true, desconocido: false, vendorNo: "PROV-9" });
    assert.equal(await frenarLanzamiento("CP-1", 1), null);
  });

  test("si la orden no existe en la base, tampoco", async () => {
    getOrdenImpl = async () => null;
    bcEstadoImpl = async () => ({ existe: true, desconocido: false, vendorNo: "PROV-9" });
    assert.equal(await frenarLanzamiento("CP-1", 1), null);
  });

  test("si BC revienta, no se frena (el error sale por su propio camino)", async () => {
    getOrdenImpl = async () => ({ proveedorNo: "PROV-1" });
    bcEstadoImpl = async () => { throw new Error("timeout de BC"); };
    assert.equal(await frenarLanzamiento("CP-1", 1), null);
  });

  test("si BC contestó 'no sé', no se frena", async () => {
    getOrdenImpl = async () => ({ proveedorNo: "PROV-1" });
    bcEstadoImpl = async () => ({ existe: true, desconocido: true, vendorNo: "PROV-9" });
    assert.equal(await frenarLanzamiento("CP-1", 1), null);
  });

  test("si el pedido ya no está en BC, de eso se ocupa otro — no este freno", async () => {
    getOrdenImpl = async () => ({ proveedorNo: "PROV-1" });
    bcEstadoImpl = async () => ({ existe: false, desconocido: false });
    assert.equal(await frenarLanzamiento("CP-1", 1), null);
  });

  test("si BC contestó sin vendorNo, no afirma nada", async () => {
    getOrdenImpl = async () => ({ proveedorNo: "PROV-1" });
    bcEstadoImpl = async () => ({ existe: true, desconocido: false });
    assert.equal(await frenarLanzamiento("CP-1", 1), null);
  });
});
