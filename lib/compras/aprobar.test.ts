// Pruebas de `aprobarYLanzar` — el camino por el que una orden se vuelve plata
// comprometida en Business Central.
//
// Dos mitades, y las dos cuestan si se rompen:
//
//   1. El MAPEO de cada línea a BC. Acá vive la diferencia entre consumo contra la
//      obra, material que entra a inventario y activo fijo — y cada una de esas
//      reglas nació de un error real que se ve en los comentarios del archivo.
//   2. Qué pasa cuando BC dice que no. La regla que gobierna todo: la orden solo
//      queda "lanzado" si BC la creó CON líneas y la liberó. Si BC falla, la orden
//      se queda como estaba y el motivo se guarda en el historial — para que el
//      estado en SQL nunca mienta respecto a BC.
//
//   npm test
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { aprobarYLanzar } from "./aprobar.ts";
import type { Orden, OrdenLinea } from "./types";

// ─── Andamio ────────────────────────────────────────────────────────────────────
// Un fetch de mentira y los JSON que viajan a BC: las pruebas leen campos sueltos de
// cuerpos que no tienen un tipo propio, así que acá `any` es a propósito (solo en este bloque).
/* eslint-disable @typescript-eslint/no-explicit-any */
type Llamada = { url: string; body: any };
let llamadas: Llamada[] = [];
let respuesta: { status?: number; ok?: boolean; json: any } = { json: { ok: true, status: "Released" } };
let reventar: string | null = null;

/** Lo que el componente le pasa: registra estado y extras para poder afirmarlos. */
type Mov = { id: string; estado: string; extra?: any };
let movimientos: Mov[] = [];
const setOrdenEstado = async (id: string, estado: any, extra?: any) => { movimientos.push({ id, estado, extra }); };

const fetchOriginal = globalThis.fetch;
beforeEach(() => {
  llamadas = []; movimientos = []; reventar = null;
  respuesta = { json: { ok: true, status: "Released" } };
  globalThis.fetch = (async (url: any, init: any) => {
    if (reventar) throw new Error(reventar);
    llamadas.push({ url: String(url), body: JSON.parse(init?.body ?? "{}") });
    return {
      ok: respuesta.ok ?? true,
      status: respuesta.status ?? 200,
      json: async () => respuesta.json,
    } as any;
  }) as any;
});
/* eslint-enable @typescript-eslint/no-explicit-any */
afterEach(() => { globalThis.fetch = fetchOriginal; });

const linea = (o: Partial<OrdenLinea> = {}): OrdenLinea => ({
  id: "l1", tipo: "articulo", articuloId: "M06-0009", descripcion: "Adhesivo",
  cantidad: 2, unidad: "EST", almacen: "", precioUnitario: 1000, ivaPct: 13,
  cantidadRecibida: 0, cantidadFacturada: 0, ...o,
} as OrdenLinea);

const orden = (o: Partial<Orden> = {}): Orden => ({
  id: "o1", numero: "CP-000862", proveedorId: "PROV-1", proveedorNo: "PROV-1",
  fecha: "2026-10-05", currencyCode: "", estado: "pendiente_aprobacion", versionesArchivadas: 0,
  lineas: [linea()], ...o,
} as Orden);

const cuerpo = () => llamadas[0].body;
const lineasEnviadas = () => cuerpo().lineas ?? [];

