// Pruebas de lib/compras/helpers.ts — las funciones donde un error cuesta plata.
//
// Cada bloque está anclado a un incidente real de los que documenta el propio
// helpers.ts. La idea no es cobertura: es que esos errores no puedan volver sin que
// algo se ponga rojo.
//
//   npm test
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  alcanceDeModulos, almacenesDeRecepcion, cantidadEntreUnidades, conversionFiel,
  destinoDeLinea, equivalenciaUnidad, esAlmacenDeBodega, esLineaConsumoDirecto,
  mismaMoneda, monedaApp, obraDeLinea, ordenLineaCompleta, ordenLineaImporte,
  ordenLineaPendiente, ordenesDelAlcance, ordenesDeMisPedidos, pedidoEsDelUsuario,
  pedidoLineaDadaDeBaja, pedidoLineaPendiente, pedidoLineaPorRecibir,
  pedidoOrdenadoPct, precioEnUnidad, precioEntreUnidades, recibidoDeLineaPedido,
  redondearCantidad, separarVariantePegada, trabajaConOrdenes, unidadPorDefecto,
  unidadesOfrecidas, veTodoEnCompras, type Sesion, type UnidadItem,
} from "./helpers.ts";
import type { Orden, OrdenLinea, Pedido, PedidoLinea } from "./types";

// ─── Fixtures ───────────────────────────────────────────────────────────────────
// El adhesivo M06-0009: se consume en gramos, se compra por estañón de 255.000 GR.
const GR: UnidadItem = { code: "GR", factor: 1 };
const EST: UnidadItem = { code: "EST", factor: 255_000 };
const HRS: UnidadItem = { code: "HRS", factor: 1 };

const linea = (o: Partial<PedidoLinea> = {}): PedidoLinea => ({
  id: "pl1", articuloId: "M06-0009", descripcion: "Adhesivo", cantidad: 10,
  unidad: "GR", almacen: "ALM-GRAL", cantidadOrdenada: 0, ...o,
} as PedidoLinea);

const pedido = (o: Partial<Pedido> = {}): Pedido => ({
  id: "p1", numero: "PED-000065", tipoSolicitud: "material", solicitante: "Laura",
  fecha: "2026-09-01", estado: "aprobado", prioridad: "normal", lineas: [], ...o,
} as Pedido);

const oLinea = (o: Partial<OrdenLinea> = {}): OrdenLinea => ({
  id: "ol1", tipo: "item", descripcion: "Adhesivo", cantidad: 10, unidad: "GR",
  almacen: "ALM-GRAL", precioUnitario: 100, ivaPct: 13, cantidadRecibida: 0,
  cantidadFacturada: 0, ...o,
} as OrdenLinea);

const orden = (o: Partial<Orden> = {}): Orden => ({
  id: "o1", numero: "CP-000862", proveedorId: "PROV-1", fecha: "2026-09-02",
  currencyCode: "", estado: "aprobada", versionesArchivadas: 0, lineas: [], ...o,
} as Orden);

