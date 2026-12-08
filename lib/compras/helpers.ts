import type { Articulo, Movimiento, Orden, OrdenLinea, Pedido, PedidoLinea, Prioridad, Recepcion, Role, TipoSolicitud } from "./types";
import type { EstadoBcOrden } from "./api";
import { almacenQuePide, almacenesQueRecibe } from "../permissions.ts";

// Almacén de inventario por defecto (el General). El pedido puede elegir OTRO
// almacén real (Agregados, Herramienta, Maquinaria…): eso viaja en `almacen` de la
// línea. Este código es solo el default / el respaldo de las líneas que no traen
// almacén (pedidos viejos, donde `almacen` guardaba la OBRA — ver `obraDeLinea`).
export const ALMACEN_GENERAL = "ALM-GRAL";

// Almacén de MAQUINARIA: destino en BC del repuesto de consumo directo. BC no puede
// "no ingresar a inventario" sin proyecto+tarea (o cuenta contable), y el repuesto va
// contra una máquina, no contra una obra → la línea entra a MAQ.
export const ALMACEN_MAQUINARIA = "MAQ";

// PARQUE DE MAQUINARIA en BC: un repuesto de consumo directo no se consume contra una
// obra sino contra el proyecto MAQ ("MAQUINARIA") y su tarea CMAQ ("PARQUE MAQUINARIA
// COSTES"), con el N.º de máquina en la línea (campo GomEqp Machine No. del Purchase
// Line). Verificado contra BC: el job MAQ existe y tiene la tarea CMAQ, y el almacén
// MAQ tiene el mismo código que el proyecto (así el consumo y la ubicación coinciden).
export const OBRA_MAQUINARIA = "MAQ";
export const TAREA_PARQUE_MAQUINARIA = "CMAQ";

/** Una línea que se RECIBE y se FACTURA por cantidad, o sea todo menos el cargo.
 *  Un flete no es material que llegue: se reparte entre las demás líneas al
 *  registrar, así que contarlo infla lo pedido sin que nunca aparezca nada por
 *  entregar. */
export const esLineaRecibible = (l: Pick<OrdenLinea, "tipo">) => l.tipo !== "cargo";

/** La moneda de la app: "" y "CRC" son lo mismo (colones), el resto va en mayúsculas.
 *  Sirve para agrupar sin que la misma moneda cuente dos veces. */
export function monedaApp(code?: string): string {
  const c = (code ?? "").trim().toUpperCase();
  return c === "CRC" ? "" : c;
}

/** La línea va CONTRA PROYECTO + TAREA (consumo directo), no a inventario. El
 *  discriminante es la TAREA: material contra la obra+actividad, o repuesto contra
 *  MAQ+CMAQ. Todo lo demás entra al almacén elegido. */
export function esLineaConsumoDirecto(
  l: Pick<PedidoLinea, "taskNo">,
  p: Pick<Pedido, "tipoSolicitud">,
): boolean {
  return !!l.taskNo && (p.tipoSolicitud === "material" || p.tipoSolicitud === "repuesto");
}

// Almacenes de BODEGA: los que se pueden elegir como destino de un pedido. Son los
// ALM-* (General, Barani, Salud Ocupacional), las fábricas F-* (Agregados, Maderas,
// Metales, Muebles, Prefabricados), los generales GEN-* de cada proyecto, y
// Herramienta / Maquinaria. Todo lo demás que hay en BC son ubicaciones de obra o de
// casa (VB-*, CS-*, INF-*, …), que no son destino de compra: se ofrecen aparte.
export function esAlmacenDeBodega(codigo: string): boolean {
  const c = (codigo ?? "").trim().toUpperCase();
  return c.startsWith("ALM-") || c.startsWith("F-") || c.startsWith("GEN-") || c === "HER" || c === "MAQ";
}

/** Marca manual de un almacén (dbo.AlmacenClase): físico o virtual. null = sin marcar. */
export type ClaseAlmacen = "real" | "virtual";

// ¿Es un almacén FÍSICO? Solo si está marcado Real en Business Central → Almacenes.
// Son los únicos que ofrece el pedido con ALM o Stock (pedir material a una bodega
// física). Decidido por David el 2026-11-04: Almacén General, Almacén Barani y
// Fábrica Maderas (marcados por la migración 2026-11-04_almacen_fisicos.sql). Sin
// marca NO cuenta: la regla por código de arriba metía virtuales (GEN-*, HER…).
export function esBodegaReal(a: { codigo: string; clase?: ClaseAlmacen | null }): boolean {
  return a.clase === "real";
}

// Almacén de FÁBRICA ("ALMACEN FABRICA" en BC). Desde el 2026-11-19 todo lo que iba
// a una bodega de fábrica (F-*) se pide acá, y desde el 2026-11-24 eso vale para
// TODO el mundo, no solo para la fábrica (decisión de David).
export const ALMACEN_FABRICA = "ALM-FAB";

/** Bodegas propias de cada fábrica en BC: F-AGREGADO, F-MADERAS, F-MAD-NUE,
 *  F-METALES, F-MUEBLES, F-PREFA. Ya no se piden: las reemplaza ALM-FAB. */
export function esBodegaDeFabrica(codigo: string): boolean {
  return (codigo ?? "").trim().toUpperCase().startsWith("F-");
}

/** El almacén al que se pide hoy en lugar de `codigo`: una bodega F-* pasa a
 *  ALM-FAB; cualquier otro queda igual. Para un pedido copiado o un borrador. */
export function almacenVigente(codigo: string): string {
  return esBodegaDeFabrica(codigo) ? ALMACEN_FABRICA : codigo;
}

/**
 * Almacenes que ofrece el pedido con ALM o Stock, ya ordenados.
 *
 *  · Los marcados Real en Business Central → Almacenes, los ALM-* primero. Sin
 *    "Todos": lo que es para una obra va por CD.
 *  · NUNCA las bodegas F-*, aunque estén marcadas Real: en su lugar va ALM-FAB, que
 *    sale siempre, aunque nadie lo haya marcado y aunque BC todavía no lo devuelva.
 *  · `primero`: el almacén de quien pide, arriba de todo (ALM-FAB para la fábrica,
 *    ver `almacenQuePide`).
 *  · El ya elegido se conserva aunque no toque: un pedido viejo que se edita.
 */
export function almacenesParaPedir(
  catalogo: { codigo: string; nombre?: string; clase?: ClaseAlmacen | null }[],
  elegido: string,
  primero: string | null = null,
): { codigo: string; nombre: string }[] {
  const ofrece = (a: { codigo: string; clase?: ClaseAlmacen | null }) =>
    a.codigo === elegido || a.codigo === ALMACEN_FABRICA || (esBodegaReal(a) && !esBodegaDeFabrica(a.codigo));
  const lista = catalogo.filter(ofrece).map((a) => ({ codigo: a.codigo, nombre: (a.nombre ?? "").trim() || a.codigo }));
  if (!lista.some((a) => a.codigo === ALMACEN_FABRICA)) lista.push({ codigo: ALMACEN_FABRICA, nombre: "Almacén Fábrica" });
  const orden = (c: string) => (c === primero ? 0 : c.toUpperCase().startsWith("ALM-") ? 1 : 2);
  return lista.sort((a, b) => orden(a.codigo) - orden(b.codigo) || a.codigo.localeCompare(b.codigo));
}

// ─── Obra vs almacén de una línea de pedido ─────────────────────────────────────
// Hasta 2026-08 la línea guardaba la OBRA en `almacen` (no se usaba la columna
// `obra` de la tabla) y el almacén real se decidía después, siempre el General.
// Hoy la línea trae obra Y almacén por separado; estas dos funciones leen las dos
// generaciones de pedidos sin que cada pantalla tenga que saberlo.

/** Obra de la línea (vacío si el pedido no es de obra). */
export function obraDeLinea(l: Pick<PedidoLinea, "obraCodigo" | "almacen">, p?: Pick<Pedido, "tipoSolicitud" | "obraCodigo">): string {
  if (l.obraCodigo) return l.obraCodigo;
  // Compat: pedido viejo de material → la obra venía en `almacen`.
  if (!p || p.tipoSolicitud === "material") return l.almacen || p?.obraCodigo || "";
  return "";
}

/** Destino que se le muestra a la gente: la OBRA si es material, el ALMACÉN si es
 *  repuesto o stock. */
export function destinoDeLinea(l: Pick<PedidoLinea, "obraCodigo" | "almacen">, p?: Pick<Pedido, "tipoSolicitud" | "obraCodigo">): string {
  if (p && p.tipoSolicitud !== "material") return l.almacen || p.obraCodigo || "";
  return obraDeLinea(l, p);
}

// ─── UNIDADES DE MEDIDA ─────────────────────────────────────────────────────────
// Un material se CONSUME en una unidad y se COMPRA en otra. El adhesivo M06-0009 se
// consume en gramos (unidad base) y se le compra al proveedor por ESTAÑÓN: 255.000
// gramos por estañón. La solicitud tiene que decir "1 EST", no "1 GR": el 21/08/2026
// salió una orden pidiendo 1 gramo con el precio del gramo, 255.000 veces abajo.
//
// El factor de cada unidad (`qtyPerUnitOfMeasure`) es cuántas unidades BASE trae, y
// la base es la de factor 1. Todo se convierte pasando por la base.