// ════════════════════════════════════════════════════════════════════════════════
//  1 · EL MAPEO DE LÍNEAS
// ════════════════════════════════════════════════════════════════════════════════
describe("mapeo: contra la obra, a inventario, o activo fijo", () => {
  test("consumo directo (proyecto + tarea) va con job, tarea y el almacén de la obra", async () => {
    await aprobarYLanzar(orden({ lineas: [linea({ proyecto: "VN-K.27", taskNo: "1010" })] }), setOrdenEstado);
    const l = lineasEnviadas()[0];
    assert.equal(l.jobNo, "VN-K.27");
    assert.equal(l.jobTaskNo, "1010");
    assert.equal(l.locationCode, "VN-K.27");
  });

  // Obra SIN tarea = material de obra que entra a inventario. Si se mandara con el
  // almacén de la obra, el material se recibiría allá en vez de en bodega.
  test("obra SIN tarea NO lleva job, y cae al Almacén General", async () => {
    await aprobarYLanzar(orden({ lineas: [linea({ proyecto: "VN-K.27" })] }), setOrdenEstado);
    const l = lineasEnviadas()[0];
    assert.equal(l.jobNo, undefined);
    assert.equal(l.jobTaskNo, undefined);
    assert.equal(l.locationCode, "ALM-GRAL");
  });

  test("obra sin tarea respeta el almacén que eligió el pedido", async () => {
    await aprobarYLanzar(orden({ lineas: [linea({ proyecto: "VN-K.27", almacen: "ALM-SSO" })] }), setOrdenEstado);
    assert.equal(lineasEnviadas()[0].locationCode, "ALM-SSO");
  });

  // Una orden armada antes del 24/11 con una bodega F-* ya no deja inventario ahí:
  // la F- se trasladó entera a ALM-FAB (CP-006911/006914/006892, #15).
  test("una bodega F-* de antes del cambio se manda a ALM-FAB", async () => {
    await aprobarYLanzar(orden({ lineas: [linea({ proyecto: "VN-K.27", almacen: "F-MADERAS" })] }), setOrdenEstado);
    assert.equal(lineasEnviadas()[0].locationCode, "ALM-FAB");
  });

  // Pedidos viejos guardaban la OBRA dentro de `almacen`. Ese código no sirve como
  // almacén de recepción: se descarta y cae al General.
  test("si el almacén es en realidad la obra (pedido viejo), se descarta", async () => {
    await aprobarYLanzar(orden({ lineas: [linea({ proyecto: "VN-K.27", almacen: "VN-K.27" })] }), setOrdenEstado);
    assert.equal(lineasEnviadas()[0].locationCode, "ALM-GRAL");
  });

  test("activo fijo: sin almacén y sin obra, marcado como activo", async () => {
    await aprobarYLanzar(orden({ lineas: [linea({ articuloId: "AF-0001", esActivo: true, proyecto: "VN-K.27", taskNo: "1010" })] }), setOrdenEstado);
    const l = lineasEnviadas()[0];
    assert.equal(l.esActivo, true);
    assert.equal(l.locationCode, undefined);
    assert.equal(l.jobNo, undefined);
  });

  // "pedir 2 PQT termina comprando 2 UND" si la unidad no viaja.
  test("la unidad con la que se pidió viaja a BC", async () => {
    await aprobarYLanzar(orden({ lineas: [linea({ unidad: "PQT", cantidad: 2 })] }), setOrdenEstado);
    assert.equal(lineasEnviadas()[0].unidad, "PQT");
  });

  test("el N.º de línea viaja, para emparejar con BC sin adivinar por artículo", async () => {
    await aprobarYLanzar(orden({ lineas: [linea({ lineNo: 20000 })] }), setOrdenEstado);
    assert.equal(lineasEnviadas()[0].lineNo, 20000);
  });

  test("la variante y la máquina del repuesto también viajan", async () => {
    await aprobarYLanzar(orden({ lineas: [linea({ variantCode: "24", maquinaNo: "MAQ00012" })] }), setOrdenEstado);
    assert.equal(lineasEnviadas()[0].variantCode, "24");
    assert.equal(lineasEnviadas()[0].machineNo, "MAQ00012");
  });

  test("solo se mandan artículos con código y cantidad > 0", async () => {
    const o = orden({ lineas: [
      linea({ id: "a" }),
      linea({ id: "b", cantidad: 0 }),
      linea({ id: "c", articuloId: undefined }),
      linea({ id: "d", tipo: "cargo", chargeNo: "FLETE", precioUnitario: 500 } as Partial<OrdenLinea>),
    ] });
    await aprobarYLanzar(o, setOrdenEstado);
    assert.equal(lineasEnviadas().length, 1);
  });
});