// ─── UNIDADES — el error del 21/08/2026 ─────────────────────────────────────────
// Salió una orden pidiendo 1 GRAMO con el precio del gramo, 255.000 veces abajo.
describe("unidades: la orden tiene que pedir en la unidad de COMPRA", () => {
  test("255.000 GR son 1 EST, y al revés", () => {
    assert.equal(cantidadEntreUnidades(1, EST.factor, GR.factor), 255_000);
    assert.equal(cantidadEntreUnidades(255_000, GR.factor, EST.factor), 1);
  });

  test("sin factor no se adivina: devuelve null", () => {
    assert.equal(cantidadEntreUnidades(10, 0, 1), null);
    assert.equal(cantidadEntreUnidades(10, 1, 0), null);
    assert.equal(cantidadEntreUnidades(Number.NaN, 1, 1), null);
  });

  test("la cantidad se redondea a los 4 decimales que guarda decimal(18,4)", () => {
    assert.equal(redondearCantidad(0.00039215), 0.0004);
    assert.equal(cantidadEntreUnidades(100, GR.factor, EST.factor), 0.0004);
  });

  test("conversionFiel rechaza la que vuelve distinta: 100 GR → 0,0004 EST → 102 GR", () => {
    // Un 2% más de lo pedido, con cara de correcta. Es el caso del comentario.
    assert.equal(conversionFiel(100, GR.factor, EST.factor), false);
  });

  test("conversionFiel acepta la ida y vuelta exacta", () => {
    assert.equal(conversionFiel(255_000, GR.factor, EST.factor), true);
    assert.equal(conversionFiel(5, GR.factor, GR.factor), true);
  });

  test("conversionFiel rechaza la que se perdería del todo (ida = 0)", () => {
    assert.equal(conversionFiel(1, GR.factor, EST.factor), false);
  });

  test("el precio va al revés que la cantidad: ¢1,74 el gramo son ¢443.700 el estañón", () => {
    assert.equal(precioEntreUnidades(1.74, GR.factor, EST.factor), 443_700);
  });

  test("precioEnUnidad devuelve null antes que proponer un precio equivocado", () => {
    assert.equal(precioEnUnidad(1.74, "GR", "KG", [GR, EST]), null); // KG no está
    assert.equal(precioEnUnidad(0, "GR", "EST", [GR, EST]), null);
    assert.equal(precioEnUnidad(1.74, "GR", "", [GR, EST]), null);
  });

  test("precioEnUnidad no toca el precio si la unidad es la misma (99% del catálogo)", () => {
    assert.equal(precioEnUnidad(1.74, "GR", "gr", [GR, EST]), 1.74);
  });

  test("precioEnUnidad convierte bien entre dos unidades conocidas", () => {
    assert.equal(precioEnUnidad(1.74, "GR", "EST", [GR, EST]), 443_700);
  });
});

describe("unidades: cuáles se le ofrecen a la persona", () => {
  test("HRS es basura de una carga masiva de BC: no se ofrece en materiales", () => {
    assert.deepEqual(unidadesOfrecidas([GR, EST, HRS], "GR"), [GR, EST]);
  });

  test("…pero en un SERVICIO sí: es con lo que se contrata", () => {
    const u = unidadesOfrecidas([{ code: "DIA", factor: 1 }, HRS, { code: "UND", factor: 1 }], "UND", "servicio");
    assert.deepEqual(u.map((x) => x.code), ["DIA", "HRS", "UND"]);
  });

  test("…y tampoco se esconde si es la unidad BASE del artículo", () => {
    assert.deepEqual(unidadesOfrecidas([HRS], "HRS"), [HRS]);
  });

  test("la unidad base está siempre, aunque BC no traiga ninguna fila", () => {
    assert.deepEqual(unidadesOfrecidas([], "UND"), [{ code: "UND", factor: 1 }]);
  });

  test("se descartan las que no se pueden convertir (sin factor)", () => {
    assert.deepEqual(unidadesOfrecidas([GR, { code: "CAJ", factor: 0 }], "GR"), [GR]);
  });

  test("salen ordenadas de menor a mayor factor", () => {
    assert.deepEqual(unidadesOfrecidas([EST, GR], "GR").map((u) => u.code), ["GR", "EST"]);
  });
});

describe("unidades: con cuál arranca una línea nueva", () => {
  test("arranca en la de COMPRA si BC la tiene — el fix del 21/08", () => {
    assert.equal(unidadPorDefecto([GR, EST], "GR", "EST"), "EST");
  });

  test("si la de compra no es ofrecible, cae a la base", () => {
    assert.equal(unidadPorDefecto([GR, EST], "GR", "KG"), "GR");
    assert.equal(unidadPorDefecto([GR, EST], "GR"), "GR");
  });

  test("la equivalencia se muestra solo cuando aporta algo", () => {
    const esperado = `1 EST = ${new Intl.NumberFormat("es-CR", { maximumFractionDigits: 2 }).format(255_000)} GR`;
    assert.equal(equivalenciaUnidad(EST, "GR"), esperado);
    assert.equal(equivalenciaUnidad(GR, "GR"), "");          // es la base
    assert.equal(equivalenciaUnidad(undefined, "GR"), "");
  });
});