// ─── Código con la VARIANTE PEGADA ──────────────────────────────────────────────
// Los reportes de BC imprimen el artículo y su variante juntos ("M11-0066 -VAR 01"), y
// de ahí salieron tres plantillas que Bodega armó el 22/07/2026 (Ferretería, EPA,
// Lanco): 12 líneas con el código así. Una solicitud hecha desde esas plantillas nacía
// con un código que en BC NO EXISTE, y eso arrastraba todo lo demás: no se encontraba el
// artículo, así que la unidad caía al "UND" por defecto (cuando en BC es GAL o CUBETA),
// no había precio ("sin historial"), la variante quedaba en NULL y la línea no se podía
// lanzar a BC. Se ve en Proveeduría como una pintura en cubeta que dice UND y vale 0.
// Los dos formatos que aparecen en los datos: "M08-0123-VAR 01" y "M11-0081 -VAR 12".
export function separarVariantePegada(code: string): { code: string; variantCode?: string } {
  const t = (code ?? "").trim();
  const m = /^(.+?)\s*-VAR\s+([A-Za-z0-9._-]+)$/i.exec(t);
  if (!m) return { code: t };
  return { code: m[1].trim(), variantCode: m[2].trim() };
}

/** Unidad de un artículo tal como viene de BC (itemUnitsOfMeasure). */
export type UnidadItem = { code: string; factor: number };

// HRS está cargada en 3.508 de los 5.500 artículos de BC (una pintura "medida en
// horas"), casi siempre con factor 1 pero en el adhesivo con 4636,36 — el mismo que
// CUB. Es una carga masiva mal hecha: no se ofrece. Excepción: si es la unidad BASE
// del artículo (hay uno así), esconderla lo dejaría sin ninguna unidad.
const UNIDADES_BASURA = new Set(["HRS"]);

/** Unidades que se le OFRECEN a la persona para un artículo. Descarta las que no se
 *  pueden convertir (sin factor) y la basura de BC, y garantiza que la unidad base
 *  esté siempre (14 artículos no tienen ninguna fila cargada en BC). */
export function unidadesOfrecidas(unidades: UnidadItem[], base: string, tipo?: Articulo["tipo"]): UnidadItem[] {
  const b = (base ?? "").trim();
  // En un SERVICIO, HRS no es basura: es con lo que se contrata (S20-0001 tiene
  // DIA/HRS/UND). El filtro es para los materiales, donde una pintura "medida en
  // horas" es una carga masiva mal hecha.
  const esServicio = tipo === "servicio" || tipo === "no-inventario";
  const out = (unidades ?? [])
    .filter((u) => u.code && u.factor > 0)
    .filter((u) => esServicio || !UNIDADES_BASURA.has(u.code.toUpperCase()) || u.code.toUpperCase() === b.toUpperCase());
  if (b && !out.some((u) => u.code.toUpperCase() === b.toUpperCase())) out.unshift({ code: b, factor: 1 });
  return [...out].sort((a, c) => a.factor - c.factor || a.code.localeCompare(c.code));
}

/** Con qué unidad arranca una línea nueva: la de COMPRA del artículo si BC la tiene
 *  y es ofrecible; si no, la base. (En BC casi nadie mantiene la unidad de compra
 *  —1 artículo de 5.500—, así que en la práctica arranca en la base y la persona
 *  elige; por eso el selector muestra la equivalencia.) */
export function unidadPorDefecto(unidades: UnidadItem[], base: string, compra?: string, tipo?: Articulo["tipo"]): string {
  const ofrecidas = unidadesOfrecidas(unidades, base, tipo);
  const c = (compra ?? "").trim();
  if (c && ofrecidas.some((u) => u.code.toUpperCase() === c.toUpperCase())) return c;
  const b = (base ?? "").trim();
  if (b && ofrecidas.some((u) => u.code.toUpperCase() === b.toUpperCase())) return b;
  return ofrecidas[0]?.code ?? b;
}

/** Decimales que aguanta la base: dbo.PedidoCompraDet.quantitySolicitado y
 *  dbo.OrdenCompraDet.quantity son decimal(18,4). Redondear a más no sirve de nada,
 *  SQL lo trunca igual. */
export const DEC_CANTIDAD = 4;
export const redondearCantidad = (n: number) => Math.round(n * 10 ** DEC_CANTIDAD) / 10 ** DEC_CANTIDAD;

/** La MISMA cantidad expresada en otra unidad: 255.000 GR son 1 EST.
 *  Devuelve null si falta un factor — nunca se adivina — y ya viene redondeada a lo
 *  que la base puede guardar. */
export function cantidadEntreUnidades(cantidad: number, factorDesde: number, factorHasta: number): number | null {
  const q = Number(cantidad), fd = Number(factorDesde), fh = Number(factorHasta);
  if (!Number.isFinite(q)) return null;
  if (!(fd > 0) || !(fh > 0)) return null;
  return redondearCantidad((q * fd) / fh);
}

/** ¿La conversión SIGUE significando lo mismo con los 4 decimales que guarda la base?
 *  100 GR pasados a estañones dan 0,0004 EST, que al volver son 102 GR: la orden le
 *  pediría al proveedor un 2% más de lo que se pidió, con cara de correcta. Redondear
 *  no es gratis cuando el factor es 255.000, así que se comprueba la ida y vuelta. */
export function conversionFiel(cantidad: number, factorDesde: number, factorHasta: number, toleranciaPct = 0.5): boolean {
  const ida = cantidadEntreUnidades(cantidad, factorDesde, factorHasta);
  if (ida == null) return false;
  if (cantidad > 0 && ida === 0) return false;                 // se perdería la línea
  const vuelta = cantidadEntreUnidades(ida, factorHasta, factorDesde);
  if (vuelta == null) return false;
  if (cantidad === 0) return true;
  return Math.abs(vuelta - cantidad) / Math.abs(cantidad) * 100 <= toleranciaPct;
}

/** El precio va al revés que la cantidad: ¢1,74 el gramo son ¢443.700 el estañón. */
export function precioEntreUnidades(precio: number, factorDesde: number, factorHasta: number): number | null {
  const p = Number(precio), fd = Number(factorDesde), fh = Number(factorHasta);
  if (!Number.isFinite(p) || p < 0) return null;
  if (!(fd > 0) || !(fh > 0)) return null;
  return (p / fd) * fh;
}

/** Pasa un precio de la unidad `desde` a la unidad `hasta` con las unidades del
 *  artículo. Devuelve **null** si no se puede saber el factor: más vale no proponer
 *  precio que proponer uno equivocado — el error del 21/08 fue exactamente un precio
 *  correcto en la unidad equivocada (¢1,74, que era por gramo, en una línea de
 *  estañones). Si las dos unidades son la misma, devuelve el precio tal cual, así el
 *  99% del catálogo (una sola unidad) no cambia en nada. */
export function precioEnUnidad(precio: number, desde: string, hasta: string, unidades: UnidadItem[]): number | null {
  const d = (desde ?? "").trim(), h = (hasta ?? "").trim();
  if (!Number.isFinite(precio) || precio <= 0) return null;
  if (!d || !h) return null;
  if (d.toUpperCase() === h.toUpperCase()) return precio;
  const fd = unidades.find((u) => u.code.toUpperCase() === d.toUpperCase())?.factor;
  const fh = unidades.find((u) => u.code.toUpperCase() === h.toUpperCase())?.factor;
  if (!(fd && fd > 0) || !(fh && fh > 0)) return null;
  return precioEntreUnidades(precio, fd, fh);
}

/** "1 EST = 255 000 GR" — nadie sabe cuánto trae un estañón hasta que se lo dicen. */
export function equivalenciaUnidad(u: UnidadItem | undefined, base: string): string {
  if (!u || !(u.factor > 0) || u.factor === 1) return "";
  const b = (base ?? "").trim();
  if (!b || u.code.toUpperCase() === b.toUpperCase()) return "";
  return `1 ${u.code} = ${num.format(u.factor)} ${b}`;
}

// Etiqueta del TIPO de artículo de BC para los buscadores. Los buscadores ofrecen el
// catálogo COMPLETO (inventario, servicio y no inventariable): el inventario es el
// caso normal y no lleva etiqueta; los otros dos sí, porque en BC no llevan almacén.
export function etiquetaTipoArticulo(tipo?: Articulo["tipo"]): string {
  return tipo === "servicio" ? "Servicio" : tipo === "no-inventario" ? "No inventariable" : "";
}

/** Etiqueta de un artículo en los buscadores: "S20-0006 — SERVICIO DE TRANSPORTE · Servicio". */
export function etiquetaArticulo(a: { code: string; descripcion: string; tipo?: Articulo["tipo"] }): string {
  const t = etiquetaTipoArticulo(a.tipo);
  return `${a.code} — ${a.descripcion}${t ? ` · ${t}` : ""}`;
}

// ─── Quién ve QUÉ dentro de Órdenes de Compra ────────────────────────────────
// El scope de las listas es por USUARIO, no por rol: cada uno ve sus solicitudes y
// —si solo recibe lo suyo— las órdenes que salieron de ellas.
//
// Esto ya NO es solo cosmética de cliente: desde 2026-09-25 el servidor recorta con
// estas MISMAS funciones antes de responder (ver lib/compras/scope.ts y el `alcance`
// de lib/compras/guard.ts), así que a quien solo pide material el bootstrap le llega
// con lo suyo y nada más. Se reusan a propósito: si el servidor recortara con una
// regla y la pantalla filtrara con otra, la diferencia se vería como datos que faltan.
// Al tocarlas, acordate de que corren en los dos lados.
export type Sesion = { username?: string; nombre?: string; modules?: string[]; roleNames?: string[]; nivelAdmin?: number } | null;