describe("cargos de producto (flete)", () => {
  test("se mandan los cargos con precio, con su tipo y su método", async () => {
    const o = orden({ lineas: [
      linea(),
      linea({ id: "c1", tipo: "cargo", chargeNo: "FLETE", descripcion: "Flete", cantidad: 1, precioUnitario: 5000, chargeMethod: "Weight" } as Partial<OrdenLinea>),
    ] });
    await aprobarYLanzar(o, setOrdenEstado);
    assert.equal(cuerpo().cargos.length, 1);
    assert.equal(cuerpo().cargos[0].chargeNo, "FLETE");
    assert.equal(cuerpo().metodo, "Weight");
  });

  test("sin método declarado, el reparto es por importe", async () => {
    const o = orden({ lineas: [linea(), linea({ id: "c1", tipo: "cargo", precioUnitario: 500 } as Partial<OrdenLinea>)] });
    await aprobarYLanzar(o, setOrdenEstado);
    assert.equal(cuerpo().metodo, "Amount");
  });

  test("un cargo en 0 no se manda", async () => {
    const o = orden({ lineas: [linea(), linea({ id: "c1", tipo: "cargo", precioUnitario: 0 } as Partial<OrdenLinea>)] });
    await aprobarYLanzar(o, setOrdenEstado);
    assert.equal(cuerpo().cargos.length, 0);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
//  2 · LAS PUERTAS: cuándo NO se llama a BC
// ════════════════════════════════════════════════════════════════════════════════
describe("puertas antes de tocar BC", () => {
  test("sin proveedor de BC se lanza local, sin llamar a BC", async () => {
    const r = await aprobarYLanzar(orden({ proveedorNo: "" }), setOrdenEstado);
    assert.equal(llamadas.length, 0);
    assert.equal(r.ok, true);
    assert.equal(movimientos.at(-1)?.estado, "lanzado");
    assert.match(r.message, /sin envío a BC/);
  });

  test("sin líneas de artículo, tampoco", async () => {
    const r = await aprobarYLanzar(orden({ lineas: [linea({ tipo: "cargo", precioUnitario: 500 } as Partial<OrdenLinea>)] }), setOrdenEstado);
    assert.equal(llamadas.length, 0);
    assert.equal(r.ok, true);
  });

  // BC deja la línea sin costo si va en 0: no se manda nada.
  test("una línea sin precio aborta y NO llama a BC", async () => {
    const r = await aprobarYLanzar(orden({ lineas: [linea({ precioUnitario: 0 })] }), setOrdenEstado);
    assert.equal(llamadas.length, 0);
    assert.equal(r.ok, false);
    assert.match(r.message, /sin precio/);
  });

  test("al abortar, la orden NO cambia de estado y el motivo queda en el historial", async () => {
    await aprobarYLanzar(orden({ estado: "pendiente_aprobacion", lineas: [linea({ precioUnitario: 0 })] }), setOrdenEstado);
    const m = movimientos.at(-1)!;
    assert.equal(m.estado, "pendiente_aprobacion");                       // el que ya tenía
    assert.equal(m.extra.tipoMovimiento, "lanzamiento_fallido");
    assert.match(m.extra.motivo, /sin precio/);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
//  3 · RELANZAR un pedido que YA existe en BC
// ════════════════════════════════════════════════════════════════════════════════
describe("relanzar (la orden ya tiene pedido en BC)", () => {
  const conBc = (o: Partial<Orden> = {}) => orden({ bcNumber: "CP-005183", ...o });

  test("va a /relanzar y manda el ordenId, para que el freno lea el proveedor de la base", async () => {
    await aprobarYLanzar(conBc(), setOrdenEstado);
    assert.match(llamadas[0].url, /\/api\/compras\/bc\/relanzar$/);
    assert.equal(cuerpo().ordenId, "o1");
    assert.equal(cuerpo().orderNo, "CP-005183");
    assert.equal(cuerpo().lineas, undefined);   // relanzar NO reescribe las líneas
  });

  test("éxito: queda lanzada y el mensaje trae lo que contestó BC", async () => {
    respuesta = { json: { ok: true, status: "Released" } };
    const r = await aprobarYLanzar(conBc(), setOrdenEstado);
    assert.equal(r.ok, true);
    assert.equal(movimientos.at(-1)?.estado, "lanzado");
    assert.match(r.message, /BC respondió: Released/);
  });

  // El freno de proveedor ya explica qué hacer: no se le agrega nada.
  test("freno de proveedor (409): devuelve el mensaje del freno tal cual", async () => {
    respuesta = { ok: false, status: 409, json: { frenoProveedor: true, error: "NO se lanzó: el pedido CP-005183 es del proveedor PROV-9" } };
    const r = await aprobarYLanzar(conBc(), setOrdenEstado);
    assert.equal(r.ok, false);
    assert.equal(r.message, "NO se lanzó: el pedido CP-005183 es del proveedor PROV-9");
    assert.equal(movimientos.at(-1)?.estado, "pendiente_aprobacion");
  });

  // Un pedido archivado no se puede restaurar en BC: crear de nuevo es la única salida.
  test("si el pedido ya no existe en BC, se desliga el bcNumber para poder recrearlo", async () => {
    respuesta = { ok: false, status: 400, json: { bcInexistente: true, error: "El pedido ya no está en BC." } };
    const r = await aprobarYLanzar(conBc(), setOrdenEstado);
    assert.equal(r.ok, false);
    assert.equal(movimientos.at(-1)?.extra.bcNumber, "");      // desligado
    assert.match(r.message, /otra vez/);
  });

  test("si BC rechaza, la orden queda pendiente y el motivo lleva la respuesta de BC", async () => {
    respuesta = { ok: false, status: 400, json: { error: "Posting Date is not within your range", status: "Open" } };
    const r = await aprobarYLanzar(conBc(), setOrdenEstado);
    assert.equal(r.ok, false);
    assert.match(r.message, /Posting Date is not within your range/);
    assert.match(r.message, /estado del pedido en BC: Open/);
    assert.equal(movimientos.at(-1)?.estado, "pendiente_aprobacion");
  });

  test("si no se puede contactar BC, queda pendiente con el motivo", async () => {
    reventar = "network down";
    const r = await aprobarYLanzar(conBc(), setOrdenEstado);
    assert.equal(r.ok, false);
    assert.match(r.message, /No se pudo contactar BC/);
    assert.equal(movimientos.at(-1)?.estado, "pendiente_aprobacion");
  });

  // Ponerse al día en vez de quedar pendiente para siempre.
  test("si ya estaba lanzada o registrada en BC, la app se pone al día", async () => {
    respuesta = { json: { ok: true, yaLanzado: true } };
    let r = await aprobarYLanzar(conBc(), setOrdenEstado);
    assert.equal(r.ok, true);
    assert.equal(movimientos.at(-1)?.estado, "lanzado");

    movimientos = [];
    respuesta = { json: { ok: true, yaRegistrado: true } };
    r = await aprobarYLanzar(conBc(), setOrdenEstado);
    assert.match(r.message, /ya se registró/);
    assert.equal(movimientos.at(-1)?.estado, "lanzado");
  });

  // CP-005375: con la obra puesta, BC rechaza el registro de la factura porque el
  // almacén exige su propio centro de costo. Quitarla es una corrección, no un fallo.
  test("si BC le quitó la obra a líneas de almacén, queda en el historial y se avisa", async () => {
    respuesta = { json: { ok: true, status: "Released", obraQuitada: 3 } };
    const r = await aprobarYLanzar(conBc(), setOrdenEstado);
    assert.equal(r.ok, true);
    const mov = movimientos.find((m) => m.extra?.tipoMovimiento === "obra_quitada");
    assert.ok(mov, "tenía que quedar el movimiento en el historial");
    assert.match(mov!.extra.motivo, /centro de costo/);
    assert.match(r.message, /se le quitó la obra a 3 línea/);
  });

  test("si el cargo o la actividad fallan, queda lanzada pero el aviso sale como error", async () => {
    respuesta = { json: { ok: true, status: "Released", cargoError: "Item Charge no existe" } };
    const r = await aprobarYLanzar(conBc(), setOrdenEstado);
    assert.equal(movimientos.at(-1)?.estado, "lanzado");       // sí se lanzó
    assert.equal(r.ok, false);                                  // pero hay que verlo
    assert.equal(r.tone, "error");
    assert.match(r.message, /el cargo NO se agregó/);
  });

  test("a las líneas de almacén se les manda la obra, para que el servidor se la borre", async () => {
    await aprobarYLanzar(conBc({ lineas: [linea({ obra: "VN-K.27" })] }), setOrdenEstado);
    // Ojo: JSON.stringify borra los undefined, así que `lineNo` no viaja si no hay.
    assert.deepEqual(cuerpo().sinObra, [{ itemNo: "M06-0009", obra: "VN-K.27" }]);
  });

  test("las de consumo directo viajan aparte, para completarle la tarea a BC", async () => {
    await aprobarYLanzar(conBc({ lineas: [linea({ proyecto: "VN-K.27", taskNo: "1010" })] }), setOrdenEstado);
    assert.equal(cuerpo().consumoDirecto.length, 1);
    assert.equal(cuerpo().consumoDirecto[0].jobTaskNo, "1010");
    assert.equal(cuerpo().sinObra.length, 0);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
//  4 · CREAR el pedido en BC (orden sin bcNumber)
// ════════════════════════════════════════════════════════════════════════════════
describe("crear y lanzar (la orden todavía no existe en BC)", () => {
  test("va a /lanzar con proveedor, moneda y almacén de recepción", async () => {
    respuesta = { json: { ok: true, number: "CP-9", released: true } };
    await aprobarYLanzar(orden({ currencyCode: "USD", almacenRecepcion: "ALM-SSO" }), setOrdenEstado);
    assert.match(llamadas[0].url, /\/api\/compras\/bc\/lanzar$/);
    assert.equal(cuerpo().vendorNo, "PROV-1");
    assert.equal(cuerpo().currencyCode, "USD");
    assert.equal(cuerpo().locationCode, "ALM-SSO");
  });

  test("con almacén de recepción F-* (orden vieja), el encabezado va a ALM-FAB", async () => {
    respuesta = { json: { ok: true, number: "CP-9", released: true } };
    await aprobarYLanzar(orden({ almacenRecepcion: "F-MADERAS" }), setOrdenEstado);
    assert.equal(cuerpo().locationCode, "ALM-FAB");
  });

  test("sin almacén de recepción, el General", async () => {
    respuesta = { json: { ok: true, number: "CP-9", released: true } };
    await aprobarYLanzar(orden(), setOrdenEstado);
    assert.equal(cuerpo().locationCode, "ALM-GRAL");
  });

  test("creada y liberada: queda lanzada con su número y su link", async () => {
    respuesta = { json: { ok: true, number: "CP-9", released: true, deepLink: "https://bc/CP-9", releaseStatus: "Released" } };
    const r = await aprobarYLanzar(orden(), setOrdenEstado);
    assert.equal(r.ok, true);
    const m = movimientos.at(-1)!;
    assert.equal(m.estado, "lanzado");
    assert.equal(m.extra.bcNumber, "CP-9");
    assert.equal(m.extra.bcDeepLink, "https://bc/CP-9");
  });

  // Lo importante: aunque el release falle, el número se guarda. Si no, el siguiente
  // intento crearía OTRO pedido en BC.
  test("creada pero NO liberada: se guarda el número igual, para no crear otro", async () => {
    respuesta = { json: { ok: true, number: "CP-9", released: false, releaseError: "sin stock" } };
    const r = await aprobarYLanzar(orden(), setOrdenEstado);
    assert.equal(r.ok, false);
    const m = movimientos.at(-1)!;
    assert.equal(m.estado, "pendiente_aprobacion");            // NO quedó lanzada
    assert.equal(m.extra.bcNumber, "CP-9");         // pero el número se conserva
    assert.match(r.message, /no se creará otro/i);
  });

  test("si BC omitió líneas, el mensaje lo dice", async () => {
    respuesta = { json: { ok: true, number: "CP-9", released: true, omitidas: ["M06-0009", "M11-0081"] } };
    const r = await aprobarYLanzar(orden(), setOrdenEstado);
    assert.match(r.message, /omitió 2 línea/);
    assert.match(r.message, /M06-0009/);
  });

  test("si no se creó nada, queda pendiente con el motivo de BC", async () => {
    respuesta = { ok: false, status: 400, json: { lineError: "El artículo M06-0009 está bloqueado" } };
    const r = await aprobarYLanzar(orden(), setOrdenEstado);
    assert.equal(r.ok, false);
    assert.match(r.message, /está bloqueado/);
    assert.equal(movimientos.at(-1)?.estado, "pendiente_aprobacion");
    assert.equal(movimientos.at(-1)?.extra.bcNumber, undefined);
  });
});