// ─── VARIANTE PEGADA — las 3 plantillas de Bodega del 22/07/2026 ────────────────
// 12 líneas nacieron con un código que en BC no existe: sin artículo, sin precio,
// unidad por defecto y variante NULL. La línea no se podía lanzar.
describe("código con la variante pegada", () => {
  test("separa los dos formatos que aparecen en los datos", () => {
    assert.deepEqual(separarVariantePegada("M08-0123-VAR 01"), { code: "M08-0123", variantCode: "01" });
    assert.deepEqual(separarVariantePegada("M11-0081 -VAR 12"), { code: "M11-0081", variantCode: "12" });
  });

  test("no toca un código normal", () => {
    assert.deepEqual(separarVariantePegada("M11-0066"), { code: "M11-0066" });
    assert.deepEqual(separarVariantePegada("  M11-0066  "), { code: "M11-0066" });
  });

  test("no inventa variante donde no hay separador", () => {
    assert.deepEqual(separarVariantePegada("M11-VARIOS"), { code: "M11-VARIOS" });
  });
});

// ─── CONSUMO DIRECTO vs ALMACÉN — la causa de las facturas que no calzaban ──────
describe("consumo directo vs almacén", () => {
  test("lo que manda es la TAREA, y solo en material o repuesto", () => {
    assert.equal(esLineaConsumoDirecto({ taskNo: "1010" }, { tipoSolicitud: "material" }), true);
    assert.equal(esLineaConsumoDirecto({ taskNo: "CMAQ" }, { tipoSolicitud: "repuesto" }), true);
    assert.equal(esLineaConsumoDirecto({ taskNo: "1010" }, { tipoSolicitud: "stock" }), false);
    assert.equal(esLineaConsumoDirecto({}, { tipoSolicitud: "material" }), false);
  });

  test("los almacenes de BODEGA son destino de compra", () => {
    for (const c of ["ALM-GRAL", "F-MADERAS", "GEN-VN", "HER", "MAQ", " alm-gral "]) {
      assert.equal(esAlmacenDeBodega(c), true, c);
    }
  });

  test("las ubicaciones de obra y de casa NO lo son", () => {
    for (const c of ["VB-B27", "CS-101", "INF-01", ""]) {
      assert.equal(esAlmacenDeBodega(c), false, c);
    }
  });
});

describe("obra y destino de una línea (dos generaciones de pedidos)", () => {
  test("pedido nuevo: la obra viene en su propia columna", () => {
    const l = linea({ obraCodigo: "VB-B27", almacen: "ALM-GRAL" });
    assert.equal(obraDeLinea(l, pedido()), "VB-B27");
  });

  test("pedido viejo de material: la obra venía dentro de `almacen`", () => {
    const l = linea({ almacen: "VB-B27" });
    assert.equal(obraDeLinea(l, pedido({ tipoSolicitud: "material" })), "VB-B27");
  });

  test("en stock o repuesto no hay obra", () => {
    assert.equal(obraDeLinea(linea({ almacen: "ALM-GRAL" }), pedido({ tipoSolicitud: "stock" })), "");
  });

  test("el destino que se muestra: la OBRA si es material, el ALMACÉN si no", () => {
    const l = linea({ obraCodigo: "VB-B27", almacen: "F-MADERAS" });
    assert.equal(destinoDeLinea(l, pedido({ tipoSolicitud: "material" })), "VB-B27");
    assert.equal(destinoDeLinea(l, pedido({ tipoSolicitud: "stock" })), "F-MADERAS");
  });
});