/** Qué parte de Órdenes de Compra le toca a esta persona.
 *
 *  · `todo`            — Aprobación, Ingeniería, Proveeduría y quien recibe.
 *  · `mis-solicitudes` — solo pide material: el rol Bodega sin recepción, o sea
 *    Administración·Digitación y Administración·Locales.
 *
 *  Vive acá y no en el guard porque la usan los DOS lados: el servidor para
 *  recortar lo que responde y la pantalla para no pedir lo que igual le van a
 *  negar (ej. la sincronización con BC, que es de Proveeduría). */
export type AlcanceCompras = "todo" | "mis-solicitudes";

/**
 * OJO con Recepción: entra en `todo` a propósito. Acotarla a "las órdenes de mis
 * solicitudes" ya se probó y falló en las dos direcciones (01/09/2026) — ver el
 * comentario de `ordenesDelAlcance` más abajo.
 *
 * Sin rol de Producción (`modules` undefined) también es `todo`: para entrar a
 * Compras tuvo que pasar el nivel 4, o sea que ya veía todo.
 */
export function alcanceDeModulos(modules: string[] | undefined): AlcanceCompras {
  if (!modules) return 'todo';
  if (modules.includes('admin') || modules.includes('ingenieria')) return 'todo';
  if (modules.includes('recepcion')) return 'todo';
  return 'mis-solicitudes';
}

/** ¿Esta persona trabaja con las ÓRDENES, o solo con sus solicitudes? */
export function trabajaConOrdenes(me: Sesion): boolean {
  return alcanceDeModulos(me?.modules) === 'todo';
}

/** Super Admin ve TODO, no solo lo suyo. Se decide por el módulo 'admin' (que solo
 *  sale del rol comodín); quien no tiene rol de Producción conserva el criterio
 *  viejo por nivel, para no quitarle de golpe lo que ya veía. */
export function veTodoEnCompras(me: Sesion): boolean {
  if (!me) return false;
  return me.modules?.length ? me.modules.includes('admin') : (me.nivelAdmin ?? 0) >= 4;
}

/** Un INGENIERO DE OBRA dentro de Órdenes de Compra: entra por el módulo 'ingenieria'
 *  pero NO es Super Admin ('admin'). En las pantallas de Compras tiene que ver SOLO lo
 *  suyo —sus solicitudes y las órdenes que salieron de ellas—, nunca lo de los demás
 *  ingenieros (decisión 2026-10-07). Proveeduría y Aprobación son Super Admin y siguen
 *  viendo todo; Bodega/Fábrica llevan 'recepcion', no 'ingenieria'. Sin rol de
 *  Producción (`modules` ausente) NO aplica: ese cae al criterio viejo por nivel. */
export function ingenieroVeSoloLoSuyo(me: Sesion): boolean {
  const m = me?.modules;
  if (!m?.length) return false;
  return m.includes('ingenieria') && !m.includes('admin');
}

/** Almacenes en los que recibe este usuario, o `null` si recibe TODO lo que llega.
 *  Fábrica de Maderas es un satélite: recibe lo que entra a SUS bodegas. Bodega (la
 *  bodega central), Ingeniería y Super Admin reciben TODO — si no, el material de los
 *  ingenieros no lo podría recibir nadie. */
export function almacenesDeRecepcion(me: Sesion): string[] | null {
  const m = me?.modules ?? [];
  if (m.includes('ingenieria') || m.includes('admin')) return null;
  return almacenesQueRecibe(me?.roleNames);
}

/** Almacén al que pide esta persona por ser de una fábrica (ALM-FAB), o `null`.
 *  Mismo corte que la recepción: Ingeniería y Super Admin no son "de fábrica". */
export function almacenDeFabricaDe(me: Sesion): string | null {
  const m = me?.modules ?? [];
  if (m.includes('ingenieria') || m.includes('admin')) return null;
  return almacenQuePide(me?.roleNames);
}

/** ¿Este pedido lo creó el usuario de la sesión? `creadoPorId` es el id estable
 *  (username); `solicitante` calza por nombre para los pedidos históricos. */
export function pedidoEsDelUsuario(p: Pick<Pedido, "creadoPorId" | "solicitante">, me: Sesion): boolean {
  if (!me) return false;
  return (!!me.username && p.creadoPorId === me.username) || (!!me.nombre && p.solicitante === me.nombre);
}

/** Órdenes que salieron de los pedidos de este usuario. El enlace pedido↔orden vive
 *  a nivel de LÍNEA (`pedidoLineaId`); `pedidoNumero` se usa de respaldo. */
export function ordenesDeMisPedidos(ordenes: Orden[], pedidos: Pedido[], me: Sesion): Orden[] {
  const lineasMias = new Set<string>();
  const numerosMios = new Set<string>();
  for (const p of pedidos) {
    if (!pedidoEsDelUsuario(p, me)) continue;
    numerosMios.add(p.numero);
    for (const l of p.lineas) lineasMias.add(l.id);
  }
  if (!lineasMias.size && !numerosMios.size) return [];
  return ordenes.filter((o) => o.lineas.some((l) =>
    (l.pedidoLineaId && lineasMias.has(l.pedidoLineaId)) || (l.pedidoNumero && numerosMios.has(l.pedidoNumero)),
  ));
}

/** ¿Esta orden trae material de la fábrica? Cuenta el ALMACÉN de la línea Y TAMBIÉN
 *  la OBRA: el código de la fábrica se usa de las dos formas —F-MAD-NUE es a la vez
 *  una bodega de BC y una "obra"— y hay material pedido PARA la fábrica que entra al
 *  Almacén General, así que la orden queda en ALM-GRAL y mirando solo el almacén no
 *  aparecía (CP-005229, de PED-000049, ya facturada; al 01/09/2026 es el único caso,
 *  y el diagnóstico de scripts/ lo vigila). */
function ordenEsDeLaFabrica(o: Orden, codigos: Set<string>): boolean {
  const es = (v?: string) => codigos.has((v ?? "").trim().toUpperCase());
  return o.lineas.some((l) => es(l.almacen) || es(l.obra));
}

/** Qué subconjunto de órdenes está viendo la persona en las pantallas de recepción. */
export type AlcanceRecepcion = "todas" | "fabrica" | "mias";

/**
 * Órdenes de una vista de recepción, según el alcance elegido.
 *
 * Historia corta de por qué esto es una ELECCIÓN y no una regla fija (01/09/2026):
 * la Fábrica de Maderas estaba encerrada en "las órdenes de mis solicitudes", y ese
 * criterio falla en las dos direcciones — en la fábrica piden varias personas
 * (alessandra, bryana, anabg) y además hay compra directa, así que se le escondían
 * 12 órdenes con material suyo; y la misma persona digita solicitudes de OTRAS
 * fábricas, así que se le mostraban 12 que no recibe. Acotar por bodega arregla las
 * dos, pero tampoco alcanza: "me llegan facturas que tengo que registrar que no me
 * salen", así que lo que pidieron ella y Bryan fue poder ver TODAS. De ahí el
 * selector: `todas` por defecto, y `fabrica` / `mias` para acotar cuando conviene.
 */
export function ordenesDelAlcance(ordenes: Orden[], pedidos: Pedido[], me: Sesion, alcance: AlcanceRecepcion): Orden[] {
  if (alcance === "mias") return ordenesDeMisPedidos(ordenes, pedidos, me);
  const almacenes = almacenesDeRecepcion(me);
  if (alcance === "fabrica" && almacenes) {
    const codigos = new Set(almacenes.map((a) => a.trim().toUpperCase()));
    return ordenes.filter((o) => ordenEsDeLaFabrica(o, codigos));
  }
  return ordenes;
}

/**
 * Enter/↓ salta a la SIGUIENTE cantidad, Shift+Enter/↑ a la anterior — pedido de los
 * usuarios: "cuando estoy usando una plantilla que pueda bajar a la siguiente línea
 * con un enter, es más rápido cuando pongo cantidades" (24/08/2026).
 * Los campos se ubican por `data-cant` en el orden en que están en la pantalla, así
 * funciona igual con las líneas repartidas en varias tarjetas de obra.
 * Al llegar al final, Enter cierra el teclado en vez de dar la vuelta (evita pisar
 * la primera cantidad sin querer).
 */
export function saltarCantidad(e: React.KeyboardEvent<HTMLInputElement>) {
  const baja = e.key === "Enter" || e.key === "ArrowDown";
  const sube = e.key === "ArrowUp" || (e.key === "Enter" && e.shiftKey);
  if (!baja && !sube) return;
  e.preventDefault();
  const campos = Array.from(document.querySelectorAll<HTMLInputElement>("input[data-cant]"));
  const i = campos.indexOf(e.currentTarget);
  if (i === -1) return;
  const destino = campos[i + (sube ? -1 : 1)];
  if (!destino) { e.currentTarget.blur(); return; }
  destino.focus();
  destino.select();
}

export function tipoSolicitudBadge(t: TipoSolicitud): { label: string; tone: string } {
  return t === "repuesto" ? { label: "Repuesto", tone: "yellow" }
    : t === "stock" ? { label: "Stock", tone: "gray" }
    : t === "subcontrato" ? { label: "Subcontrato", tone: "ink" }
    : t === "activo" ? { label: "Activo fijo", tone: "ink" }
    : { label: "Material", tone: "green" };
}

// ─── Subcontratos ───────────────────────────────────────────────────────────────
// Un subcontrato NO pasa por Proveeduría: el ingeniero arma la solicitud Y su orden
// de compra (proveedor, líneas con monto global, proyecto + tarea) de una sola vez, y
// esa orden nace "pendiente de aprobación". Al aprobarla se crea el pedido de compra
// en BC como cualquier otra, y bodega recibe la factura al terminar el servicio.
// Cada línea va a BC como CANTIDAD 1 × el monto: el servicio se factura completo, no
// por avances, así que no hay que recibir fracciones.
export function esSubcontrato(p: Pick<Pedido, "tipoSolicitud">): boolean {
  return p.tipoSolicitud === "subcontrato";
}

/** Monto de una línea de subcontrato: vive en la ORDEN (precioUnitario), no en la
 *  línea de pedido — la tabla del pedido no tiene precio, y el subcontrato siempre
 *  nace con su orden. Devuelve 0 si todavía no hay orden ligada. */
export function montoDeLineaSubcontrato(ordenes: Orden[], pedidoLineaId: string): number {
  for (const o of ordenes) {
    for (const l of o.lineas) {
      if (l.pedidoLineaId === pedidoLineaId) return (l.precioUnitario || 0) * (l.cantidad || 1);
    }
  }
  return 0;
}

// Consumo inmediato: el pedido cuyo material se consume de una vez contra el proyecto
// + la tarea, en vez de entrar al inventario de un almacén. NO es un tipo de solicitud
// aparte: es un tag del pedido, y vive en la TAREA de sus líneas (obra + actividad si
// es material; MAQ + CMAQ si es un repuesto para una máquina).
export function esConsumoInmediato(p: Pedido): boolean {
  return p.lineas.some((l) => esLineaConsumoDirecto(l, p));
}

/** Almacén al que va un repuesto pedido a inventario (tag ALM): no tiene máquina, el
 *  destino es la bodega. Los repuestos de consumo directo sí traen máquina. */
function almacenDeRepuesto(p: Pick<Pedido, "lineas">): string {
  return p.lineas.find((l) => !!l.almacen)?.almacen ?? "";
}

export function destinoLabel(p: Pedido): string {
  if (p.tipoSolicitud === "repuesto") {
    return p.maquinaNombre ?? p.maquinaNo ?? almacenDeRepuesto(p) ?? "Máquina";
  }
  return `${p.obraNombre ?? p.obraCodigo ?? "Obra"}`;
}

// Código del destino (obra o máquina) — para mostrar el CÓDIGO de obra (VN-K.21),
// no la descripción del proyecto. Un repuesto a inventario no tiene máquina: se
// muestra su almacén.
export function destinoCodigo(p: Pedido): string {
  if (p.tipoSolicitud === "repuesto") return p.maquinaNo || almacenDeRepuesto(p) || "—";
  return p.obraCodigo ?? "—";
}

// Nombres de obra "vacíos" que no le dicen nada a Proveeduría (vienen así de BC).
function esNombreObraVacio(s?: string): boolean {
  const t = (s ?? "").trim().toLowerCase();
  return !t || t === "por definir" || t === "sin definir" || t === "n/d";
}

// Texto ÚTIL para que Proveeduría identifique una solicitud. El modelo/nombre de
// obra suele venir "POR DEFINIR" y el código de máquina (MAQ-0012) no dice nada,
// así que se prioriza el COMENTARIO del solicitante y, en repuestos, el NOMBRE de
// la máquina. `principal` es el texto fuerte; `secundaria` el dato de apoyo.
export function solicitudResumen(p: Pedido): { principal: string; secundaria?: string } {
  const comentario = p.notas?.trim() || undefined;
  if (p.tipoSolicitud === "repuesto") {
    const maquina = p.maquinaNombre?.trim() || undefined;
    if (maquina) return { principal: maquina, secundaria: comentario };
    if (comentario) return { principal: comentario };
    return { principal: p.maquinaNo || "Repuesto" };
  }
  const obra = (!esNombreObraVacio(p.obraNombre) ? p.obraNombre?.trim() : undefined) || p.obraCodigo || undefined;
  if (comentario) return { principal: comentario, secundaria: obra };
  return { principal: obra || "Material" };
}

export const CRC = new Intl.NumberFormat("es-CR", {
  style: "currency",
  currency: "CRC",
  minimumFractionDigits: 2,
});

export const num = new Intl.NumberFormat("es-CR", { maximumFractionDigits: 2 });

export function money(amount: number, currencyCode?: string): string {
  const cur = (currencyCode ?? "").trim() || "CRC";
  // Intl exige un código ISO de TRES LETRAS: con cualquier otra cosa lanza RangeError y
  // se cae el render de toda la pantalla. Y en BC hay monedas cargadas como "EURO" y
  // "COLONES" — el total que devuelve /api/compras/bc/orden-totales sale de ahí sin
  // validar, y esa llamada solo existe en el DETALLE de la orden. Con un código así se
  // formatea el número y se pone el código al lado, que es honesto y no revienta.
  if (!/^[A-Za-z]{3}$/.test(cur)) return `${num.format(amount || 0)} ${cur}`;
  return new Intl.NumberFormat("es-CR", { style: "currency", currency: cur, minimumFractionDigits: 2 }).format(amount || 0);
}