// ─── SALDOS — lo que decide si se compra o se recibe de más ─────────────────────
describe("saldos de una línea de solicitud", () => {
  const l = () => linea({ cantidad: 15, cantidadOrdenada: 10 });

  test("pendiente por ordenar = lo pedido menos lo ya ordenado", () => {
    assert.equal(pedidoLineaPendiente(l(), pedido()), 5);
  });

  test("en una solicitud archivada no queda nada por ordenar", () => {
    assert.equal(pedidoLineaPendiente(l(), pedido({ estado: "cerrado" })), 0);
  });

  test("ese saldo se da de BAJA al archivar, y solo entonces", () => {
    assert.equal(pedidoLineaDadaDeBaja(l(), pedido()), 0);
    assert.equal(pedidoLineaDadaDeBaja(l(), pedido({ estado: "cerrado" })), 5);
  });

  test("archivar NO cancela lo ya ordenado: si ordenaron 10 y llegaron 4, esas 6 sí vienen", () => {
    assert.equal(pedidoLineaPorRecibir(l(), pedido({ estado: "cerrado" }), 4), 6);
  });

  test("sin archivar, el tope por recibir es lo SOLICITADO", () => {
    assert.equal(pedidoLineaPorRecibir(l(), pedido(), 4), 11);
  });

  test("nunca devuelve negativo si llegó de más", () => {
    assert.equal(pedidoLineaPorRecibir(l(), pedido(), 99), 0);
    assert.equal(pedidoLineaPendiente(linea({ cantidad: 5, cantidadOrdenada: 9 }), pedido()), 0);
  });

  test("el % ordenado no se pasa de 100 aunque ordenen de más", () => {
    const p = pedido({ lineas: [linea({ cantidad: 10, cantidadOrdenada: 20 })] });
    assert.equal(pedidoOrdenadoPct(p), 100);
  });

  test("el % ordenado de una solicitud a medias", () => {
    const p = pedido({ lineas: [linea({ id: "a", cantidad: 10, cantidadOrdenada: 5 }), linea({ id: "b", cantidad: 10, cantidadOrdenada: 0 })] });
    assert.equal(pedidoOrdenadoPct(p), 25);
  });

  test("una solicitud sin cantidades no revienta", () => {
    assert.equal(pedidoOrdenadoPct(pedido({ lineas: [] })), 0);
  });

  test("lo recibido se suma por TODAS las órdenes donde entró la línea", () => {
    const ordenes = [
      orden({ id: "o1", lineas: [oLinea({ pedidoLineaId: "pl1", cantidadRecibida: 4 })] }),
      orden({ id: "o2", lineas: [oLinea({ id: "ol2", pedidoLineaId: "pl1", cantidadRecibida: 3 }), oLinea({ id: "ol3", pedidoLineaId: "otra", cantidadRecibida: 9 })] }),
    ];
    assert.equal(recibidoDeLineaPedido(ordenes, "pl1"), 7);
  });
});

describe("saldos de una línea de orden", () => {
  test("pendiente de recibir", () => {
    assert.equal(ordenLineaPendiente(oLinea({ cantidad: 10, cantidadRecibida: 4 })), 6);
    assert.equal(ordenLineaPendiente(oLinea({ cantidad: 10, cantidadRecibida: 12 })), 0);
  });

  test("los CARGOS (flete) no se reciben: cuentan completos para no trancar el cierre", () => {
    assert.equal(ordenLineaCompleta(oLinea({ tipo: "cargo", cantidad: 1, cantidadRecibida: 0 } as Partial<OrdenLinea>)), true);
  });

  test("una línea normal se completa al recibirla toda, con tolerancia de coma flotante", () => {
    assert.equal(ordenLineaCompleta(oLinea({ cantidad: 10, cantidadRecibida: 9.999_999_999 })), true);
    assert.equal(ordenLineaCompleta(oLinea({ cantidad: 10, cantidadRecibida: 9.9 })), false);
  });

  test("el importe aplica el descuento de línea", () => {
    assert.equal(ordenLineaImporte(oLinea({ cantidad: 10, precioUnitario: 100, descuentoPct: 10 })), 900);
    assert.equal(ordenLineaImporte(oLinea({ cantidad: 10, precioUnitario: 100 })), 1000);
  });
});