export function formatDate(iso: string): string {
  if (!iso) return "—";
  // Fechas "solo día" (YYYY-MM-DD) se formatean directo, SIN convertir zona horaria:
  // new Date("2026-07-21") se parsea como UTC medianoche y en CR (UTC−6) mostraba el
  // día anterior (20/07). Acá tomamos los dígitos tal cual → dd/mm/aaaa.
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d = new Date(iso);
  return isNaN(+d) ? "—" : d.toLocaleDateString("es-CR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

// Fecha de HOY en local (no UTC): new Date().toISOString() daba la fecha UTC, que en
// la tarde de CR ya es el día siguiente. Construimos la fecha local para que el
// default coincida con el día real.
export function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function nowISO(): string {
  return new Date().toISOString();
}

export function formatDateTime(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("es-CR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

// Fecha compacta "8 Agosto" (día + mes) para la lista de solicitudes. El detalle
// completo (dd/mm/aaaa) queda en el tooltip. Igual que formatDate, toma los dígitos
// del ISO "solo día" sin convertir zona horaria (evita el corrimiento en CR).
export function formatDiaMes(iso: string): string {
  if (!iso) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(iso);
  if (isNaN(+d)) return "—";
  const mes = d.toLocaleDateString("es-CR", { month: "long" });
  return `${d.getDate()} ${mes.charAt(0).toUpperCase()}${mes.slice(1)}`;
}

// Número de solicitud "corto" para la UI: solo los últimos 4 dígitos (PED-000025 →
// "0025"). En SQL se guarda el número completo; esto es puramente visual. El
// número completo va en el tooltip.
export function pedidoNumeroCorto(numero: string): string {
  const dig = (numero || "").replace(/\D/g, "");
  return dig ? dig.slice(-4).padStart(4, "0") : (numero || "—");
}

// Iniciales de una persona para el avatar (una o dos letras). "Laura Jiménez" → "LJ".
export function iniciales(nombre: string): string {
  const parts = (nombre || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "—";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const PERSONA_POR_ROL: Record<string, string> = {
  ingenieria: "Laura Jiménez",
  proveeduria: "Angie",
  aprobacion: "Luis Roberto",
  facturacion: "Kattya",
};

export const ROL_LABEL: Record<string, string> = {
  ingenieria: "Ingeniería",
  proveeduria: "Proveeduría",
  aprobacion: "Aprobación",
  facturacion: "Bodega",
};

// ---- solicitud ARCHIVADA (cerrada por Proveeduría) ----
// Proveeduría "cierra" una solicitud cuando lo que le falta ya NO se va a comprar.
// En la base compartida eso son tres cosas y solo tres: idEstado "Cerrado", el motivo
// al frente de notaCreador ("⛔ Cerrada: …") y un Movimiento tipoMovimiento "cerrado".
// En dbo.PedidoCompraDet NO se marca nada a propósito: el updatePedido de este repo
// borra y reinserta justo las líneas con 0 ordenado, así que una marca por línea se
// borraría sola. Por eso la baja se DERIVA de lo que sí sobrevive: el pedido está
// cerrado y a la línea le quedaba saldo sin ordenar.
export function pedidoArchivado(p: Pedido): boolean {
  return p.estado === "cerrado";
}

// Motivo del archivado, del comentario del pedido: la app de Proveeduría antepone un
// tramo "⛔ Cerrada: <motivo>" a notaCreador (los tramos van separados por " · ").
// Análogo a motivoDevolucion.
export function motivoArchivado(p: Pedido): string | undefined {
  const m = /⛔?\s*cerrada:\s*([^·]+)/i.exec(p.notas ?? "");
  return m ? m[1].trim() : undefined;
}

/** Cuánto de esta línea se DIO DE BAJA: lo que nunca llegó a una orden en una
 *  solicitud archivada. Ese material ya no se compra ni va a llegar. */
export function pedidoLineaDadaDeBaja(l: PedidoLinea, p: Pedido): number {
  if (!pedidoArchivado(p)) return 0;
  return Math.max(0, l.cantidad - l.cantidadOrdenada);
}

// ---- líneas de pedido ----
// Saldo por ORDENAR de una línea. En una solicitud archivada es 0: el saldo que no
// alcanzó a entrar en una orden se dio de baja (ver pedidoLineaDadaDeBaja), así que
// Proveeduría ya no lo compra. El pedido va como parámetro porque el cierre vive en
// él, no en la línea.
export function pedidoLineaPendiente(l: PedidoLinea, p: Pedido): number {
  if (pedidoArchivado(p)) return 0;
  return Math.max(0, l.cantidad - l.cantidadOrdenada);
}

// % de la solicitud que Proveeduría ya convirtió en órdenes de compra
// (cantidadOrdenada / cantidad). Es el avance de COMPRA, distinto del de entrega.
export function pedidoOrdenadoPct(p: Pedido): number {
  const total = p.lineas.reduce((s, l) => s + l.cantidad, 0);
  if (total === 0) return 0;
  const ord = p.lineas.reduce((s, l) => s + Math.min(l.cantidadOrdenada, l.cantidad), 0);
  return Math.round(Math.min(100, (ord / total) * 100));
}

// Cuánto de una línea de pedido ya LLEGÓ (recibido en bodega), rastreando las
// órdenes en las que entró esa línea (enlace N:M por OrdenLinea.pedidoLineaId).
export function recibidoDeLineaPedido(ordenes: Orden[], pedidoLineaId: string): number {
  let total = 0;
  for (const o of ordenes) {
    for (const l of o.lineas) {
      if (l.pedidoLineaId === pedidoLineaId) total += l.cantidadRecibida;
    }
  }
  return total;
}

/** Cuánto falta por LLEGAR de una línea de solicitud, contra lo que ya se recibió.
 *  Normalmente es todo lo que se pidió y todavía no llegó. En una solicitud archivada
 *  el tope es lo ORDENADO, no lo solicitado: cerrar la solicitud no cancela las
 *  órdenes que ya salieron (si le ordenaron 10 y recibió 4, esas 6 sí vienen), pero
 *  lo que nunca se ordenó está dado de baja y no es "por recibir" — antes se quedaba
 *  en rojo para siempre. Lo solicitado NO se toca: es lo que el ingeniero pidió. */
export function pedidoLineaPorRecibir(l: PedidoLinea, p: Pedido, recibido: number): number {
  const enCamino = pedidoArchivado(p) ? l.cantidadOrdenada : l.cantidad;
  return Math.max(0, enCamino - recibido);
}

// ---- líneas de orden ----
export function ordenLineaPendiente(l: OrdenLinea): number {
  return Math.max(0, l.cantidad - l.cantidadRecibida);
}

export function ordenLineaCompleta(l: OrdenLinea): boolean {
  // Los cargos (flete) no se reciben: cuentan como completos para no bloquear el cierre.
  if (l.tipo === "cargo") return true;
  return l.cantidadRecibida >= l.cantidad - 1e-9;
}

// Último precio usado para un artículo con un proveedor (para detectar aumentos)
// Devuelve el precio CON SU UNIDAD Y SU MONEDA: un precio suelto no se puede comparar
// ni copiar a otra línea. ¢0,77 el gramo no es ¢0,77 el estañón (255.000x), y $969,91
// no es ¢969,91 (~500x). Los dos errores son de órdenes de magnitud.
export function ultimoPrecioProveedor(ordenes: Orden[], articuloId: string, proveedorId: string): { precio: number; unidad: string; moneda: string } | null {
  const cand = ordenes
    .filter((o) => o.proveedorId === proveedorId)
    .flatMap((o) => o.lineas.filter((l) => l.articuloId === articuloId).map((l) => ({ fecha: o.fecha, precio: l.precioUnitario, unidad: l.unidad ?? "", moneda: o.currencyCode ?? "" })))
    .sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
  return cand.length ? { precio: cand[0].precio, unidad: cand[0].unidad, moneda: cand[0].moneda } : null;
}

/** ¿Son la misma moneda? En la app "" y "CRC" son las dos el colón. */
export function mismaMoneda(a?: string, b?: string): boolean {
  const n = (m?: string) => ((m ?? "").trim().toUpperCase() || "CRC");
  return n(a) === n(b);
}

export function ordenLineaImporte(l: OrdenLinea): number {
  return l.cantidad * l.precioUnitario * (1 - (l.descuentoPct ?? 0) / 100);
}

export function ordenSubtotal(o: Orden): number {
  return o.lineas.reduce((s, l) => s + ordenLineaImporte(l), 0);
}

// Total de la orden CON IVA — el mismo número que ve Proveeduría en el detalle:
// importe neto de cada línea + 13% (o el % de la línea) SOLO sobre los artículos;
// los cargos (flete) van sin IVA. Fuente única para que Aprobación y el detalle
// muestren SIEMPRE el mismo total (antes Aprobación sumaba sin IVA y no cuadraba).
export function ordenTotalConIva(o: Orden): number {
  return o.lineas.reduce(
    (s, l) => s + ordenLineaImporte(l) * (l.tipo === "articulo" ? 1 + (l.ivaPct ?? 0) / 100 : 1),
    0,
  );
}

export function ordenRecibidoPct(o: Orden): number {
  // Solo cuentan los artículos: los cargos (flete) no se reciben.
  const arts = o.lineas.filter((l) => l.tipo === "articulo");
  const total = arts.reduce((s, l) => s + l.cantidad, 0);
  if (total === 0) return 0;
  // Acotado por línea y al 100, igual que `pedidoOrdenadoPct` acá arriba. La
  // pantalla de recibir de ESTE app no deja pasarse de lo pendiente (ver el
  // `max={pend}` y el "No podés recibir más de lo pendiente"), pero
  // dbo.OrdenCompraDet la escriben también la app de proveeduría (otro repo,
  // mismas tablas) y la recepción desde BC, que acumulan sin tope. Sin acotar,
  // una línea recibida de más daba "Parcial · 110 %", que no quiere decir nada;
  // y de paso tapaba a otra línea que venía corta. El anillo (QtyRing) ya lo
  // acotaba por su lado.
  const rec = arts.reduce((s, l) => s + Math.min(l.cantidadRecibida, l.cantidad), 0);
  return Math.round(Math.min(100, (rec / total) * 100));
}

// Cantidades para los anillos/barras de progreso (mismo criterio que el %: los
// cargos —flete— no se reciben, así que no cuentan).
export function ordenAvance(o: Orden): { recibida: number; total: number } {
  const arts = o.lineas.filter((l) => l.tipo === "articulo");
  return {
    recibida: arts.reduce((s, l) => s + l.cantidadRecibida, 0),
    total: arts.reduce((s, l) => s + l.cantidad, 0),
  };
}

// Código del artículo PELADO: lo guardado puede traer la variante pegada
// ("M14-0018 NEGRO") y lo que Bodega compara contra la factura es el código.
export function codigoDeItem(itemNo: string | undefined): string {
  return (itemNo ?? "").trim().split(/\s+/)[0] ?? "";
}

export function ordenEstaCompleta(o: Orden): boolean {
  return o.lineas.length > 0 && o.lineas.every(ordenLineaCompleta);
}

export function ordenEsParcial(o: Orden): boolean {
  const algo = o.lineas.some((l) => l.cantidadRecibida > 0);
  return algo && !ordenEstaCompleta(o);
}

// Números de solicitud (PED-…) reales que originaron la orden. Las líneas
// agregadas a mano llevan pedidoNumero "Manual" y no cuentan como solicitud.
export function ordenPedidos(o: Orden): string[] {
  return [...new Set(o.lineas.filter((l) => l.pedidoNumero && l.pedidoNumero !== "Manual").map((l) => l.pedidoNumero!))];
}

// Máquinas destino de una orden de repuestos. La orden no guarda la máquina; se deriva
// de los pedidos origen (un pedido de repuesto sí lleva maquinaNombre).
export function ordenMaquinas(o: Orden, pedidos: Pedido[]): string[] {
  const nums = new Set(o.lineas.map((l) => l.pedidoNumero).filter(Boolean));
  const out = new Set<string>();
  for (const p of pedidos) if (nums.has(p.numero) && p.maquinaNombre) out.add(p.maquinaNombre);
  return [...out];
}

// Devoluciones pendientes para un rol (misma lógica que DevolucionesView): solicitudes
// devueltas (pedido "devuelto" o con líneas puntuales devueltas) + órdenes rechazadas
// por Aprobación ("rechazado").
export function devolucionesCount(role: Role, pedidos: Pedido[], ordenes: Orden[], me?: Sesion): number {
  // El badge tiene que contar lo MISMO que muestra la bandeja: al ingeniero solo sus
  // solicitudes devueltas (si no, decía "2" y adentro veía una o ninguna).
  const mias = (p: Pedido) => role !== "ingenieria" || veTodoEnCompras(me ?? null) || pedidoEsDelUsuario(p, me ?? null);
  const solic = (role === "ingenieria" || role === "proveeduria") ? pedidos.filter((p) => pedidoTieneDevolucion(p) && mias(p)).length : 0;
  const ords = (role === "proveeduria" || role === "aprobacion" || role === "facturacion") ? ordenes.filter((o) => o.estado === "rechazado").length : 0;
  return solic + ords;
}

// Un pedido tiene algo que devolver al ingeniero si el pedido ENTERO está devuelto
// (flujo viejo) o si Proveeduría devolvió solo alguna(s) línea(s) puntual(es) (el
// resto del pedido sigue su curso normal, así que su estado no cambia).
export function pedidoTieneDevolucion(p: Pedido): boolean {
  return p.estado === "devuelto" || p.lineas.some((l) => l.devuelta);
}

// Orden "directa" = compra armada sin partir de una solicitud (ninguna línea
// proviene de un pedido real). Las órdenes que nacen de solicitudes tienen al
// menos una línea con su PED-… de origen.
export function ordenEsDirecta(o: Orden): boolean {
  return ordenPedidos(o).length === 0;
}

// ---- badges ----
export function pedidoBadge(estado: Pedido["estado"]): { label: string; tone: string } {
  switch (estado) {
    case "borrador": return { label: "Borrador", tone: "gray" };
    case "aprobado": return { label: "En proveeduría", tone: "green" };
    case "en_orden": return { label: "En orden", tone: "yellow" };
    // "cerrado" en SQL = la solicitud se ARCHIVÓ: lo que faltaba por ordenar ya no se
    // compra. Se rotula igual que en OrdenesCompra (femenino: la solicitud) para que
    // las dos apps le digan lo mismo al usuario.
    case "cerrado": return { label: "Archivada", tone: "gray" };
    case "devuelto": return { label: "Devuelto", tone: "red" };
  }
  // Mismo default que ordenBadge, por la misma razón: sin él, un estado fuera del union
  // devuelve undefined y el `.label`/`.tone` de quien llama tira TypeError — se caen la
  // lista de Ingeniería, su detalle, la matriz y las solicitudes de Proveeduría. Hoy no hay
  // filas así en SBX ni en PRO, pero PedidoCompra.idEstado no tiene FK ni CHECK y
  // codigoDeId() deja pasar crudo cualquier nombre nuevo de dbo.Estado del módulo Compras.
  return { label: String(estado ?? "—"), tone: "gray" };
}

// Estado de COMPRA de una solicitud, tal como lo ve Proveeduría (derivado del
// avance de órdenes, no del ciclo de vida borrador/aprobado del pedido).
export function pedidoCompraBadge(p: Pedido): { label: string; tone: string } {
  const pct = pedidoOrdenadoPct(p);
  if (pct >= 100) return { label: "100% comprado", tone: "green" };
  if (pct > 0) return { label: "Parcialmente comprado", tone: "yellow" };
  return { label: "Pendiente de comprar", tone: "gray" };
}

// ---- progreso de una solicitud (pipeline de 5 pasos) ----
// Pedido → Proveeduría → Orden → Aprobado → Facturado. Mapea el ciclo de vida
// real (estado del pedido + estado de las órdenes ligadas + recepción) a un paso
// 1..5 para el mini-stepper de "Mis solicitudes".
export interface PedidoProgresoPaso { label: string; tip: string; done: boolean; current: boolean; }
export interface PedidoProgreso {
  nivel: number;        // paso alcanzado (1..5)
  total: number;        // 5
  devuelto: boolean;    // volvió a Ingeniería (estado devuelto)
  // Proveeduría la archivó: lo que faltaba por ordenar ya no se compra. Es un TERCER
  // desenlace, ni "completada" ni "devuelta": el flujo no siguió, se dio de baja.
  archivado: boolean;
  completado: boolean;  // terminó TODO el flujo (los 5 pasos con ✓)
  motivo?: string;      // motivo de la devolución o del archivado
  actualLabel: string;  // nombre del paso actual
  pasos: PedidoProgresoPaso[];
}

// Extrae el motivo de una devolución del comentario del pedido. Al devolver, el
// store guarda notas como "↩ Devuelto: <motivo> · <resto>".
export function motivoDevolucion(p: Pedido): string | undefined {
  const m = /devuelto:\s*([^·]+)/i.exec(p.notas ?? "");
  return m ? m[1].trim() : undefined;
}

// Quién devolvió la solicitud (y de qué área), leído de la bitácora: el último
// movimiento "devuelto" del pedido guarda usuario + rol. Sirve para el detalle
// "Devuelta por … · Proveeduría" en el stepper.
export interface DevolucionInfo { por?: string; rolLabel?: string; fecha?: string; }
export function devolucionInfo(p: Pedido, movimientos: Movimiento[]): DevolucionInfo | undefined {
  if (p.estado !== "devuelto") return undefined;
  const m = movimientos
    .filter((x) => x.entidad === "pedido" && x.idEntidad === p.id && x.tipoMovimiento === "devuelto")
    .sort((a, b) => (a.fecha < b.fecha ? 1 : -1))[0];
  if (!m) return undefined;
  return { por: m.usuario, rolLabel: m.rol ? ROL_LABEL[m.rol] : undefined, fecha: m.fecha };
}

const PASOS_SOLICITUD: { label: string; tip: string }[] = [
  { label: "Pedido", tip: "Solicitud creada" },
  { label: "Proveeduría", tip: "En Proveeduría" },
  { label: "Orden", tip: "En orden de compra" },
  // Sale del ESTADO de la orden (lanzada), no de quién la firmó: también llega acá la
  // que Proveeduría lanzó sin aprobación (menor a ₡210 000 u Holcim).
  { label: "Aprobado", tip: "Orden lanzada en Business Central (aprobada, o sin aprobación si no la necesitaba)" },
  { label: "Facturado", tip: "Recibido y facturado" },
];

// Órdenes que incluyen al menos una línea de este pedido (enlace N:M por
// OrdenLinea.pedidoLineaId).
export function ordenesDePedido(ordenes: Orden[], p: Pedido): Orden[] {
  const ids = new Set(p.lineas.map((l) => l.id));
  return ordenes.filter((o) => o.lineas.some((l) => l.pedidoLineaId && ids.has(l.pedidoLineaId)));
}

export function pedidoProgreso(p: Pedido, ordenes: Orden[]): PedidoProgreso {
  const ligadas = ordenesDePedido(ordenes, p);
  const totalCant = p.lineas.reduce((s, l) => s + l.cantidad, 0);
  const recibida = p.lineas.reduce((s, l) => s + recibidoDeLineaPedido(ordenes, l.id), 0);
  const recibidoTotal = totalCant > 0 && recibida >= totalCant - 1e-9;
  const parcialRecibido = recibida > 1e-9 && !recibidoTotal;

  const enProveeduria = p.estado !== "borrador";               // ya fue enviada
  const hayOrden = ligadas.length > 0 || pedidoOrdenadoPct(p) > 0;
  const ordenAprobada = ligadas.some((o) => o.estado === "lanzado" || o.estado === "completado");
  // COMPLETADA = todo el flujo terminó (lo que se pidió se ordenó y llegó). Solo así
  // el paso 5 lleva ✓; mientras se recibe, el paso 5 queda "en curso".
  // OJO: el estado "cerrado" NO cuenta acá. Es el archivado de Proveeduría —"lo que
  // falta ya no se compra"—, lo contrario de terminar bien: daba los 5 pasos en ✓ y
  // "Completada" en una solicitud a la que le dieron de baja la mitad del material.
  const completado = hayOrden && recibidoTotal;
  const archivado = pedidoArchivado(p);

  let nivel = 1;
  if (enProveeduria) nivel = 2;
  if (hayOrden) nivel = 3;
  if (ordenAprobada) nivel = 4;
  if (ordenAprobada && parcialRecibido) nivel = 5; // recibiendo → Facturado en curso
  if (completado) nivel = 5;

  const pasos = PASOS_SOLICITUD.map((s, i) => ({
    label: s.label, tip: s.tip,
    done: completado ? true : i + 1 < nivel,
    current: completado ? false : i + 1 === nivel,
  }));
  const devuelto = p.estado === "devuelto";
  return {
    nivel, total: PASOS_SOLICITUD.length, devuelto, archivado, completado,
    motivo: devuelto ? motivoDevolucion(p) : archivado ? motivoArchivado(p) : undefined,
    // El archivado manda sobre el resto: es el desenlace que quedó registrado.
    actualLabel: archivado ? "Archivada" : completado ? "Completada" : PASOS_SOLICITUD[nivel - 1].label,
    pasos,
  };
}

// ─── Consumo directo de una ORDEN ───────────────────────────────────────────────
// Una línea se consume contra la obra (NO entra a inventario) solo cuando lleva
// proyecto Y tarea: BC exige los dos (ver lib/compras/aprobar.ts). Con obra pero sin
// tarea el material va al Almacén General. Se muestra en la lista y en el detalle
// para que quien aprueba sepa, antes de lanzar, que ese costo se carga a la obra.
export function ordenLineaEsConsumoDirecto(l: Pick<OrdenLinea, "proyecto" | "taskNo">): boolean {
  return !!(l.proyecto && l.taskNo);
}

/** Resumen del consumo directo de una orden: si lo hay, si es de SOLO algunas líneas
 *  y contra qué obra/tarea. `destinos` sale ordenado y sin repetidos. */
export function ordenConsumoDirecto(o: Orden): { hay: boolean; parcial: boolean; lineas: number; destinos: string[] } {
  const articulos = o.lineas.filter((l) => l.tipo === "articulo");
  const cd = articulos.filter(ordenLineaEsConsumoDirecto);
  const destinos = [...new Set(cd.map((l) => `${l.proyecto} · tarea ${l.taskNo}`))].sort();
  return { hay: cd.length > 0, parcial: cd.length > 0 && cd.length < articulos.length, lineas: cd.length, destinos };
}

/** Líneas que NO van contra una obra: el material entra a INVENTARIO del almacén.
 *
 *  Con el tag ALM la obra que el ingeniero puso en "Obras y materiales" es control
 *  suyo —para qué obra pidió el material—, no un consumo contra el proyecto: el
 *  gasto lo paga el almacén, y en BC el centro de costo y el área de costo salen de
 *  ahí. La obra viaja a BC SOLO en consumo directo. Se listan para que, antes de
 *  lanzar, se le quite el proyecto a esas líneas en BC si alguien lo puso allá (ver
 *  `bcQuitarObraDeLineas`): con el proyecto puesto BC le pisa el centro de costo con
 *  el de la obra. */
export function ordenLineasSinObra(o: Orden): { lineNo?: number; itemNo: string; obra?: string }[] {
  return o.lineas
    .filter((l) => l.tipo === "articulo" && !!l.articuloId && !ordenLineaEsConsumoDirecto(l))
    // La obra viaja para poder reconocer el CENTRO DE COSTO malo en BC aunque la línea
    // ya no tenga proyecto: es el mismo código (regla del sistema: CC de obra = su N.º).
    .map((l) => ({ lineNo: l.lineNo, itemNo: l.articuloId!, obra: l.obra || l.proyecto || undefined }));
}

/** OBRAS contra las que va la orden, sin repetir y en el orden de las líneas.
 *
 *  De dónde sale: la línea trae la obra heredada del pedido origen (`obra`); en una
 *  COMPRA DIRECTA no hay pedido y la obra viaja como proyecto (`proyecto` = Job No.),
 *  que es lo que ve BC. Mismo par que usa `ordenLineasSinObra`.
 *
 *  Una orden puede juntar VARIAS obras: Proveeduría arma una sola OC con líneas de
 *  pedidos de obras distintas (9 de 562 órdenes en producción al 25/09/2026, el
 *  máximo son 8). Por eso devuelve una lista y no un código.
 *
 *  Vacío = la orden no va contra ninguna obra: es compra para INVENTARIO (pedido de
 *  stock), donde el destino es el almacén (ver `ordenAlmacenDestino`).
 */
export function ordenObras(o: Orden): string[] {
  return [...new Set(o.lineas.map((l) => (l.obra || l.proyecto || "").trim()).filter(Boolean))];
}

// ─── Almacén destino de una ORDEN ───────────────────────────────────────────────
// El almacén al que entra lo que SÍ va a inventario (las líneas de consumo directo
// no entran). Si todas comparten uno, va en el encabezado ("Almacén destino: X") y
// la tabla no necesita columna Almacén; `mixto` = hay varios y se muestra por línea.
export function ordenAlmacenDestino(o: Orden): { codigo?: string; mixto: boolean } {
  const alms = [...new Set(o.lineas
    // Los activos fijos tampoco cuentan: no entran a inventario, así que no tienen
    // almacén destino que mostrar.
    .filter((l) => l.tipo === "articulo" && !l.esActivo && !ordenLineaEsConsumoDirecto(l))
    .map((l) => l.almacen).filter(Boolean))];
  return { codigo: alms.length === 1 ? alms[0] : undefined, mixto: alms.length > 1 };
}

export function ordenBadge(estado: Orden["estado"]): { label: string; tone: string } {
  switch (estado) {
    case "abierto": return { label: "Abierto", tone: "gray" };
    case "pendiente_aprobacion": return { label: "Pendiente de aprobación", tone: "yellow" };
    case "rechazado": return { label: "Rechazada", tone: "red" };
    case "lanzado": return { label: "Lanzado", tone: "green" };
    case "completado": return { label: "Completado", tone: "green" };
  }
  // Sin este default, un estado fuera del union devuelve undefined y el `.tone` de quien
  // llama tira TypeError: pantalla en blanco por un dato inesperado. La tabla de estados
  // de SQL tiene códigos que no están en OrdenEstado ('devuelto', 'cerrado'…), así que
  // es alcanzable. Mejor mostrar el código crudo que reventar.
  return { label: String(estado ?? "—"), tone: "gray" };
}

// El distintivo de prioridad que ve quien aprueba. "normal" no devuelve nada: es lo de
// siempre y meter un chip gris en cada orden sería ruido (mismo criterio que la app de
// Proveeduría, de donde sale la prioridad, y que su PDF, que solo la imprime si no es
// normal). Los tonos calzan con los de allá: alta=amarillo, urgente=rojo.
export function badgePrioridad(p?: Prioridad): { tone: "yellow" | "red"; label: string } | null {
  if (p === "urgente") return { tone: "red", label: "Urgente" };
  if (p === "alta") return { tone: "yellow", label: "Prioridad alta" };
  return null;
}

// Distribución proporcional de un cargo (flete) por importe de las líneas de artículo
export function distribuirCargo(monto: number, lineas: OrdenLinea[]): Record<string, number> {
  const articulos = lineas.filter((l) => l.tipo === "articulo");
  const base = articulos.reduce((s, l) => s + l.cantidad * l.precioUnitario, 0);
  const res: Record<string, number> = {};
  if (base === 0) return res;
  articulos.forEach((l) => {
    res[l.id] = (monto * (l.cantidad * l.precioUnitario)) / base;
  });
  return res;
}

export function nextNumero(prefix: string, existentes: string[]): string {
  const nums = existentes
    .map((n) => parseInt(n.replace(/[^0-9]/g, ""), 10))
    .filter((n) => !isNaN(n));
  const max = nums.length ? Math.max(...nums) : 0;
  return `${prefix}-${String(max + 1).padStart(6, "0")}`;
}

// Almacenes físicos de recepción de Proveeduría: los de bodega (ALM-*, GEN-*,
// Herramienta, Maquinaria). Oculta bodegas de obra (VN-M.28, etc.), que no son
// ubicaciones físicas de recepción. Antes solo dejaba ALM-* y una compra directa no
// podía recibirse en F-MADERAS (caso MEXICHEM 26/08).
//
// Sin las bodegas F-* de fábrica (David, 2026-11-24): desde ese día todo lo de la
// fábrica entra a ALM-FAB (que es ALM-*, así que sale), igual que en el pedido
// (`almacenesParaPedir`). `elegido` se conserva aunque sea una F-*: una orden vieja
// que se edita no pierde su almacén en la lista.
export function almacenesFisicos<T extends { codigo: string }>(list: T[], elegido = ""): T[] {
  return list.filter((a) => (!!elegido && a.codigo === elegido)
    || (esAlmacenDeBodega(a.codigo) && !esBodegaDeFabrica(a.codigo)));
}

// La orden figuraba LANZADA y la sincronización con BC la devolvió a "pendiente de
// aprobación" porque el pedido allá no estaba lanzado: el último movimiento que le
// CAMBIÓ el estado fue `sincronizado_bc`. Para Aprobación eso es "volver a lanzar",
// no "aprobar" (ya la aprobó); para los demás, el aviso de que en BC no está lanzada.
// Se miran solo los movimientos que cambian el estado: un `lanzamiento_fallido`
// posterior repite el mismo estado y no debe borrar el aviso.
// Cómo se lee, junto al estado de la orden, el estado REAL del pedido en BC (lo que
// contestó BC en la última sincronización). `contradice` = la app dice una cosa y BC
// otra: se pinta en rojo. Es lo que hace que la respuesta de BC se vea SIEMPRE, no
// solo en el toast del momento.
export function bcEstadoBadge(estadoApp: string, bc: EstadoBcOrden): { label: string; tone: string; contradice: boolean } {
  const contradice = (estadoApp === "lanzado" && (bc === "abierto" || bc === "pendiente_aprobacion"))
    || (estadoApp === "pendiente_aprobacion" && bc === "lanzado");
  const label = bc === "lanzado" ? "En BC: Lanzado ✓"
    : bc === "abierto" ? "En BC: Abierto (sin lanzar)"
    : bc === "pendiente_aprobacion" ? "En BC: Pendiente de aprobación"
    : bc === "inexistente" ? "En BC: ya no está en Pedidos de compra"
    : "BC: no se pudo leer";
  const tone = contradice ? "red" : bc === "lanzado" ? "green" : (bc === "abierto" || bc === "pendiente_aprobacion") ? "yellow" : "gray";
  return { label, tone, contradice };
}

export function ordenDevueltaPorBc(
  o: { id: string; estado: string },
  movimientos: { entidad: string; idEntidad: string; tipoMovimiento: string; estadoAnterior?: string; estadoNuevo?: string; fecha: string }[],
): boolean {
  if (o.estado !== "pendiente_aprobacion") return false;
  const ult = movimientos
    .filter((m) => m.entidad === "orden" && m.idEntidad === o.id && m.estadoNuevo && m.estadoAnterior !== m.estadoNuevo)
    .sort((a, b) => a.fecha.localeCompare(b.fecha))
    .at(-1);
  return ult?.tipoMovimiento === "sincronizado_bc" && ult.estadoNuevo === "pendiente_aprobacion";
}

// ---- órdenes que Proveeduría lanza SIN pasar por Aprobación ----
// Desde nov 2026 la app de Proveeduría (repo OrdenesCompras, lib/aprobacion-automatica.ts)
// LANZA ella misma en BC, al enviarla, la orden en colones con total con IVA menor a
// ₡210 000 y toda orden de Holcim (PROV-000694). En la bitácora quedan dos renglones
// seguidos: `enviado_aprobacion` (quien la envió) y `aprobado_automatico` (usuario
// "Aprobación automática", con el porqué en `detalle`). La regla vive allá; acá solo
// se lee. Para esta app esa orden está LANZADA (Bodega recibe contra ella como
// cualquier otra), pero nadie la firmó: no es una aprobación de Luis Roberto.
export const MOV_APROBACION_AUTOMATICA = "aprobado_automatico";

/** De qué regla salió, leído del `detalle` que escribe Proveeduría:
 *  "Total con IVA ₡X, menor a ₡210 000,00: …" o "Proveedor Holcim (PROV-000694): …". */
export function motivoSinAprobacion(detalle?: string | null): "monto" | "proveedor" | "otro" {
  const d = (detalle ?? "").trim();
  if (/^proveedor\b/i.test(d)) return "proveedor";
  if (/total con iva/i.test(d)) return "monto";
  return "otro";
}

// ---- la orden ya se había aprobado y la volvieron a abrir ----
// Proveeduría puede reabrir una orden YA LANZADA para corregirle algo —cambiar una
// cantidad, agregar una línea, cambiar el precio— y volver a mandarla a aprobación.
// Cuando eso pasa, la orden vuelve a la bandeja igual que una nueva y nada decía que
// ya había pasado por acá: quien aprueba la lee de cero, sin saber que la firmó hace
// una semana ni qué le tocaron después. Es justo lo que hay que mirar antes de volver
// a aprobarla (y al aprobar se RELANZA el mismo pedido en BC, no se crea otro).
//
// Se lee de la bitácora: el último `aprobado_lanzado` y, DESPUÉS de él, un `reabierto`
// (el que escribe "Volver a abrir" en Proveeduría). Ojo con el caso parecido pero
// distinto: cuando es BC el que devuelve la orden el movimiento es `sincronizado_bc`,
// nadie la editó, y de eso ya habla `ordenDevueltaPorBc` ("Sin lanzar en BC").
//
// Manda el ÚLTIMO lanzamiento, sea firmado o no. Si la última vez salió sola
// (`aprobado_automatico`: menor a ₡210 000 u Holcim), lo que se lanzó no lo vio nadie:
// si la reabren, la suben de ₡210 000 y la reenvían, llega como NUEVA y se revisa
// completa. Tomar la firma de Luis de una vuelta anterior diría "lo demás ya se
// había firmado" sobre una versión que él nunca aprobó.
export interface OrdenReabierta {
  /** Cuántas veces se aprobó y lanzó ya (2 o más = van varias vueltas). */
  veces: number;
  /** La última aprobación: cuándo y quién la firmó. */
  fechaAprobacion: string;
  aprobadaPor: string;
  /** La reapertura: cuándo, quién y de qué área. */
  fechaReapertura: string;
  reabiertaPor: string;
  rolReabrio?: string;
  /** Lo que le editaron desde que se reabrió, tal como quedó en la bitácora. */
  cambios: { fecha: string; usuario: string; detalle?: string }[];
}

export function ordenReabiertaTrasAprobar(o: { id: string }, movimientos: Movimiento[]): OrdenReabierta | null {
  // Por fecha y, cuando dos caen en el mismo instante, por el id de la bitácora (es
  // correlativo). La lista llega al revés —la base la manda de la más nueva a la más
  // vieja— y acá importa el ORDEN entre aprobar, reabrir y editar.
  const suyos = movimientos
    .filter((m) => m.entidad === "orden" && m.idEntidad === o.id)
    .sort((a, b) => {
      const d = a.fecha.localeCompare(b.fecha);
      if (d !== 0) return d;
      const na = Number(a.id), nb = Number(b.id);
      return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : 0;
    });
  const tipos = suyos.map((m) => m.tipoMovimiento);
  const iAprob = tipos.lastIndexOf("aprobado_lanzado");
  if (iAprob < 0 || tipos.lastIndexOf(MOV_APROBACION_AUTOMATICA) > iAprob) return null;
  const despues = suyos.slice(iAprob + 1);
  const iReab = despues.findIndex((m) => m.tipoMovimiento === "reabierto");
  // Sin reapertura posterior la orden sigue aprobada (o volvió por otra vía): no hay
  // nada que avisar.
  if (iReab < 0) return null;
  const aprob = suyos[iAprob];
  const reab = despues[iReab];
  return {
    veces: suyos.filter((m) => m.tipoMovimiento === "aprobado_lanzado").length,
    fechaAprobacion: aprob.fecha,
    aprobadaPor: aprob.usuario,
    fechaReapertura: reab.fecha,
    reabiertaPor: reab.usuario,
    rolReabrio: reab.rol ? ROL_LABEL[reab.rol] : undefined,
    cambios: despues.slice(iReab + 1)
      .filter((m) => m.tipoMovimiento === "editado")
      .map((m) => ({ fecha: m.fecha, usuario: m.usuario, detalle: m.detalle?.trim() || undefined })),
  };
}

// N.º con el que se conoce una orden. Desde que Proveeduría crea el Pedido de compra
// en BC al enviar la orden a aprobación, TODA orden que llega acá ya existe allá: lo
// que hay que mostrar es su N.º de BC, que es por el que se la busca, se la aprueba y
// se la recibe.
export function numeroOrden(o: { numero: string; bcNumber?: string }): string {
  return o.bcNumber || etiquetaInterna(o.numero);
}

// El mismo número, pero SIN el rótulo "Interno N" cuando la orden todavía no existe
// en BC: se muestra su número interno tal cual. Es lo que se ve en la bandeja de
// Aprobación, donde el rótulo estorbaba. Ojo: ese CP-… no se puede buscar en BC
// —la orden no está allá todavía—, por eso el resto del app sigue usando
// `numeroOrden`, que sí lo aclara.
/** Todo el texto por el que se puede encontrar una orden: su N.º (el de BC y el
 *  interno), el proveedor (código y nombre), sus materiales (descripción, código de
 *  artículo y variante), a dónde van (obra, proyecto, almacén), de qué solicitud
 *  salieron y QUIÉN las pidió, y las facturas con las que se recibieron.
 *
 *  Vive acá y no en cada pantalla porque el buscador de Aprobación y el de Todas las
 *  órdenes tienen que encontrar lo mismo: si uno halla por factura y el otro no, la
 *  gente cree que la orden no existe. */
export function textoBuscableOrden(
  o: Orden,
  ctx: {
    proveedores?: { id: string; code: string; nombre: string }[];
    pedidos?: Pick<Pedido, "id" | "numero" | "solicitante" | "creadoPorId" | "lineas">[];
    recepciones?: Pick<Recepcion, "ordenId" | "numeroFactura">[];
  },
): string {
  const prov = ctx.proveedores?.find((p) => p.id === o.proveedorId);
  const numerosPedido = new Set(o.lineas.map((l) => l.pedidoNumero).filter(Boolean));
  const origen = (ctx.pedidos ?? []).filter((p) => numerosPedido.has(p.numero));
  return [
    numeroOrdenPlano(o), numeroOrden(o), o.numero, o.bcNumber,
    o.proveedorNo ?? prov?.code, o.proveedorNombre ?? prov?.nombre,
    ...o.lineas.flatMap((l) => [l.descripcion, l.articuloId, l.variantCode, l.pedidoNumero, l.obra, l.proyecto, l.almacen, l.maquinaNo]),
    // Quién la pidió: se busca por el nombre de la persona, no por el N.º de solicitud.
    ...origen.flatMap((p) => [p.solicitante, p.creadoPorId]),
    ...(ctx.recepciones ?? []).filter((r) => r.ordenId === o.id).map((r) => r.numeroFactura),
  ].filter(Boolean).join(" ");
}

export function numeroOrdenPlano(o: { numero: string; bcNumber?: string }): string {
  return o.bcNumber || o.numero;
}

// Rótulo de una orden que todavía NO existe en Business Central.
//
// El `numero` interno de la app es una serie aparte, pero con el MISMO prefijo y el
// mismo formato de 6 dígitos que la serie C PED de BC: "CP-000065" se lee igual que
// "CP-005154" y en BC no existe. Alguien lo busca allá y no aparece. Por eso acá se
// rompe el disfraz: "Interno 65" no se confunde con un pedido de BC.
//
// Un formato que no sea CP-<dígitos> se devuelve tal cual: es un dato migrado o de
// otra serie, y adivinar sería peor que mostrarlo.
export function etiquetaInterna(numero: string): string {
  const n = (numero ?? "").trim();
  if (!n) return "—";
  const m = /^CP-0*(\d+)$/i.exec(n);
  return m ? `Interno ${m[1]}` : n;
}

// ¿La orden ya existe en Business Central?
export function tieneBc(o: { bcNumber?: string }): boolean {
  return !!(o.bcNumber ?? "").trim();
}

/** Abre una pestaña nueva y dice si el navegador la bloqueó.
 *
 *  `window.open` devuelve null cuando el bloqueador se interpone, y en todos los
 *  lados donde se usaba, ese null se ignoraba: se tocaba el botón y no pasaba
 *  NADA. En las tabletas de obra el bloqueador suele venir prendido de fábrica.
 *  Devuelve `false` si no pudo, para que quien llama avise. */
export function abrirPestana(url: string): boolean {
  return !!window.open(url, "_blank", "noopener");
}