// ─── MONEDA — "" y "CRC" son el mismo colón ────────────────────────────────────
describe("moneda", () => {
  test("CRC y vacío no cuentan dos veces al agrupar", () => {
    assert.equal(monedaApp("CRC"), "");
    assert.equal(monedaApp(""), "");
    assert.equal(monedaApp(undefined), "");
    assert.equal(monedaApp(" usd "), "USD");
  });

  test("mismaMoneda trata vacío y CRC como iguales", () => {
    assert.equal(mismaMoneda("", "CRC"), true);
    assert.equal(mismaMoneda(undefined, "crc"), true);
    assert.equal(mismaMoneda("USD", "CRC"), false);
  });
});

// ─── VISIBILIDAD — la raíz de los bugs de "no me aparece lo que debería" ────────
describe("alcance: qué ve cada quien en Compras", () => {
  test("sin rol de Producción ve todo (ya pasó el nivel 4 para entrar)", () => {
    assert.equal(alcanceDeModulos(undefined), "todo");
  });

  test("admin, ingeniería y recepción ven todo", () => {
    for (const m of ["admin", "ingenieria", "recepcion"]) {
      assert.equal(alcanceDeModulos([m]), "todo", m);
    }
  });

  test("el resto ve solo sus solicitudes", () => {
    assert.equal(alcanceDeModulos(["solicitante"]), "mis-solicitudes");
    assert.equal(alcanceDeModulos([]), "mis-solicitudes");
  });

  test("trabajaConOrdenes sigue al alcance", () => {
    assert.equal(trabajaConOrdenes({ modules: ["admin"] }), true);
    assert.equal(trabajaConOrdenes({ modules: ["solicitante"] }), false);
  });

  test("veTodoEnCompras: con rol manda el módulo; sin rol, el nivel viejo", () => {
    assert.equal(veTodoEnCompras({ modules: ["admin"] }), true);
    assert.equal(veTodoEnCompras({ modules: ["ingenieria"] }), false);
    assert.equal(veTodoEnCompras({ nivelAdmin: 4 }), true);
    assert.equal(veTodoEnCompras({ nivelAdmin: 3 }), false);
    assert.equal(veTodoEnCompras(null), false);
  });

  test("ingeniería y admin reciben TODO lo que llega", () => {
    assert.equal(almacenesDeRecepcion({ modules: ["ingenieria"] }), null);
    assert.equal(almacenesDeRecepcion({ modules: ["admin"] }), null);
  });

  // Desde el 24/11 la fábrica pide a ALM-FAB; las dos F-* siguen para recibir lo
  // que se ordenó antes del cambio.
  test("Fábrica de Maderas recibe en ALM-FAB y en sus dos bodegas viejas", () => {
    const a = almacenesDeRecepcion({ modules: ["recepcion"], roleNames: ["Fabrica Maderas"] });
    assert.deepEqual([...(a ?? [])].sort(), ["ALM-FAB", "F-MAD-NUE", "F-MADERAS"]);
  });
});

describe("mis solicitudes y mis órdenes", () => {
  const me: Sesion = { username: "laura", nombre: "Laura Mora" };

  test("el pedido es mío por username, y por nombre en los históricos", () => {
    assert.equal(pedidoEsDelUsuario({ creadoPorId: "laura", solicitante: "otra" }, me), true);
    assert.equal(pedidoEsDelUsuario({ creadoPorId: undefined, solicitante: "Laura Mora" }, me), true);
    assert.equal(pedidoEsDelUsuario({ creadoPorId: "bryan", solicitante: "Bryan" }, me), false);
    assert.equal(pedidoEsDelUsuario({ creadoPorId: "laura", solicitante: "x" }, null), false);
  });

  test("el enlace pedido↔orden vive en la LÍNEA", () => {
    const p = pedido({ creadoPorId: "laura", lineas: [linea({ id: "pl-mia" })] });
    const mia = orden({ id: "mia", lineas: [oLinea({ pedidoLineaId: "pl-mia" })] });
    const ajena = orden({ id: "ajena", lineas: [oLinea({ pedidoLineaId: "pl-otra" })] });
    assert.deepEqual(ordenesDeMisPedidos([mia, ajena], [p], me).map((o) => o.id), ["mia"]);
  });

  test("…y el número del pedido es el respaldo cuando no hay enlace de línea", () => {
    const p = pedido({ numero: "PED-000065", creadoPorId: "laura", lineas: [] });
    const mia = orden({ id: "mia", lineas: [oLinea({ pedidoNumero: "PED-000065" })] });
    assert.deepEqual(ordenesDeMisPedidos([mia], [p], me).map((o) => o.id), ["mia"]);
  });

  test("sin pedidos míos no se devuelve nada (no se cae a 'todas')", () => {
    const ajeno = pedido({ creadoPorId: "bryan", lineas: [linea({ id: "pl-x" })] });
    const o = orden({ lineas: [oLinea({ pedidoLineaId: "pl-x" })] });
    assert.deepEqual(ordenesDeMisPedidos([o], [ajeno], me), []);
  });
});

describe("alcance de recepción: todas / fábrica / mías", () => {
  const maderas: Sesion = { username: "alessandra", modules: ["recepcion"], roleNames: ["Fabrica Maderas"] };

  const deMaderas = orden({ id: "de-maderas", lineas: [oLinea({ almacen: "F-MADERAS" })] });
  // CP-005229: material PARA la fábrica que entró al Almacén General. El almacén de
  // la línea dice ALM-GRAL y la obra dice F-MAD-NUE — mirando solo el almacén no
  // aparecía. Al 01/09/2026 era el único caso.
  const alGeneralParaMaderas = orden({ id: "cp-005229", lineas: [oLinea({ almacen: "ALM-GRAL", obra: "F-MAD-NUE" })] });
  const deOtros = orden({ id: "de-otros", lineas: [oLinea({ almacen: "F-AGREGADO" })] });
  const todas = [deMaderas, alGeneralParaMaderas, deOtros];

  test("'todas' no filtra nada — fue lo que pidieron Bryan y ella", () => {
    assert.deepEqual(ordenesDelAlcance(todas, [], maderas, "todas").map((o) => o.id), ["de-maderas", "cp-005229", "de-otros"]);
  });

  test("'fabrica' mira el almacén Y TAMBIÉN la obra (el caso CP-005229)", () => {
    assert.deepEqual(ordenesDelAlcance(todas, [], maderas, "fabrica").map((o) => o.id), ["de-maderas", "cp-005229"]);
  });

  test("'mias' son las de mis solicitudes, sin importar la bodega", () => {
    const p = pedido({ creadoPorId: "alessandra", lineas: [linea({ id: "pl-a" })] });
    const mia = orden({ id: "mia", lineas: [oLinea({ pedidoLineaId: "pl-a", almacen: "F-AGREGADO" })] });
    assert.deepEqual(ordenesDelAlcance([...todas, mia], [p], maderas, "mias").map((o) => o.id), ["mia"]);
  });

  test("quien recibe TODO (ingeniería) no se le acota ni pidiendo 'fabrica'", () => {
    const ing: Sesion = { modules: ["ingenieria"] };
    assert.equal(ordenesDelAlcance(todas, [], ing, "fabrica").length, 3);
  });
});
