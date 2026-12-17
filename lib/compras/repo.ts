import { getPool, sql } from "./db";
import { pedir } from "./pedir";
import { etiquetaInterna, MOV_APROBACION_AUTOMATICA, motivoSinAprobacion } from "./helpers";
import { LARGO_TAREA, exigirLargos } from "./largos";
import { bcDeepLinkPedido } from "./bc";
import type { Movimiento, Orden, OrdenLinea, OrdenPreviaSubcontrato, OrdenSinAprobacion, Pedido, PedidoLinea, Prioridad, Recepcion, RecepcionLinea, ResultadoEdicionSubcontrato, Role, NotaCreditoLinea } from "./types";

/* ============================================================================
   Capa de acceso a datos (SQL Server) para Compras Adelante.
   Mapea las tablas PedidoCompra/Det, OrdenCompra/Det, RecepcionCompra/Det y
   Movimiento a los tipos de la app.
   Nota: `estado` en la app es un código; en SQL es idEstado (FK a Estado.nombre).
   Se mantiene un diccionario código <-> nombre y se resuelve idEstado contra
   el catálogo Estado (creando los que falten).
   ============================================================================ */

const NOMBRE_POR_CODIGO: Record<string, string> = {
  // pedido
  borrador: "Borrador", aprobado: "Aprobado", en_orden: "En orden", cerrado: "Cerrado", devuelto: "Devuelto",
  // orden
  abierto: "Abierto", pendiente_aprobacion: "Pendiente de aprobación", rechazado: "Rechazado", lanzado: "Lanzado", completado: "Completado",
};
const CODIGO_POR_NOMBRE: Record<string, string> = Object.fromEntries(
  Object.entries(NOMBRE_POR_CODIGO).map(([c, n]) => [n, c])
);

let estadoNombreToId: Map<string, number> | null = null;
let estadoIdToNombre: Map<number, string> | null = null;

async function ensureEstados() {
  if (estadoNombreToId) return;
  const pool = await getPool();
  // crear los nombres que falten.
  // OJO: la tabla dbo.Estado es compartida con boletas: la columna del nombre
  // se llama `estado` (no `nombre`), y `creadoPor`/`fechaCreacion` son NOT NULL.
  for (const nombre of new Set(Object.values(NOMBRE_POR_CODIGO))) {
    await pedir(pool).input("n", sql.NVarChar(50), nombre).query(
      "IF NOT EXISTS (SELECT 1 FROM dbo.Estado WHERE estado=@n AND modulo='Compras') " +
      "INSERT dbo.Estado(estado,modulo,fechaCreacion,creadoPor) VALUES(@n,'Compras',SYSUTCDATETIME(),'sistema')"
    );
  }
  // Solo los estados del módulo Compras, para no colisionar con los de otros módulos.
  const r = await pedir(pool).query("SELECT idEstado, estado FROM dbo.Estado WHERE modulo='Compras'");
  estadoNombreToId = new Map();
  estadoIdToNombre = new Map();
  for (const row of r.recordset) {
    estadoNombreToId.set(row.estado, row.idEstado);
    estadoIdToNombre.set(row.idEstado, row.estado);
  }
}

async function idDeEstado(codigo?: string): Promise<number | null> {
  if (!codigo) return null;
  await ensureEstados();
  const nombre = NOMBRE_POR_CODIGO[codigo] ?? codigo;
  return estadoNombreToId!.get(nombre) ?? null;
}
function codigoDeId(id: number | null): string | undefined {
  if (id == null || !estadoIdToNombre) return undefined;
  const nombre = estadoIdToNombre.get(id);
  return nombre ? (CODIGO_POR_NOMBRE[nombre] ?? nombre) : undefined;
}

// ----------------------------------------------------------------- health
export async function health() {
  const pool = await getPool();
  const r = await pedir(pool).query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.PedidoCompra)     AS pedidos,
      (SELECT COUNT(*) FROM dbo.OrdenCompra)      AS ordenes,
      (SELECT COUNT(*) FROM dbo.RecepcionCompra)  AS recepciones,
      (SELECT COUNT(*) FROM dbo.Movimiento)       AS movimientos`);
  return { ok: true, ...r.recordset[0] };
}

// ----------------------------------------------------------------- PEDIDOS
/** ¿Una orden de compra VIVA referencia esta línea de pedido? Es la verdad de "ya
 *  está en una orden": la FK de OrdenCompraDet. NO alcanza con quantityOrdenado, que
 *  solo se incrementa al crear la orden desde ESTA app y quedó en 0 en líneas que sí
 *  tienen orden (4 casos en AdelantePRO al 28/08/2026) — de ahí el "DELETE conflicted
 *  with the REFERENCE constraint" al corregir una devolución.
 *  Las órdenes ELIMINADAS no cuentan: al borrar una orden (se hace desde la app de
 *  proveeduría) sus líneas quedan físicamente en OrdenCompraDet, pero la orden ya no
 *  existe para nadie. Contarlas dejaba la línea devuelta fuera del editor del
 *  ingeniero, que abría vacío (PED-000023 · PERLING, cuya única orden era la borrada
 *  CP-000070). `det` es la columna con el id de línea de pedido a comparar. */
const enOrdenViva = (det: string) => `EXISTS (
    SELECT 1 FROM dbo.OrdenCompraDet o
      JOIN dbo.OrdenCompra oc ON oc.idOrdenCompra = o.idOrdenCompra AND oc.esEliminada = 0
     WHERE o.idPedidoCompraDet = ${det})`;

/** Agrupa las líneas por el id de su cabecera de una pasada. Antes cada cabecera
 *  recorría TODO el arreglo de líneas (`.filter`), o sea 500 x 1600 comparaciones
 *  por listado. */
function porCabecera<T>(lineas: T[], fk: string): Map<number, T[]> {
  const m = new Map<number, T[]>();
  for (const l of lineas) {
    const k = (l as Record<string, number>)[fk];
    const arr = m.get(k);
    if (arr) arr.push(l); else m.set(k, [l]);
  }
  return m;
}

// Columnas que `mapPedido` realmente lee. Un `SELECT *` traía 30 columnas de la
// cabecera y 23 de la línea —notas de aprobador, campos de BC, fechas de
// modificación— que nadie mira en pantalla y que igual viajan por la red.
const COLS_PEDIDO = `idPedidoCompra, idEstado, pedidoNo, tipoSolicitud, obra, proyecto, maquinaNo,
  solicitante, creadoPor, prioridad, notaCreador, idClasificacion, fechaCreacion`;
const COLS_PEDIDO_DET = `d.idPedidoCompraDet, d.idPedidoCompra, d.idEstado, d.itemNo, d.descripcion,
  d.quantitySolicitado, d.quantityOrdenado, d.unitOfMeasureCode, d.locationCode, d.obra,
  d.variantCode, d.notaCreador, d.taskNo, d.taskDescr`;

export async function listPedidos(): Promise<Pedido[]> {
  await ensureEstados();
  const pool = await getPool();
  // Cabecera y líneas no dependen una de otra: van JUNTAS. En serie la lista
  // pagaba dos viajes a Azure SQL en vez de uno, y el bootstrap espera por la más
  // lenta de estas listas (ver app/api/compras/bootstrap/route.ts).
  const [h, d] = await Promise.all([
    pedir(pool).query(`SELECT ${COLS_PEDIDO} FROM dbo.PedidoCompra WHERE esEliminada = 0 ORDER BY idPedidoCompra DESC`),
    // Solo las líneas de los pedidos que este listado devuelve: las de pedidos borrados
    // se mapeaban y se tiraban.
    pedir(pool).query(`SELECT ${COLS_PEDIDO_DET}, (CASE WHEN ${enOrdenViva("d.idPedidoCompraDet")} THEN 1 ELSE 0 END) AS enOrden
      FROM dbo.PedidoCompraDet d
      JOIN dbo.PedidoCompra p ON p.idPedidoCompra = d.idPedidoCompra AND p.esEliminada = 0
      ORDER BY d.idPedidoCompraDet`),
  ]);
  const porPedido = porCabecera(d.recordset, "idPedidoCompra");
  return h.recordset.map((p) => mapPedido(p, porPedido.get(p.idPedidoCompra) ?? []));
}

export async function getPedido(id: number): Promise<Pedido | null> {
  await ensureEstados();
  const pool = await getPool();
  // Las dos a la vez: si el pedido no existe, las líneas vienen vacías igual y no
  // se pagó un viaje de ida y vuelta de más para descubrirlo.
  const [h, d] = await Promise.all([
    pedir(pool).input("id", sql.Int, id).query("SELECT * FROM dbo.PedidoCompra WHERE idPedidoCompra=@id"),
    pedir(pool).input("id", sql.Int, id).query(`SELECT d.*, (CASE WHEN ${enOrdenViva("d.idPedidoCompraDet")} THEN 1 ELSE 0 END) AS enOrden FROM dbo.PedidoCompraDet d WHERE d.idPedidoCompra=@id ORDER BY d.idPedidoCompraDet`),
  ]);
  if (!h.recordset.length) return null;
  return mapPedido(h.recordset[0], d.recordset);
}

/** Quién creó un pedido, sin bajar las líneas.
 *
 *  Lo usa `lib/compras/guard.ts` para decidir si quien llama puede tocar ESTE
 *  pedido. Va aparte de `getPedido` a propósito: traer la cabecera y todas las
 *  líneas para leer dos campos sería una consulta de más en cada escritura, y
 *  esta corre antes de todas. Devuelve `null` si no existe o está borrado. */
export async function autorDePedido(
  id: number,
): Promise<{ creadoPorId?: string; solicitante: string } | null> {
  const pool = await getPool();
  const r = await pedir(pool).input("id", sql.Int, id).query(
    "SELECT creadoPor, solicitante FROM dbo.PedidoCompra WHERE idPedidoCompra=@id AND esEliminada = 0",
  );
  if (!r.recordset.length) return null;
  const f = r.recordset[0];
  return { creadoPorId: f.creadoPor ?? undefined, solicitante: f.solicitante ?? "" };
}

/** Los creadores de los pedidos que originaron esta orden.
 *
 *  El enlace vive a nivel de LÍNEA (OrdenCompraDet.idPedidoCompraDet), y una
 *  orden puede juntar líneas de varios pedidos —por eso es una lista y no un
 *  autor—: alcanza con que UNO sea de quien pregunta para que la orden sea suya.
 *  Devuelve vacío en una orden de compra directa, que no nace de ningún pedido. */
export async function autoresDeOrden(
  idOrden: number,
): Promise<{ creadoPorId?: string; solicitante: string }[]> {
  const pool = await getPool();
  const r = await pedir(pool).input("id", sql.Int, idOrden).query(`
    SELECT DISTINCT p.creadoPor, p.solicitante
      FROM dbo.OrdenCompraDet d
      JOIN dbo.PedidoCompraDet pd ON pd.idPedidoCompraDet = d.idPedidoCompraDet
      JOIN dbo.PedidoCompra p ON p.idPedidoCompra = pd.idPedidoCompra AND p.esEliminada = 0
     WHERE d.idOrdenCompra = @id`);
  return r.recordset.map((f) => ({
    creadoPorId: f.creadoPor ?? undefined,
    solicitante: f.solicitante ?? "",
  }));
}

function mapPedido(p: any, lineas: any[]): Pedido {
  return {
    id: String(p.idPedidoCompra), numero: p.pedidoNo ?? "",
    tipoSolicitud: (p.tipoSolicitud ?? "material") as Pedido["tipoSolicitud"],
    obraCodigo: p.obra ?? undefined, obraNombre: p.proyecto ?? undefined,
    maquinaNo: p.maquinaNo ?? undefined, maquinaNombre: undefined,
    solicitante: p.solicitante ?? "", creadoPorId: p.creadoPor ?? undefined,
    fecha: (p.fechaCreacion?.toISOString?.() ?? "").slice(0, 10),
    estado: (codigoDeId(p.idEstado) ?? "borrador") as Pedido["estado"],
    prioridad: (p.prioridad ?? "normal") as Pedido["prioridad"], notas: p.notaCreador ?? undefined,
    idClasificacion: p.idClasificacion ?? null,
    lineas: lineas.map((l): PedidoLinea => {
      // COMPAT: hasta 2026-08 la OBRA de la línea se guardaba en locationCode (la
      // columna `obra` existía sin usarse), así que el pedido no podía elegir un
      // almacén real. Ahora la obra va en `obra` y locationCode es el ALMACÉN.
      // Línea vieja de material (sin `obra`) → su locationCode ES la obra: se
      // recupera como obra y el almacén queda vacío, así los consumidores caen al
      // Almacén General exactamente como antes.
      const obraVieja = !l.obra && (p.tipoSolicitud ?? "material") === "material";
      return {
        id: String(l.idPedidoCompraDet), articuloId: l.itemNo ?? "", descripcion: l.descripcion ?? "",
        cantidad: Number(l.quantitySolicitado ?? 0), unidad: l.unitOfMeasureCode ?? "",
        almacen: obraVieja ? "" : (l.locationCode ?? ""),
        obraCodigo: (l.obra ?? (obraVieja ? l.locationCode : null)) || undefined,
        variantCode: l.variantCode ?? undefined, cantidadOrdenada: Number(l.quantityOrdenado ?? 0), notas: l.notaCreador ?? undefined,
        taskNo: l.taskNo ?? undefined, taskDescr: l.taskDescr ?? undefined,
        // Un pedido de ACTIVO solo lleva activos: la marca se deriva del tipo, así no
        // hace falta una columna nueva en PedidoCompraDet.
        esActivo: (p.tipoSolicitud ?? "material") === "activo" || undefined,
        enOrden: Number(l.enOrden ?? 0) === 1 || undefined,
        devuelta: codigoDeId(l.idEstado) === "devuelto",
      };
    }),
  };
}

export interface NewPedidoDB {
  tipoSolicitud: string; obra?: string; obraNombre?: string; maquinaNo?: string;
  idClasificacion?: number | null;
  solicitante: string; prioridad: string; notas?: string; usuario: string; rol: Role;
  /** id ESTABLE del creador (username de sesión). Va a PedidoCompra.creadoPor para
   *  poder filtrar "mis solicitudes". Si no viene, cae al nombre (`usuario`). El
   *  movimiento sí conserva el nombre legible (`usuario`). */
  creadoPorId?: string;
  lineas: { itemNo: string; descripcion: string; cantidad: number; unidad: string; almacen: string; obra?: string; variantCode?: string; notas?: string; taskNo?: string; taskDescr?: string }[];
}

export async function createPedido(input: NewPedidoDB): Promise<number> {
  // Antes de abrir la transacción: un texto que no entra tumba el guardado entero
  // con un error de SQL que la persona ve como "no se pudo consultar la base".
  exigirLargos(input);
  const pool = await getPool();
  const idBorrador = await idDeEstado("borrador");
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    // número correlativo PED-000xxx
    const max = await pedir(tx).query(
      "SELECT MAX(CAST(SUBSTRING(pedidoNo,5,20) AS INT)) AS m FROM dbo.PedidoCompra WHERE pedidoNo LIKE 'PED-%'"
    );
    const numero = "PED-" + String((max.recordset[0].m ?? 0) + 1).padStart(6, "0");
    const ins = await pedir(tx)
      .input("idEstado", sql.Int, idBorrador)
      .input("pedidoNo", sql.NVarChar(50), numero)
      .input("tipoSolicitud", sql.NVarChar(15), input.tipoSolicitud)
      .input("obra", sql.NVarChar(50), input.obra ?? null)
      .input("maquinaNo", sql.NVarChar(20), input.maquinaNo ?? null)
      .input("proyecto", sql.NVarChar(150), input.obraNombre ?? null)
      .input("solicitante", sql.NVarChar(100), input.solicitante)
      .input("prioridad", sql.NVarChar(20), input.prioridad)
      .input("notaCreador", sql.NVarChar(500), input.notas ?? null)
      .input("idClasificacion", sql.Int, input.idClasificacion ?? null)
      .input("creadoPor", sql.NVarChar(100), input.creadoPorId ?? input.usuario)
      .query(`INSERT dbo.PedidoCompra (idEstado,pedidoNo,tipoSolicitud,obra,maquinaNo,proyecto,solicitante,prioridad,notaCreador,idClasificacion,esEliminada,fechaCreacion,creadoPor)
              OUTPUT INSERTED.idPedidoCompra
              VALUES (@idEstado,@pedidoNo,@tipoSolicitud,@obra,@maquinaNo,@proyecto,@solicitante,@prioridad,@notaCreador,@idClasificacion,0,getdate(),@creadoPor)`);
    const idPedido = ins.recordset[0].idPedidoCompra as number;

    let line = 10000;
    for (const l of input.lineas) {
      await pedir(tx)
        .input("idPedidoCompra", sql.Int, idPedido)
        .input("lineNum", sql.Int, line)
        .input("descripcion", sql.NVarChar(250), l.descripcion)
        .input("itemNo", sql.NVarChar(50), l.itemNo)
        .input("variantCode", sql.NVarChar(20), l.variantCode ?? null)
        .input("unitOfMeasureCode", sql.NVarChar(20), l.unidad)
        .input("locationCode", sql.NVarChar(20), l.almacen)
        .input("obra", sql.NVarChar(50), l.obra ?? null)
        .input("quantitySolicitado", sql.Decimal(18, 4), l.cantidad)
        // Comentario que el solicitante le escribió A ESTA LÍNEA ("sin filo", "color
        // café"…). Se escribía en el panel y se perdía acá: la columna se leía pero
        // nunca se insertaba, así que ni el solicitante ni proveeduría lo volvían a ver.
        // La columna es nvarchar(255): se recorta para no romper el guardado entero.
        .input("notaCreador", sql.NVarChar(255), l.notas?.slice(0, 255) || null)
        .input("taskNo", sql.NVarChar(LARGO_TAREA), l.taskNo ?? null)
        .input("taskDescr", sql.NVarChar(150), l.taskDescr ?? null)
        .input("creadoPor", sql.NVarChar(100), input.usuario)
        .query(`INSERT dbo.PedidoCompraDet (idPedidoCompra,lineNum,descripcion,itemNo,variantCode,unitOfMeasureCode,locationCode,obra,quantitySolicitado,quantityOrdenado,notaCreador,taskNo,taskDescr,fechaCreacion,creadoPor)
                VALUES (@idPedidoCompra,@lineNum,@descripcion,@itemNo,@variantCode,@unitOfMeasureCode,@locationCode,@obra,@quantitySolicitado,0,@notaCreador,@taskNo,@taskDescr,getdate(),@creadoPor)`);
      line += 10000;
    }
    await logMov(tx, { entidad: "pedido", idEntidad: idPedido, documentoNo: numero, tipoMovimiento: "creado", estadoNuevo: "borrador", usuario: input.usuario, rol: input.rol });
    await tx.commit();
    return idPedido;
  } catch (e) {
    await tx.rollback();
    throw e;
  }
}

export interface EditPedidoDB extends NewPedidoDB { id: number; }

export async function updatePedido(input: EditPedidoDB): Promise<void> {
  exigirLargos(input);
  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    // Las líneas que Proveeduría ya puso en una orden de compra quedan intactas
    // (no se tocan): solo se reemplazan las que siguen sin ordenar, incluidas las
    // que Proveeduría devolvió para corregir. Antes se rechazaba TODO el pedido
    // si tenía algo ordenado, aunque fuera solo 1 de varias líneas.
    const chk = await pedir(tx).input("id", sql.Int, input.id).query(
      `SELECT p.pedidoNo,
              (SELECT MAX(lineNum) FROM dbo.PedidoCompraDet WHERE idPedidoCompra=p.idPedidoCompra) AS maxLineNum
       FROM dbo.PedidoCompra p WHERE p.idPedidoCompra=@id AND p.esEliminada=0`
    );
    const row = chk.recordset[0];
    if (!row) throw new Error("Pedido no encontrado");

    await pedir(tx)
      .input("id", sql.Int, input.id)
      .input("tipoSolicitud", sql.NVarChar(15), input.tipoSolicitud)
      .input("obra", sql.NVarChar(50), input.obra ?? null)
      .input("maquinaNo", sql.NVarChar(20), input.maquinaNo ?? null)
      .input("proyecto", sql.NVarChar(150), input.obraNombre ?? null)
      .input("prioridad", sql.NVarChar(20), input.prioridad)
      .input("notaCreador", sql.NVarChar(500), input.notas ?? null)
      .input("modificadoPor", sql.NVarChar(100), input.usuario)
      .query(`UPDATE dbo.PedidoCompra SET tipoSolicitud=@tipoSolicitud, obra=@obra, maquinaNo=@maquinaNo,
              proyecto=@proyecto, prioridad=@prioridad, notaCreador=@notaCreador,
              fechaModificacion=getdate(), modificadoPor=@modificadoPor WHERE idPedidoCompra=@id`);

    // Una orden ELIMINADA sigue teniendo sus líneas en OrdenCompraDet apuntando al
    // pedido: esa FK muerta bloqueaba el borrado de la línea. La orden ya no existe
    // para nadie, así que se le suelta el vínculo (la línea de la orden borrada queda
    // como estaba, solo sin apuntar al pedido) y la corrección puede guardarse.
    await pedir(tx).input("id", sql.Int, input.id).query(
      `UPDATE od SET od.idPedidoCompraDet = NULL
         FROM dbo.OrdenCompraDet od
         JOIN dbo.OrdenCompra ord ON ord.idOrdenCompra = od.idOrdenCompra AND ord.esEliminada = 1
         JOIN dbo.PedidoCompraDet d ON d.idPedidoCompraDet = od.idPedidoCompraDet
        WHERE d.idPedidoCompra=@id AND d.quantityOrdenado=0
          AND NOT ${enOrdenViva("d.idPedidoCompraDet")}`);

    // Reemplazar SOLO las líneas sin ordenar (las que ya tienen orden de compra se
    // preservan tal cual, sin que las órdenes que las referencian se rompan).
    // El guard REAL es la FK, no quantityOrdenado: hay líneas con 0 ordenado que sí
    // están en una orden, y borrarlas rompía el guardado entero con
    // "The DELETE statement conflicted with the REFERENCE constraint".
    await pedir(tx).input("id", sql.Int, input.id).query(
      `DELETE FROM dbo.PedidoCompraDet
        WHERE idPedidoCompra=@id AND quantityOrdenado=0
          AND NOT EXISTS (SELECT 1 FROM dbo.OrdenCompraDet o WHERE o.idPedidoCompraDet = dbo.PedidoCompraDet.idPedidoCompraDet)`);
    let line = Number(row.maxLineNum ?? 0) + 10000;
    for (const l of input.lineas) {
      await pedir(tx)
        .input("idPedidoCompra", sql.Int, input.id)
        .input("lineNum", sql.Int, line)
        .input("descripcion", sql.NVarChar(250), l.descripcion)
        .input("itemNo", sql.NVarChar(50), l.itemNo)
        .input("variantCode", sql.NVarChar(20), l.variantCode ?? null)
        .input("unitOfMeasureCode", sql.NVarChar(20), l.unidad)
        .input("locationCode", sql.NVarChar(20), l.almacen)
        .input("obra", sql.NVarChar(50), l.obra ?? null)
        .input("quantitySolicitado", sql.Decimal(18, 4), l.cantidad)
        // Comentario que el solicitante le escribió A ESTA LÍNEA ("sin filo", "color
        // café"…). Se escribía en el panel y se perdía acá: la columna se leía pero
        // nunca se insertaba, así que ni el solicitante ni proveeduría lo volvían a ver.
        // La columna es nvarchar(255): se recorta para no romper el guardado entero.
        .input("notaCreador", sql.NVarChar(255), l.notas?.slice(0, 255) || null)
        .input("taskNo", sql.NVarChar(LARGO_TAREA), l.taskNo ?? null)
        .input("taskDescr", sql.NVarChar(150), l.taskDescr ?? null)
        .input("creadoPor", sql.NVarChar(100), input.usuario)
        .query(`INSERT dbo.PedidoCompraDet (idPedidoCompra,lineNum,descripcion,itemNo,variantCode,unitOfMeasureCode,locationCode,obra,quantitySolicitado,quantityOrdenado,notaCreador,taskNo,taskDescr,fechaCreacion,creadoPor)
                VALUES (@idPedidoCompra,@lineNum,@descripcion,@itemNo,@variantCode,@unitOfMeasureCode,@locationCode,@obra,@quantitySolicitado,0,@notaCreador,@taskNo,@taskDescr,getdate(),@creadoPor)`);
      line += 10000;
    }
    await logMov(tx, { entidad: "pedido", idEntidad: input.id, documentoNo: row.pedidoNo, tipoMovimiento: "editado", usuario: input.usuario, rol: input.rol });
    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }
}

/** Editar un SUBCONTRATO: pedido + su orden de compra a la vez.
 *
 *  Un subcontrato no se puede editar como los demás pedidos porque nace con su orden
 *  pegada: las líneas del pedido están referenciadas por OrdenCompraDet (ahí viven el
 *  proveedor y los MONTOS, que la tabla del pedido no tiene). Corregirlo es rehacer las
 *  dos cosas juntas, y por eso va en una sola transacción.
 *
 *  Hasta dónde se puede:
 *   - orden sin BC (pendiente o rechazada): se rehace y vuelve a aprobación.
 *   - orden en BC pero Abierta/Rechazada (p. ej. Proveeduría devolvió el subcontrato y
 *     la orden quedó esperando la corrección): se rehace y queda Abierta para que
 *     Proveeduría la reenvíe, que es lo que le empuja las líneas al pedido de BC.
 *   - SIN orden (Proveeduría la descartó al devolverlo, o falló el envío al crearlo):
 *     se le arma una nueva, como al nacer.
 *  Lanzada, en aprobación en BC, o con recepción/factura: no — ahí manda BC.
 */
export interface EditSubcontratoDB {
  id: number;
  obra?: string; obraNombre?: string; prioridad: string; notas?: string;
  usuario: string; rol: Role;
  proveedorNo: string; proveedorNombre?: string; currencyCode: string;
  lineas: {
    itemNo: string; descripcion: string; cantidad: number; unidad: string;
    obra?: string; notas?: string; taskNo?: string; taskDescr?: string;
    /** monto global del servicio: viaja como precio unitario de la línea de la orden. */
    monto: number;
  }[];
}

/** La orden de la que Proveeduría DEVOLVIÓ un subcontrato (ver `OrdenPreviaSubcontrato`).
 *  Como la devolución le borra la línea a la orden, el único rastro de cuál era es el
 *  historial del pedido ("… · Devuelta desde la orden CP-006835 · Motivo: …"), así que
 *  se lee de ahí — mismo criterio que `ordenDeDetalleDevolucion` del otro repo: si un
 *  día cambia ese texto, cambia este regex con él. */
async function ordenPreviaDeSubcontrato(fuente: sql.ConnectionPool | sql.Transaction, idPedido: number): Promise<OrdenPreviaSubcontrato | null> {
  const mv = await pedir(fuente).input("id", sql.Int, idPedido).query(
    `SELECT TOP 1 detalle FROM dbo.Movimiento
      WHERE entidad='pedido' AND idEntidad=@id AND detalle LIKE '%desde la orden %'
      ORDER BY fecha DESC, idMovimiento DESC`);
  const n = /desde la orden\s+([A-Za-z0-9._/-]+)/i.exec(String(mv.recordset[0]?.detalle ?? ""))?.[1]?.trim();
  if (!n) return null;
  // El texto lleva el N.º de BC si lo había y si no el interno — y las dos series usan
  // el mismo formato CP-000000. Un número interno solo vale para una orden que NO
  // está en BC (si estuviera, el texto diría el de BC).
  const r = await pedir(fuente).input("n", sql.NVarChar(50), n).query(
    `SELECT TOP 1 oc.idOrdenCompra, oc.ordenNo, oc.bcNo, oc.idEstado, oc.esEliminada,
            oc.proveedorNo, oc.proveedorNombre, oc.currencyCode,
            (SELECT COUNT(*) FROM dbo.OrdenCompraDet od
              WHERE od.idOrdenCompra = oc.idOrdenCompra
                AND LOWER(LTRIM(RTRIM(ISNULL(od.tipoLinea, '')))) <> 'cargo') AS lineas
       FROM dbo.OrdenCompra oc
      WHERE oc.bcNo = @n OR (oc.ordenNo = @n AND ISNULL(oc.bcNo, '') = '')
      ORDER BY CASE WHEN oc.bcNo = @n THEN 0 ELSE 1 END, oc.esEliminada, oc.idOrdenCompra DESC`);
  const o = r.recordset[0];
  if (!o) return null;
  const bcNumber = String(o.bcNo ?? "").trim() || undefined;
  const estado = codigoDeId(o.idEstado) ?? "abierto";
  return {
    id: Number(o.idOrdenCompra), numero: String(o.ordenNo ?? ""), bcNumber, estado,
    proveedorNo: o.proveedorNo || undefined, proveedorNombre: o.proveedorNombre || undefined,
    currencyCode: o.currencyCode || undefined,
    espera: !o.esEliminada && !!bcNumber && Number(o.lineas) === 0 && (estado === "abierto" || estado === "rechazado"),
  };
}

/** Para la pantalla del ingeniero: de qué orden salió el subcontrato devuelto (para
 *  precargar el subcontratista y decirle a dónde va a volver). */
export async function getOrdenPreviaSubcontrato(idPedido: number): Promise<OrdenPreviaSubcontrato | null> {
  await ensureEstados();
  return ordenPreviaDeSubcontrato(await getPool(), idPedido);
}

export async function updateSubcontrato(input: EditSubcontratoDB): Promise<ResultadoEdicionSubcontrato> {
  exigirLargos(input);
  await ensureEstados();
  const pool = await getPool();
  const idPendiente = await idDeEstado("pendiente_aprobacion");
  const idAbierto = await idDeEstado("abierto");
  const idEnOrden = await idDeEstado("en_orden");

  // La orden del subcontrato: la que referencia sus líneas y sigue viva.
  const oq = await pedir(pool).input("id", sql.Int, input.id).query(
    `SELECT TOP 1 oc.idOrdenCompra, oc.ordenNo, oc.bcNo, oc.idEstado,
            (SELECT ISNULL(SUM(od2.quantityRecibida + od2.quantityFacturada), 0)
               FROM dbo.OrdenCompraDet od2 WHERE od2.idOrdenCompra = oc.idOrdenCompra) AS movido
       FROM dbo.OrdenCompra oc
       JOIN dbo.OrdenCompraDet od ON od.idOrdenCompra = oc.idOrdenCompra
       JOIN dbo.PedidoCompraDet d ON d.idPedidoCompraDet = od.idPedidoCompraDet
      WHERE d.idPedidoCompra = @id AND oc.esEliminada = 0`);
  // Sin orden viva = Proveeduría lo devolvió desde la orden (o el envío falló al
  // crearlo). Se corrige igual: vuelve a la orden que espera la corrección, si la hay,
  // y si no se le arma una nueva, como cuando nació.
  const viva = oq.recordset[0];
  const previa = viva ? null : await ordenPreviaDeSubcontrato(pool, input.id);
  const orden: { idOrdenCompra: number; ordenNo: string; bcNo: string; estado?: string; movido: number } | undefined = viva
    ? { idOrdenCompra: Number(viva.idOrdenCompra), ordenNo: String(viva.ordenNo ?? ""), bcNo: String(viva.bcNo ?? "").trim(), estado: codigoDeId(viva.idEstado), movido: Number(viva.movido ?? 0) }
    : previa?.espera
      ? { idOrdenCompra: previa.id, ordenNo: previa.numero, bcNo: previa.bcNumber ?? "", estado: previa.estado, movido: 0 }
      : undefined;
  const estadoOrden = orden?.estado;
  const bcNo = orden?.bcNo ?? "";
  if (orden) {
    if (estadoOrden === "lanzado" || estadoOrden === "completado") throw new Error(`La orden ${bcNo || orden.ordenNo} ya está ${estadoOrden}: no se puede editar.`);
    if (orden.movido > 0) throw new Error(`La orden ${bcNo || orden.ordenNo} ya tiene recepción o factura: no se puede editar.`);
    // En BC y en aprobación: lo que se cambie acá no llegaría allá (Aprobación solo
    // lanza, no reescribe). Abierta o rechazada sí: la reenvía Proveeduría y eso le
    // empuja las líneas al pedido de BC.
    if (bcNo && estadoOrden !== "abierto" && estadoOrden !== "rechazado") {
      throw new Error(`La orden ${bcNo} ya está en aprobación en Business Central: pedile a Proveeduría que la devuelva para corregirla.`);
    }
  }
  const destino: ResultadoEdicionSubcontrato["destino"] = bcNo ? "proveeduria" : "aprobacion";

  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const chk = await pedir(tx).input("id", sql.Int, input.id).query(
      "SELECT pedidoNo, idEstado FROM dbo.PedidoCompra WHERE idPedidoCompra=@id AND esEliminada=0");
    const pedidoNo = chk.recordset[0]?.pedidoNo as string | undefined;
    if (!pedidoNo) throw new Error("Pedido no encontrado");

    // Sin orden a la que volver: se arma una nueva, igual que al crear el subcontrato
    // (mismo correlativo que `createOrden`).
    let idOrden = orden ? Number(orden.idOrdenCompra) : 0;
    let ordenNo = orden?.ordenNo ?? "";
    if (!orden) {
      const max = await pedir(tx).query("SELECT MAX(CAST(SUBSTRING(ordenNo,4,20) AS INT)) AS m FROM dbo.OrdenCompra WHERE ordenNo LIKE 'CP-%'");
      ordenNo = "CP-" + String((max.recordset[0].m ?? 0) + 1).padStart(6, "0");
      const ins = await pedir(tx)
        .input("idEstado", sql.Int, idPendiente)
        .input("ordenNo", sql.NVarChar(50), ordenNo)
        .input("proveedorNo", sql.NVarChar(20), input.proveedorNo)
        .input("proveedorNombre", sql.NVarChar(150), input.proveedorNombre ?? null)
        .input("currencyCode", sql.NVarChar(10), input.currencyCode || null)
        .input("creadoPor", sql.NVarChar(100), input.usuario)
        .query(`INSERT dbo.OrdenCompra (idEstado,ordenNo,proveedorNo,proveedorNombre,currencyCode,fechaEmision,esEliminada,fechaCreacion,creadoPor)
                OUTPUT INSERTED.idOrdenCompra
                VALUES (@idEstado,@ordenNo,@proveedorNo,@proveedorNombre,@currencyCode,CAST(getdate() AS date),0,getdate(),@creadoPor)`);
      idOrden = Number(ins.recordset[0].idOrdenCompra);
    }

    await pedir(tx)
      .input("id", sql.Int, input.id)
      .input("obra", sql.NVarChar(50), input.obra ?? null)
      .input("proyecto", sql.NVarChar(150), input.obraNombre ?? null)
      .input("prioridad", sql.NVarChar(20), input.prioridad)
      .input("notaCreador", sql.NVarChar(500), input.notas ?? null)
      .input("modificadoPor", sql.NVarChar(100), input.usuario)
      .query(`UPDATE dbo.PedidoCompra SET obra=@obra, proyecto=@proyecto, prioridad=@prioridad,
              notaCreador=@notaCreador, fechaModificacion=getdate(), modificadoPor=@modificadoPor
              WHERE idPedidoCompra=@id`);

    // Primero las líneas de la ORDEN (son las que sujetan a las del pedido con su FK),
    // después las del pedido. Recién ahí se pueden reinsertar las dos tandas. Solo las
    // de ESTE subcontrato: si la orden tiene otra cosa (un cargo que puso Proveeduría),
    // se queda.
    await pedir(tx).input("o", sql.Int, idOrden).input("id", sql.Int, input.id)
      .query(`DELETE od FROM dbo.OrdenCompraDet od
               JOIN dbo.PedidoCompraDet d ON d.idPedidoCompraDet = od.idPedidoCompraDet
              WHERE od.idOrdenCompra = @o AND d.idPedidoCompra = @id`);
    // Una orden DESCARTADA que todavía apunte a estas líneas trabaría el DELETE de
    // abajo por la FK, y ya no cuenta para nada: se le suelta el enlace.
    await pedir(tx).input("id", sql.Int, input.id)
      .query(`UPDATE od SET od.idPedidoCompraDet = NULL
                FROM dbo.OrdenCompraDet od
                JOIN dbo.OrdenCompra oc ON oc.idOrdenCompra = od.idOrdenCompra
                JOIN dbo.PedidoCompraDet d ON d.idPedidoCompraDet = od.idPedidoCompraDet
               WHERE oc.esEliminada = 1 AND d.idPedidoCompra = @id`);
    await pedir(tx).input("id", sql.Int, input.id)
      .query("DELETE FROM dbo.PedidoCompraDet WHERE idPedidoCompra=@id");

    // En BC (abierta o rechazada): queda ABIERTA, en manos de Proveeduría. Reenviarla
    // es lo que le reescribe las líneas al pedido de allá; si quedara pendiente acá,
    // Aprobación lanzaría el pedido de BC con las líneas (y el precio) viejos.
    await pedir(tx)
      .input("o", sql.Int, idOrden)
      .input("proveedorNo", sql.NVarChar(20), input.proveedorNo)
      .input("proveedorNombre", sql.NVarChar(150), input.proveedorNombre ?? null)
      .input("currencyCode", sql.NVarChar(10), input.currencyCode || null)
      .input("e", sql.Int, destino === "proveeduria" ? idAbierto : idPendiente)
      .input("u", sql.NVarChar(100), input.usuario)
      .query(`UPDATE dbo.OrdenCompra SET proveedorNo=@proveedorNo, proveedorNombre=@proveedorNombre,
              currencyCode=@currencyCode, idEstado=@e, fechaModificacion=getdate(), modificadoPor=@u
              WHERE idOrdenCompra=@o`);

    // Las líneas de la orden siguen después de lo que haya quedado en ella.
    const maxLinea = await pedir(tx).input("o", sql.Int, idOrden)
      .query("SELECT ISNULL(MAX(lineNum), 0) AS m FROM dbo.OrdenCompraDet WHERE idOrdenCompra=@o");
    let lineaOrden = Number(maxLinea.recordset[0]?.m ?? 0) + 10000;
    let line = 10000;
    for (const l of input.lineas) {
      const det = await pedir(tx)
        .input("idPedidoCompra", sql.Int, input.id)
        .input("lineNum", sql.Int, line)
        .input("descripcion", sql.NVarChar(250), l.descripcion)
        .input("itemNo", sql.NVarChar(50), l.itemNo)
        // El servicio no entra a inventario: el "almacén" de la línea del subcontrato es
        // la obra, igual que cuando se crea (ver crearOrdenSubcontrato en el panel).
        .input("locationCode", sql.NVarChar(20), l.obra ?? "")
        .input("unitOfMeasureCode", sql.NVarChar(20), l.unidad)
        .input("obra", sql.NVarChar(50), l.obra ?? null)
        .input("quantitySolicitado", sql.Decimal(18, 4), l.cantidad)
        .input("notaCreador", sql.NVarChar(255), l.notas?.slice(0, 255) || null)
        .input("taskNo", sql.NVarChar(LARGO_TAREA), l.taskNo ?? null)
        .input("taskDescr", sql.NVarChar(150), l.taskDescr ?? null)
        .input("creadoPor", sql.NVarChar(100), input.usuario)
        .query(`INSERT dbo.PedidoCompraDet (idPedidoCompra,lineNum,descripcion,itemNo,unitOfMeasureCode,locationCode,obra,quantitySolicitado,quantityOrdenado,notaCreador,taskNo,taskDescr,fechaCreacion,creadoPor)
                OUTPUT INSERTED.idPedidoCompraDet
                VALUES (@idPedidoCompra,@lineNum,@descripcion,@itemNo,@unitOfMeasureCode,@locationCode,@obra,@quantitySolicitado,@quantitySolicitado,@notaCreador,@taskNo,@taskDescr,getdate(),@creadoPor)`);
      const idDet = det.recordset[0].idPedidoCompraDet as number;
      await pedir(tx)
        .input("idOrdenCompra", sql.Int, idOrden)
        .input("idPedidoCompraDet", sql.Int, idDet)
        .input("lineNum", sql.Int, lineaOrden)
        .input("descripcion", sql.NVarChar(250), l.descripcion)
        .input("itemNo", sql.NVarChar(50), l.itemNo)
        .input("unitOfMeasureCode", sql.NVarChar(20), l.unidad)
        .input("quantity", sql.Decimal(18, 4), l.cantidad)
        .input("directUnitCost", sql.Decimal(18, 4), l.monto)
        .input("jobNo", sql.NVarChar(20), l.obra ?? null)
        .input("taskNo", sql.NVarChar(LARGO_TAREA), l.taskNo ?? null)
        .input("creadoPor", sql.NVarChar(100), input.usuario)
        .query(`INSERT dbo.OrdenCompraDet (idOrdenCompra,idPedidoCompraDet,lineNum,tipoLinea,descripcion,itemNo,unitOfMeasureCode,locationCode,quantity,quantityRecibida,quantityFacturada,directUnitCost,vatPct,lineDiscountPct,jobNo,taskNo,fechaCreacion,creadoPor)
                VALUES (@idOrdenCompra,@idPedidoCompraDet,@lineNum,'articulo',@descripcion,@itemNo,@unitOfMeasureCode,'',@quantity,0,0,@directUnitCost,13,0,@jobNo,@taskNo,getdate(),@creadoPor)`);
      line += 10000;
      lineaOrden += 10000;
    }

    // El subcontrato queda como nació: todo ordenado (y la línea ya no figura devuelta,
    // porque se reinsertó).
    await pedir(tx).input("id", sql.Int, input.id).input("e", sql.Int, idEnOrden)
      .query("UPDATE dbo.PedidoCompra SET idEstado=@e, fechaModificacion=getdate() WHERE idPedidoCompra=@id");

    const detalle = `${input.lineas.length} servicio(s) · ${input.proveedorNombre ?? input.proveedorNo}`;
    const estadoPedido = codigoDeId(chk.recordset[0]?.idEstado ?? null);
    const cambioPedido = estadoPedido && estadoPedido !== "en_orden" ? { estadoAnterior: estadoPedido, estadoNuevo: "en_orden" } : {};
    const numeroVisible = bcNo || etiquetaInterna(ordenNo);
    const detallePedido = !orden
      ? `${detalle} · orden nueva ${numeroVisible}, pendiente de aprobación`
      : !viva
        ? `${detalle} · vuelve a la orden ${numeroVisible}`
        : detalle;
    await logMov(tx, { entidad: "pedido", idEntidad: input.id, documentoNo: pedidoNo, tipoMovimiento: "editado", ...cambioPedido, detalle: detallePedido, usuario: input.usuario, rol: input.rol });
    if (!orden) {
      await logMov(tx, { entidad: "orden", idEntidad: idOrden, documentoNo: ordenNo, tipoMovimiento: "creado", estadoNuevo: "pendiente_aprobacion", detalle: `Subcontrato ${pedidoNo} corregido por el ingeniero${previa ? ` (Proveeduría lo había devuelto de la orden ${previa.bcNumber || etiquetaInterna(previa.numero)})` : ""} · ${detalle}`, usuario: input.usuario, rol: input.rol });
    } else if (destino === "proveeduria") {
      // CONTRATO con OrdenesCompra: tipo "editado" + "corregido por el ingeniero" en el
      // detalle es la marca (MARCA_CORRECCION_INGENIERO allá). Con ella, una orden que
      // Luis ya había aprobado se LANZA desde Proveeduría sin volver a aprobación (regla
      // 3 de su lib/aprobacion-automatica.ts). Si cambia este texto, cambia allá también.
      await logMov(tx, { entidad: "orden", idEntidad: idOrden, documentoNo: ordenNo, tipoMovimiento: "editado", estadoAnterior: estadoOrden, estadoNuevo: "abierto", detalle: `Subcontrato ${pedidoNo} corregido por el ingeniero ·${detalle} · falta que Proveeduría la lance: eso le pasa las líneas nuevas al pedido ${bcNo} de Business Central (si ya estaba aprobada, sin volver a aprobación)`, usuario: input.usuario, rol: input.rol });
    } else {
      await logMov(tx, { entidad: "orden", idEntidad: idOrden, documentoNo: ordenNo, tipoMovimiento: "editado", estadoAnterior: estadoOrden, estadoNuevo: "pendiente_aprobacion", detalle: `Subcontrato ${pedidoNo} corregido · ${detalle}`, usuario: input.usuario, rol: input.rol });
    }
    await tx.commit();
    return { destino, orden: numeroVisible, nueva: !orden };
  } catch (e) {
    await tx.rollback();
    throw e;
  }
}

export async function devolverLineasPedido(id: number, lineaIds: number[], motivo: string, usuario: string, rol: Role): Promise<void> {
  await ensureEstados();
  const pool = await getPool();
  const idDevuelto = await idDeEstado("devuelto");
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const head = await pedir(tx).input("id", sql.Int, id).query(
      "SELECT pedidoNo FROM dbo.PedidoCompra WHERE idPedidoCompra=@id AND esEliminada=0"
    );
    if (!head.recordset[0]) throw new Error("Pedido no encontrado");
    const pedidoNo = head.recordset[0].pedidoNo as string;

    const todas = await pedir(tx).input("id", sql.Int, id).query(
      `SELECT d.idPedidoCompraDet, d.descripcion, d.quantityOrdenado, (CASE WHEN ${enOrdenViva("d.idPedidoCompraDet")} THEN 1 ELSE 0 END) AS enOrden
         FROM dbo.PedidoCompraDet d WHERE d.idPedidoCompra=@id`
    );
    const elegidas = todas.recordset.filter((r: any) => lineaIds.includes(r.idPedidoCompraDet));
    if (!elegidas.length) throw new Error("Elegí al menos una línea para devolver.");
    // Mismo criterio que el borrado: una línea que YA está en una orden no se devuelve
    // (devolverla dejaba al ingeniero con una corrección que no se puede guardar).
    if (elegidas.some((r: any) => Number(r.quantityOrdenado) > 0 || Number(r.enOrden ?? 0) === 1))
      throw new Error("Esa línea ya está en una orden de compra; no se puede devolver. Quitala de la orden primero.");

    for (const r of elegidas) {
      await pedir(tx)
        .input("id", sql.Int, r.idPedidoCompraDet).input("e", sql.Int, idDevuelto).input("u", sql.NVarChar(100), usuario)
        .query("UPDATE dbo.PedidoCompraDet SET idEstado=@e, fechaModificacion=getdate(), modificadoPor=@u WHERE idPedidoCompraDet=@id");
    }

    // Si se devuelven TODAS las líneas del pedido, se comporta como la devolución
    // completa de siempre: el pedido entero pasa a "devuelto" y sale de la cola
    // activa de Proveeduría. Si es parcial, el pedido sigue su curso normal.
    const devuelveTodo = elegidas.length === todas.recordset.length;
    if (devuelveTodo) {
      await pedir(tx).input("id", sql.Int, id).input("e", sql.Int, idDevuelto).input("u", sql.NVarChar(100), usuario)
        .query("UPDATE dbo.PedidoCompra SET idEstado=@e, fechaModificacion=getdate(), modificadoPor=@u WHERE idPedidoCompra=@id");
    }

    const mot = motivo?.trim();
    const detalle = `Devuelto(s) ${elegidas.length} línea(s): ${elegidas.map((r: any) => r.descripcion).join(", ")}${mot ? ` · Motivo: ${mot}` : ""}`;
    await logMov(tx, { entidad: "pedido", idEntidad: id, documentoNo: pedidoNo, tipoMovimiento: "devuelto", estadoNuevo: devuelveTodo ? "devuelto" : undefined, detalle, usuario, rol });
    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }
}

export async function setPedidoEstado(id: number, estado: string, usuario: string, rol: Role, motivo?: string) {
  const pool = await getPool();
  const prev = await pedir(pool).input("id", sql.Int, id).query("SELECT idEstado, pedidoNo, notaCreador FROM dbo.PedidoCompra WHERE idPedidoCompra=@id");
  const idEstado = await idDeEstado(estado);
  const req = pedir(pool).input("id", sql.Int, id).input("e", sql.Int, idEstado).input("u", sql.NVarChar(100), usuario);
  const mot = motivo?.trim();
  if (mot) {
    // Guarda el motivo en la nota del pedido (para que el ingeniero vea por qué se devolvió).
    const prevNota = prev.recordset[0]?.notaCreador as string | null;
    req.input("nota", sql.NVarChar(sql.MAX), `↩ Devuelto: ${mot}${prevNota ? ` · ${prevNota}` : ""}`);
    await req.query("UPDATE dbo.PedidoCompra SET idEstado=@e, notaCreador=@nota, fechaModificacion=getdate(), modificadoPor=@u WHERE idPedidoCompra=@id");
  } else {
    await req.query("UPDATE dbo.PedidoCompra SET idEstado=@e, fechaModificacion=getdate(), modificadoPor=@u WHERE idPedidoCompra=@id");
  }
  const tx = new sql.Transaction(pool); await tx.begin();
  await logMov(tx, { entidad: "pedido", idEntidad: id, documentoNo: prev.recordset[0]?.pedidoNo ?? "", tipoMovimiento: estado, estadoAnterior: codigoDeId(prev.recordset[0]?.idEstado), estadoNuevo: estado, detalle: mot ? `Motivo: ${mot}` : undefined, usuario, rol });
  await tx.commit();
}

export async function softDeletePedido(id: number, usuario: string, rol: Role) {
  const pool = await getPool();
  const prev = await pedir(pool).input("id", sql.Int, id).query("SELECT pedidoNo FROM dbo.PedidoCompra WHERE idPedidoCompra=@id");
  await pedir(pool).input("id", sql.Int, id).input("u", sql.NVarChar(100), usuario)
    .query("UPDATE dbo.PedidoCompra SET esEliminada=1, fechaModificacion=getdate(), modificadoPor=@u WHERE idPedidoCompra=@id");
  const tx = new sql.Transaction(pool); await tx.begin();
  await logMov(tx, { entidad: "pedido", idEntidad: id, documentoNo: prev.recordset[0]?.pedidoNo ?? "", tipoMovimiento: "eliminado", usuario, rol });
  await tx.commit();
}

// ----------------------------------------------------------------- ORDENES
// Columnas que `mapOrden` realmente lee. La cabecera tiene 47 y la línea 44; el
// `SELECT *` arrastraba entre otras `bcCheckDetalle` (el volcado del cotejo contra
// BC, la columna más pesada de la base) en cada carga de cada pantalla.
const COLS_ORDEN = `idOrdenCompra, idEstado, ordenNo, proveedorNo, proveedorNombre, currencyCode,
  versionesArchivadas, bcNo, fechaEmision, fechaCreacion`;
// Columnas de dbo.OrdenCompra que ESCRIBE la app de Proveeduría (otro repo, misma
// tabla) y que esta app solo LEE: el mensaje interno para quien aprueba (notaInterna),
// la prioridad, y las observaciones para el proveedor (notaCreador, las que salen en el
// PDF). Proveeduría las crea al vuelo con ALTER TABLE, así que pueden no existir en una
// base que todavía no las tiene; se detectan para no reventar el listado de Aprobación
// con "Invalid column name". Se cachea: el esquema no cambia en caliente (igual criterio
// que `plantillaTieneTipo`).
let colsOrdenProveeduria: string[] | null = null;
async function columnasProveeduriaOrden(pool: sql.ConnectionPool): Promise<string[]> {
  if (colsOrdenProveeduria) return colsOrdenProveeduria;
  try {
    const r = await pedir(pool).query(
      "SELECT COL_LENGTH('dbo.OrdenCompra','notaCreador') AS nc, COL_LENGTH('dbo.OrdenCompra','notaInterna') AS ni, COL_LENGTH('dbo.OrdenCompra','prioridad') AS pr",
    );
    const row = r.recordset[0] ?? {};
    const cols: string[] = [];
    if (row.nc != null) cols.push("notaCreador");
    if (row.ni != null) cols.push("notaInterna");
    if (row.pr != null) cols.push("prioridad");
    colsOrdenProveeduria = cols;
  } catch {
    colsOrdenProveeduria = [];
  }
  return colsOrdenProveeduria;
}
const COLS_ORDEN_DET = `d.idOrdenCompraDet, d.idOrdenCompra, d.idPedidoCompraDet, d.lineNum, d.tipoLinea,
  d.itemNo, d.variantCode, d.descripcion, d.quantity, d.quantityRecibida, d.quantityFacturada,
  d.unitOfMeasureCode, d.locationCode, d.directUnitCost, d.vatPct, d.lineDiscountPct,
  d.jobNo, d.taskNo, d.chargeNo, d.chargeMethod`;

/** Todas las órdenes vivas, o solo las de ciertos estados.
 *
 *  El filtro existe para la primera carga de Aprobación: en producción son 634
 *  órdenes con 2 049 líneas (~2,7 MB) para mostrar las 7 pendientes. Con el filtro
 *  esa primera petición baja a lo que de verdad se ve, y el resto llega después. */
export async function listOrdenes(opts?: { estados?: string[] }): Promise<Orden[]> {
  await ensureEstados();
  const pool = await getPool();
  // Los ids salen del mapa que acaba de llenar `ensureEstados`, así que el IN va con
  // números nuestros, no con texto de afuera.
  const ids = (opts?.estados ?? [])
    .map((c) => estadoNombreToId?.get(NOMBRE_POR_CODIGO[c] ?? c) ?? null)
    .filter((x): x is number => typeof x === "number");
  const soloEstados = opts?.estados?.length ? ` AND idEstado IN (${ids.join(",") || "-1"})` : "";
  const soloEstadosDet = opts?.estados?.length ? ` AND oc.idEstado IN (${ids.join(",") || "-1"})` : "";
  // Comentario/prioridad de Proveeduría: solo las que existan en esta base (ver arriba).
  const extraCab = await columnasProveeduriaOrden(pool);
  const colsCab = extraCab.length ? `${COLS_ORDEN}, ${extraCab.join(", ")}` : COLS_ORDEN;
  // Cabecera y líneas son independientes: se piden a la vez (ver listPedidos).
  const [h, d] = await Promise.all([
    pedir(pool).query(`SELECT ${colsCab} FROM dbo.OrdenCompra WHERE esEliminada = 0${soloEstados} ORDER BY idOrdenCompra DESC`),
    pedir(pool).query(`SELECT ${COLS_ORDEN_DET},
             -- Consumo inmediato: la TAREA (Job Task) puede venir en NULL si la orden se
             -- armó desde la app de proveeduría (otro repo, mismas tablas), que no copia
             -- la tarea del pedido. Sin tarea, BC no puede consumir contra el proyecto y
             -- el material entra a inventario. Se hereda de la línea de pedido origen.
             COALESCE(d.taskNo, pd.taskNo) AS taskNoEfectivo,
             -- La VARIANTE se pierde igual que la tarea: el pedido la trae (la eligió
             -- ingeniería) y la orden de proveeduría la deja en NULL. Sin variante, BC
             -- rechaza el lanzamiento: "Variant Code must have a value in Purchase Line"
             -- (casos CP-005149 y CP-004973, 24/08/2026). Se hereda de la línea origen.
             COALESCE(d.variantCode, pd.variantCode) AS variantCodeEfectivo,
             -- El PED-… que originó la línea. Sin esto la app pintaba TODA orden como
             -- "Compra directa · sin solicitud de origen" aunque naciera de un pedido.
             pc.pedidoNo AS pedidoNoOrigen,
             -- El COMENTARIO que el solicitante le escribió a la línea ("marca X",
             -- "sin filo"). La orden no lo copia: se hereda del pedido origen para que
             -- se siga leyendo después de armada la orden, que es cuando se compra.
             pd.notaCreador AS notaPedidoOrigen,
             -- La OBRA de la línea, heredada del pedido origen. Mismo compat que
             -- mapPedido: en líneas viejas de material la obra viajaba en locationCode
             -- (la columna obra existía sin usarse) y de último cae a la del pedido.
             COALESCE(pd.obra, CASE WHEN ISNULL(pc.tipoSolicitud,'material') = 'material'
                                    THEN COALESCE(NULLIF(pd.locationCode,''), pc.obra) END) AS obraOrigen,
             -- Tipo del pedido origen: si es 'activo', la línea compra un ACTIVO FIJO y
             -- en BC va como línea tipo "Activo fijo" (su itemNo es el N.º del activo).
             pc.tipoSolicitud AS tipoSolicitudOrigen,
             -- La MÁQUINA del pedido origen (repuesto de consumo directo). La orden no
             -- la persiste: se hereda para poder escribirla en la línea de BC
             -- (GomEqp Machine No.) al lanzar el pedido.
             pc.maquinaNo AS maquinaOrigen
      FROM dbo.OrdenCompraDet d
      JOIN dbo.OrdenCompra oc ON oc.idOrdenCompra = d.idOrdenCompra AND oc.esEliminada = 0${soloEstadosDet}
      LEFT JOIN dbo.PedidoCompraDet pd ON pd.idPedidoCompraDet = d.idPedidoCompraDet
      LEFT JOIN dbo.PedidoCompra pc ON pc.idPedidoCompra = pd.idPedidoCompra
      ORDER BY d.idOrdenCompraDet`),
  ]);
  const porOrden = porCabecera(d.recordset, "idOrdenCompra");
  return h.recordset.map((o) => mapOrden(o, porOrden.get(o.idOrdenCompra) ?? []));
}

export async function getOrden(id: number): Promise<Orden | null> {
  await ensureEstados();
  const pool = await getPool();
  // Las dos a la vez (ver getPedido).
  const [h, d] = await Promise.all([
    pedir(pool).input("id", sql.Int, id).query("SELECT * FROM dbo.OrdenCompra WHERE idOrdenCompra=@id"),
    pedir(pool).input("id", sql.Int, id).query(`SELECT d.*,
             -- Consumo inmediato: la TAREA (Job Task) puede venir en NULL si la orden se
             -- armó desde la app de proveeduría (otro repo, mismas tablas), que no copia
             -- la tarea del pedido. Sin tarea, BC no puede consumir contra el proyecto y
             -- el material entra a inventario. Se hereda de la línea de pedido origen.
             COALESCE(d.taskNo, pd.taskNo) AS taskNoEfectivo,
             -- La VARIANTE se pierde igual que la tarea: el pedido la trae (la eligió
             -- ingeniería) y la orden de proveeduría la deja en NULL. Sin variante, BC
             -- rechaza el lanzamiento: "Variant Code must have a value in Purchase Line"
             -- (casos CP-005149 y CP-004973, 24/08/2026). Se hereda de la línea origen.
             COALESCE(d.variantCode, pd.variantCode) AS variantCodeEfectivo,
             -- El PED-… que originó la línea. Sin esto la app pintaba TODA orden como
             -- "Compra directa · sin solicitud de origen" aunque naciera de un pedido.
             pc.pedidoNo AS pedidoNoOrigen,
             -- El COMENTARIO que el solicitante le escribió a la línea ("marca X",
             -- "sin filo"). La orden no lo copia: se hereda del pedido origen para que
             -- se siga leyendo después de armada la orden, que es cuando se compra.
             pd.notaCreador AS notaPedidoOrigen,
             -- La OBRA de la línea, heredada del pedido origen. Mismo compat que
             -- mapPedido: en líneas viejas de material la obra viajaba en locationCode
             -- (la columna obra existía sin usarse) y de último cae a la del pedido.
             COALESCE(pd.obra, CASE WHEN ISNULL(pc.tipoSolicitud,'material') = 'material'
                                    THEN COALESCE(NULLIF(pd.locationCode,''), pc.obra) END) AS obraOrigen,
             -- Tipo del pedido origen: si es 'activo', la línea compra un ACTIVO FIJO y
             -- en BC va como línea tipo "Activo fijo" (su itemNo es el N.º del activo).
             pc.tipoSolicitud AS tipoSolicitudOrigen,
             -- La MÁQUINA del pedido origen (repuesto de consumo directo). La orden no
             -- la persiste: se hereda para poder escribirla en la línea de BC
             -- (GomEqp Machine No.) al lanzar el pedido.
             pc.maquinaNo AS maquinaOrigen
      FROM dbo.OrdenCompraDet d
      LEFT JOIN dbo.PedidoCompraDet pd ON pd.idPedidoCompraDet = d.idPedidoCompraDet
      LEFT JOIN dbo.PedidoCompra pc ON pc.idPedidoCompra = pd.idPedidoCompra
      WHERE d.idOrdenCompra = @id
      ORDER BY d.idOrdenCompraDet`),
  ]);
  if (!h.recordset.length) return null;
  return mapOrden(h.recordset[0], d.recordset);
}

function mapOrden(o: any, lineas: any[]): Orden {
  return {
    id: String(o.idOrdenCompra), numero: o.ordenNo ?? "", proveedorId: o.proveedorNo ?? "",
    // proveedorNo/Nombre son los que usa el flujo de lanzar a BC y la vista de aprobación.
    // Sin esto quedaban undefined -> "sin proveedor" -> la orden se lanzaba local, nunca a BC.
    proveedorNo: o.proveedorNo ?? undefined, proveedorNombre: o.proveedorNombre ?? undefined,
    fecha: (o.fechaEmision?.toISOString?.() ?? o.fechaCreacion?.toISOString?.() ?? "").slice(0, 10),
    currencyCode: o.currencyCode ?? "",
    estado: (codigoDeId(o.idEstado) ?? "abierto") as Orden["estado"],
    versionesArchivadas: Number(o.versionesArchivadas ?? 0),
    // Lo que escribió Proveeduría en la orden (solo lectura acá). Son columnas
    // opcionales: si la base no las tiene, `o.*` viene undefined y se leen vacías /
    // "normal" —lo mismo que Proveeduría cuando falta la columna—.
    observaciones: o.notaCreador || undefined,   // para el proveedor; sale en el PDF
    notaInterna: o.notaInterna || undefined,      // mensaje para quien aprueba; nunca en el PDF
    prioridad: (o.prioridad === "alta" || o.prioridad === "urgente" ? o.prioridad : "normal") as Prioridad,
    bcNumber: o.bcNo || undefined,           // Nº del Pedido en BC (para relanzar/recibir/facturar)
    // Link al Pedido en BC. Se arma acá, del N.º, para TODA orden que tenga pedido: la
    // base no lo guarda y el que crea el pedido (Proveeduría o esta app al lanzar) no
    // siempre lo dejó, así que «Abrir en BC» no aparecía en producción (CP-005143).
    bcDeepLink: o.bcNo ? bcDeepLinkPedido(String(o.bcNo)) : undefined,
    lineas: lineas.map((l): OrdenLinea => ({
      id: String(l.idOrdenCompraDet), lineNo: Number(l.lineNum ?? 0) || undefined,
      tipo: (l.tipoLinea === "cargo" ? "cargo" : "articulo"),
      // La variante se hereda del pedido si la orden no la trae (ver el COALESCE del
      // query): sin ella BC rechaza el lanzamiento.
      articuloId: l.itemNo ?? undefined, variantCode: (l.variantCodeEfectivo ?? l.variantCode) ?? undefined, pedidoLineaId: l.idPedidoCompraDet ? String(l.idPedidoCompraDet) : undefined,
      pedidoNumero: l.pedidoNoOrigen ?? undefined, obra: l.obraOrigen ?? undefined,
      notaPedido: l.notaPedidoOrigen ?? undefined,
      maquinaNo: l.maquinaOrigen ?? undefined,
      esActivo: l.tipoSolicitudOrigen === "activo" || undefined,
      descripcion: l.descripcion ?? "", cantidad: Number(l.quantity ?? 0),
      unidad: l.unitOfMeasureCode ?? "", almacen: l.locationCode ?? "", precioUnitario: Number(l.directUnitCost ?? 0),
      ivaPct: Number(l.vatPct ?? 0), descuentoPct: Number(l.lineDiscountPct ?? 0) || undefined,
      proyecto: l.jobNo ?? undefined, taskNo: (l.taskNoEfectivo ?? l.taskNo) ?? undefined,
      chargeNo: l.chargeNo ?? undefined, chargeMethod: l.chargeMethod ?? undefined,
      cantidadRecibida: Number(l.quantityRecibida ?? 0), cantidadFacturada: Number(l.quantityFacturada ?? 0),
    })),
  };
}

export interface NewOrdenDB {
  proveedorNo: string; proveedorNombre?: string; currencyCode: string; usuario: string; rol: Role;
  lineas: {
    tipoLinea: string; itemNo?: string; variantCode?: string; idPedidoCompraDet?: number; descripcion: string; cantidad: number;
    unidad: string; almacen: string; precioUnitario: number; ivaPct: number; descuentoPct?: number; jobNo?: string; taskNo?: string;
    chargeNo?: string; chargeMethod?: string; // solo líneas tipo "cargo": tipo (Item Charge BC) y método de asignación
  }[];
}

export async function createOrden(input: NewOrdenDB): Promise<number> {
  const pool = await getPool();
  const idAbierto = await idDeEstado("abierto");
  const tx = new sql.Transaction(pool); await tx.begin();
  try {
    const max = await pedir(tx).query("SELECT MAX(CAST(SUBSTRING(ordenNo,4,20) AS INT)) AS m FROM dbo.OrdenCompra WHERE ordenNo LIKE 'CP-%'");
    const numero = "CP-" + String((max.recordset[0].m ?? 0) + 1).padStart(6, "0");
    const ins = await pedir(tx)
      .input("idEstado", sql.Int, idAbierto)
      .input("ordenNo", sql.NVarChar(50), numero)
      .input("proveedorNo", sql.NVarChar(20), input.proveedorNo)
      .input("proveedorNombre", sql.NVarChar(150), input.proveedorNombre ?? null)
      .input("currencyCode", sql.NVarChar(10), input.currencyCode || null)
      .input("creadoPor", sql.NVarChar(100), input.usuario)
      .query(`INSERT dbo.OrdenCompra (idEstado,ordenNo,proveedorNo,proveedorNombre,currencyCode,fechaEmision,esEliminada,fechaCreacion,creadoPor)
              OUTPUT INSERTED.idOrdenCompra
              VALUES (@idEstado,@ordenNo,@proveedorNo,@proveedorNombre,@currencyCode,CAST(getdate() AS date),0,getdate(),@creadoPor)`);
    const idOrden = ins.recordset[0].idOrdenCompra as number;

    let line = 10000;
    for (const l of input.lineas) {
      await pedir(tx)
        .input("idOrdenCompra", sql.Int, idOrden)
        .input("idPedidoCompraDet", sql.Int, l.idPedidoCompraDet ?? null)
        .input("lineNum", sql.Int, line)
        .input("tipoLinea", sql.NVarChar(30), l.tipoLinea)
        .input("descripcion", sql.NVarChar(250), l.descripcion)
        .input("itemNo", sql.NVarChar(50), l.itemNo ?? null)
        .input("variantCode", sql.NVarChar(20), l.variantCode ?? null)
        .input("unitOfMeasureCode", sql.NVarChar(20), l.unidad)
        .input("locationCode", sql.NVarChar(20), l.almacen)
        .input("quantity", sql.Decimal(18, 4), l.cantidad)
        .input("directUnitCost", sql.Decimal(18, 4), l.precioUnitario)
        .input("vatPct", sql.Decimal(9, 4), l.ivaPct)
        .input("lineDiscountPct", sql.Decimal(9, 4), l.descuentoPct ?? 0)
        .input("jobNo", sql.NVarChar(20), l.jobNo ?? null)
        .input("taskNo", sql.NVarChar(LARGO_TAREA), l.taskNo ?? null)
        // Cargo de producto: tipo (Item Charge de BC) + método de asignación. Sin esto,
        // el cargo se lanzaba a BC sin tipo y BC lo rechazaba ("El cargo no tiene tipo").
        .input("chargeNo", sql.NVarChar(20), l.chargeNo ?? null)
        .input("chargeMethod", sql.NVarChar(20), l.chargeMethod ?? null)
        .input("creadoPor", sql.NVarChar(100), input.usuario)
        .query(`INSERT dbo.OrdenCompraDet (idOrdenCompra,idPedidoCompraDet,lineNum,tipoLinea,descripcion,itemNo,variantCode,unitOfMeasureCode,locationCode,quantity,quantityRecibida,quantityFacturada,directUnitCost,vatPct,lineDiscountPct,jobNo,taskNo,chargeNo,chargeMethod,fechaCreacion,creadoPor)
                VALUES (@idOrdenCompra,@idPedidoCompraDet,@lineNum,@tipoLinea,@descripcion,@itemNo,@variantCode,@unitOfMeasureCode,@locationCode,@quantity,0,0,@directUnitCost,@vatPct,@lineDiscountPct,@jobNo,@taskNo,@chargeNo,@chargeMethod,getdate(),@creadoPor)`);
      // descontar saldo del pedido origen
      if (l.idPedidoCompraDet) {
        await pedir(tx).input("id", sql.Int, l.idPedidoCompraDet).input("q", sql.Decimal(18, 4), l.cantidad)
          .query("UPDATE dbo.PedidoCompraDet SET quantityOrdenado = ISNULL(quantityOrdenado,0) + @q WHERE idPedidoCompraDet=@id");
      }
      line += 10000;
    }
    // Avanzar el estado del PEDIDO origen a "en_orden" cuando TODAS sus líneas ya
    // quedaron ordenadas (mismo criterio que el modo demo). Antes el estado del
    // pedido no se tocaba en SQL → "mis solicitudes" y la matriz quedaban viejas.
    // Estos ids se interpolan en el IN (…) de abajo, así que el filtro tiene que
    // garantizar enteros de verdad: !!x dejaba pasar cualquier cosa truthy.
    const detIds = input.lineas.map((l) => l.idPedidoCompraDet).filter((x): x is number => Number.isInteger(x));
    if (detIds.length) {
      const idEnOrden = await idDeEstado("en_orden");
      const peds = await pedir(tx).query(
        `SELECT DISTINCT idPedidoCompra FROM dbo.PedidoCompraDet WHERE idPedidoCompraDet IN (${detIds.join(",")})`,
      );
      for (const row of peds.recordset) {
        const idPed = row.idPedidoCompra as number;
        const saldo = await pedir(tx).input("p", sql.Int, idPed).query(
          "SELECT COUNT(*) AS pend FROM dbo.PedidoCompraDet WHERE idPedidoCompra=@p AND ISNULL(quantityOrdenado,0) < quantitySolicitado - 0.0001",
        );
        if (Number(saldo.recordset[0].pend) === 0) {
          await pedir(tx).input("p", sql.Int, idPed).input("e", sql.Int, idEnOrden)
            .query("UPDATE dbo.PedidoCompra SET idEstado=@e, fechaModificacion=getdate() WHERE idPedidoCompra=@p");
        }
      }
    }
    await logMov(tx, { entidad: "orden", idEntidad: idOrden, documentoNo: numero, tipoMovimiento: "creado", estadoNuevo: "abierto", usuario: input.usuario, rol: input.rol });
    await tx.commit();
    return idOrden;
  } catch (e) {
    await tx.rollback();
    throw e;
  }
}

// `tipoMovimiento` explícito: normalmente el tipo se DERIVA del estado, pero para
// registrar un FALLO (ej. BC rechazó el lanzamiento) el estado no cambia y hace falta
// decir qué pasó — si no, el historial mostraría "Enviado a aprobación" con el error
// pegado, que se lee al revés.
export async function setOrdenEstado(id: number, estado: string, usuario: string, rol: Role, motivo?: string, bcNumber?: string, tipoMovimiento?: string) {
  const pool = await getPool();
  const prev = await pedir(pool).input("id", sql.Int, id).query("SELECT idEstado, ordenNo FROM dbo.OrdenCompra WHERE idOrdenCompra=@id");
  const idEstado = await idDeEstado(estado);
  // Si BC devolvió el Nº del pedido, lo guardamos en bcNo (una vez creado en BC,
  // el reintento solo relanza y la recepción/factura ya lo encuentran).
  const req = pedir(pool).input("id", sql.Int, id).input("e", sql.Int, idEstado).input("u", sql.NVarChar(100), usuario);
  let setBc = "";
  if (bcNumber) { req.input("bcno", sql.NVarChar(20), bcNumber); setBc = ", bcNo=@bcno, syncedToBc=1"; }
  // bcNumber = "" (string vacío, no undefined) = DESLIGAR el pedido de BC: se usa
  // cuando BC ya no tiene ese pedido (eliminado/archivado/registrado), para que el
  // próximo "Aprobar y lanzar" cree uno nuevo en vez de relanzar un fantasma.
  else if (bcNumber === "") setBc = ", bcNo=NULL, syncedToBc=0";
  await req.query(`UPDATE dbo.OrdenCompra SET idEstado=@e, fechaModificacion=getdate(), modificadoPor=@u${setBc} WHERE idOrdenCompra=@id`);
  const tipo = tipoMovimiento
    ?? (estado === "pendiente_aprobacion" ? "enviado_aprobacion" : estado === "lanzado" ? "aprobado_lanzado" : estado === "abierto" ? "reabierto" : estado);
  const tx = new sql.Transaction(pool); await tx.begin();
  await logMov(tx, { entidad: "orden", idEntidad: id, documentoNo: prev.recordset[0]?.ordenNo ?? "", tipoMovimiento: tipo, estadoAnterior: codigoDeId(prev.recordset[0]?.idEstado), estadoNuevo: estado, detalle: motivo ? `Motivo: ${motivo}` : undefined, usuario, rol });
  await tx.commit();
}

// Las órdenes que tienen pedido en BC, livianas (sin líneas): lo que necesita la
// sincronización de estado contra BC, que corre seguido y no debe cargar todo.
export async function listOrdenesConBc(): Promise<{ id: number; numero: string; bcNumber: string; estado: string }[]> {
  await ensureEstados();
  const pool = await getPool();
  const r = await pedir(pool).query("SELECT idOrdenCompra, ordenNo, bcNo, idEstado FROM dbo.OrdenCompra WHERE esEliminada=0 AND bcNo IS NOT NULL AND bcNo <> ''");
  return r.recordset.map((o) => ({ id: Number(o.idOrdenCompra), numero: o.ordenNo ?? "", bcNumber: String(o.bcNo), estado: codigoDeId(o.idEstado) ?? "abierto" }));
}

// Pone la orden en el estado que BC dice que tiene el pedido y lo deja en la bitácora
// como `sincronizado_bc`, con el porqué. Es aparte de setOrdenEstado porque no lo
// escribe una persona: no toca bcNo, el detalle va limpio (no es un "Motivo:") y el
// UPDATE exige que la orden SIGA en el estado que se leyó (`esperadoActual`): la
// sincronización corre desde cada pantalla abierta, y si otra ya la corrigió no hay
// que escribir dos veces ni duplicar el movimiento. Devuelve si escribió.
export async function corregirEstadoPorBc(id: number, esperadoActual: string, estado: string, detalle: string, usuario: string, rol: Role): Promise<boolean> {
  await ensureEstados();
  const pool = await getPool();
  const idNuevo = await idDeEstado(estado);
  if (idNuevo == null) return false;
  const prev = await pedir(pool).input("id", sql.Int, id).query("SELECT ordenNo FROM dbo.OrdenCompra WHERE idOrdenCompra=@id");
  if (!prev.recordset.length) return false;
  // El estado previo se compara por NOMBRE, no por id: dbo.Estado tiene el mismo
  // nombre repetido con dos ids (SBX al 3/9/2026), y una orden puede llevar cualquiera.
  const upd = await pedir(pool).input("id", sql.Int, id).input("e", sql.Int, idNuevo)
    .input("prevNombre", sql.NVarChar(50), NOMBRE_POR_CODIGO[esperadoActual] ?? esperadoActual).input("u", sql.NVarChar(100), usuario)
    .query(`UPDATE dbo.OrdenCompra SET idEstado=@e, fechaModificacion=getdate(), modificadoPor=@u
            WHERE idOrdenCompra=@id AND idEstado IN (SELECT idEstado FROM dbo.Estado WHERE modulo='Compras' AND estado=@prevNombre)`);
  if (!(upd.rowsAffected?.[0] > 0)) return false;
  const tx = new sql.Transaction(pool); await tx.begin();
  await logMov(tx, { entidad: "orden", idEntidad: id, documentoNo: prev.recordset[0]?.ordenNo ?? "", tipoMovimiento: "sincronizado_bc", estadoAnterior: esperadoActual, estadoNuevo: estado, detalle, usuario, rol });
  await tx.commit();
  return true;
}

// ----------------------------------------------------------------- RECEPCIONES
export interface NewRecepcionDB {
  idOrdenCompra: number; numeroFactura: string; fechaFactura: string; fechaRecepcion: string; fechaRegistro: string;
  total: number; usuario: string; rol: Role;
  lineas: { idOrdenCompraDet: number; cantidadRecibida: number; precioFactura?: number }[];
}

export async function createRecepcion(input: NewRecepcionDB): Promise<number> {
  const pool = await getPool();
  const tx = new sql.Transaction(pool); await tx.begin();
  // MODO 2: si la factura viene EN REVISIÓN (sin número), solo se recibe el
  // material; NO se sube lo facturado ni se cierra la orden. Kattya registra
  // la factura después vía setRecepcionFactura.
  const enRevision = !String(input.numeroFactura ?? "").trim();
  try {
    const ord = await pedir(tx).input("id", sql.Int, input.idOrdenCompra).query("SELECT ordenNo FROM dbo.OrdenCompra WHERE idOrdenCompra=@id");
    const ordenNo = ord.recordset[0]?.ordenNo ?? "";
    const max = await pedir(tx).query("SELECT MAX(CAST(SUBSTRING(recepcionNo,5,20) AS INT)) AS m FROM dbo.RecepcionCompra WHERE recepcionNo LIKE 'REC-%'");
    const numero = "REC-" + String((max.recordset[0].m ?? 0) + 1).padStart(6, "0");
    const ins = await pedir(tx)
      .input("idOrdenCompra", sql.Int, input.idOrdenCompra)
      .input("recepcionNo", sql.NVarChar(50), numero)
      .input("numeroFactura", sql.NVarChar(40), input.numeroFactura)
      .input("fechaFactura", sql.Date, input.fechaFactura)
      .input("fechaRecepcion", sql.Date, input.fechaRecepcion)
      .input("fechaRegistro", sql.Date, input.fechaRegistro)
      .input("total", sql.Decimal(18, 2), input.total)
      .input("creadoPor", sql.NVarChar(100), input.usuario)
      .query(`INSERT dbo.RecepcionCompra (idOrdenCompra,recepcionNo,numeroFactura,fechaFactura,fechaRecepcion,fechaRegistro,total,esEliminada,fechaCreacion,creadoPor)
              OUTPUT INSERTED.idRecepcionCompra
              VALUES (@idOrdenCompra,@recepcionNo,@numeroFactura,@fechaFactura,@fechaRecepcion,@fechaRegistro,@total,0,getdate(),@creadoPor)`);
    const idRec = ins.recordset[0].idRecepcionCompra as number;

    let line = 10000;
    for (const l of input.lineas) {
      await pedir(tx)
        .input("idRecepcionCompra", sql.Int, idRec)
        .input("idOrdenCompraDet", sql.Int, l.idOrdenCompraDet)
        .input("lineNum", sql.Int, line)
        .input("quantityRecibida", sql.Decimal(18, 4), l.cantidadRecibida)
        .input("precioFactura", sql.Decimal(18, 4), l.precioFactura ?? null)
        .input("creadoPor", sql.NVarChar(100), input.usuario)
        .query(`INSERT dbo.RecepcionCompraDet (idRecepcionCompra,idOrdenCompraDet,lineNum,quantityRecibida,precioFactura,fechaCreacion,creadoPor)
                VALUES (@idRecepcionCompra,@idOrdenCompraDet,@lineNum,@quantityRecibida,@precioFactura,getdate(),@creadoPor)`);
      // acumular en la orden (en revisión: solo recibida, la facturada se sube al registrar la factura)
      await pedir(tx).input("id", sql.Int, l.idOrdenCompraDet).input("q", sql.Decimal(18, 4), l.cantidadRecibida)
        .query(`UPDATE dbo.OrdenCompraDet SET quantityRecibida=ISNULL(quantityRecibida,0)+@q${enRevision ? "" : ", quantityFacturada=ISNULL(quantityFacturada,0)+@q"} WHERE idOrdenCompraDet=@id`);
      line += 10000;
    }
    // ¿orden completa?
    const saldo = await pedir(tx).input("id", sql.Int, input.idOrdenCompra)
      .query("SELECT SUM(quantity - ISNULL(quantityRecibida,0)) AS pend FROM dbo.OrdenCompraDet WHERE idOrdenCompra=@id AND tipoLinea='articulo'");
    // En revisión NO cierra la orden: queda pendiente de factura hasta que Kattya la registre.
    const completa = !enRevision && Number(saldo.recordset[0].pend ?? 0) <= 0;
    if (completa) {
      const idComp = await idDeEstado("completado");
      await pedir(tx).input("id", sql.Int, input.idOrdenCompra).input("e", sql.Int, idComp)
        .query("UPDATE dbo.OrdenCompra SET idEstado=@e WHERE idOrdenCompra=@id");
    }
    const detMov = enRevision ? "Recepción (factura en revisión)" : `Factura ${input.numeroFactura}`;
    await logMov(tx, { entidad: "recepcion", idEntidad: idRec, documentoNo: input.numeroFactura || "(en revisión)", tipoMovimiento: enRevision ? "recibido" : "creado", usuario: input.usuario, rol: input.rol, detalle: detMov });
    await logMov(tx, { entidad: "orden", idEntidad: input.idOrdenCompra, documentoNo: ordenNo, tipoMovimiento: completa ? "recepcion_total" : "recepcion_parcial", estadoNuevo: completa ? "completado" : undefined, usuario: input.usuario, rol: input.rol, detalle: detMov });
    await tx.commit();
    return idRec;
  } catch (e) {
    await tx.rollback();
    throw e;
  }
}

// MODO 2 — Kattya registra la factura de una recepción que estaba EN REVISIÓN.
// Marca el número de factura, sube lo FACTURADO de la orden (= lo recibido en
// esa recepción) y cierra la orden si ya quedó todo recibido.
export async function setRecepcionFactura(idRec: number, numeroFactura: string, usuario: string, rol: Role): Promise<void> {
  const num = String(numeroFactura ?? "").trim();
  if (!num) throw new Error("El número de factura es obligatorio.");
  const pool = await getPool();
  const tx = new sql.Transaction(pool); await tx.begin();
  try {
    const rec = await pedir(tx).input("id", sql.Int, idRec)
      .query("SELECT idOrdenCompra FROM dbo.RecepcionCompra WHERE idRecepcionCompra=@id AND esEliminada=0");
    const row = rec.recordset[0];
    if (!row) throw new Error(`La recepción ${idRec} no existe.`);
    const idOrden = row.idOrdenCompra as number;

    await pedir(tx).input("id", sql.Int, idRec).input("f", sql.NVarChar(40), num)
      .query("UPDATE dbo.RecepcionCompra SET numeroFactura=@f, fechaFactura=ISNULL(fechaFactura,getdate()) WHERE idRecepcionCompra=@id");

    // subir lo FACTURADO de cada línea de la orden por lo que se recibió en esta recepción
    const dets = await pedir(tx).input("id", sql.Int, idRec)
      .query("SELECT idOrdenCompraDet, quantityRecibida FROM dbo.RecepcionCompraDet WHERE idRecepcionCompra=@id");
    for (const d of dets.recordset) {
      await pedir(tx).input("id", sql.Int, d.idOrdenCompraDet).input("q", sql.Decimal(18, 4), d.quantityRecibida)
        .query("UPDATE dbo.OrdenCompraDet SET quantityFacturada=ISNULL(quantityFacturada,0)+@q WHERE idOrdenCompraDet=@id");
    }

    const ord = await pedir(tx).input("id", sql.Int, idOrden).query("SELECT ordenNo FROM dbo.OrdenCompra WHERE idOrdenCompra=@id");
    const ordenNo = ord.recordset[0]?.ordenNo ?? "";
    const saldo = await pedir(tx).input("id", sql.Int, idOrden)
      .query("SELECT SUM(quantity - ISNULL(quantityRecibida,0)) AS pend FROM dbo.OrdenCompraDet WHERE idOrdenCompra=@id AND tipoLinea='articulo'");
    const completa = Number(saldo.recordset[0].pend ?? 0) <= 0;
    if (completa) {
      const idComp = await idDeEstado("completado");
      await pedir(tx).input("id", sql.Int, idOrden).input("e", sql.Int, idComp)
        .query("UPDATE dbo.OrdenCompra SET idEstado=@e WHERE idOrdenCompra=@id");
    }
    await logMov(tx, { entidad: "recepcion", idEntidad: idRec, documentoNo: num, tipoMovimiento: "creado", usuario, rol, detalle: `Factura ${num} registrada (venía de revisión)` });
    await logMov(tx, { entidad: "orden", idEntidad: idOrden, documentoNo: ordenNo, tipoMovimiento: completa ? "recepcion_total" : "recepcion_parcial", estadoNuevo: completa ? "completado" : undefined, usuario, rol, detalle: `Factura ${num}` });
    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }
}

// ----------------------------------------------------------------- listas extra
/** Los dos números del badge de devoluciones de la barra lateral.
 *
 *  Los contaba en JavaScript sobre `listPedidos()` + `listOrdenes()`: la barra lateral
 *  está en TODAS las pantallas de la app (no solo en Compras), así que abrir cualquier
 *  página bajaba las dos tablas enteras con todas sus líneas para mostrar un número.
 *  Es la misma definición que `pedidoTieneDevolucion`: el pedido entero devuelto, o
 *  alguna línea suelta devuelta. */
/**
 * Conteo para el badge de la navegación.
 *
 * `soloDe` acota a las solicitudes de una persona: es lo que necesita quien solo
 * pide material (ver el alcance en lib/compras/guard.ts). Sin él, su badge contaba
 * las devoluciones de TODA la empresa —un número que ni podía ver ni podía
 * arreglar— y de paso le decía cuánto trabajo ajeno había dado vuelta.
 *
 * Las órdenes rechazadas no entran en ese conteo: rechazar es cosa de Aprobación y
 * quien pide material no tiene pantalla donde atenderlas.
 */
export async function contarDevoluciones(
  soloDe?: { username?: string; nombre?: string },
): Promise<{ pedidosDevueltos: number; ordenesRechazadas: number }> {
  await ensureEstados();
  const pool = await getPool();
  const r = await pedir(pool)
    .input("devuelto", sql.NVarChar(50), NOMBRE_POR_CODIGO.devuelto)
    .input("rechazado", sql.NVarChar(50), NOMBRE_POR_CODIGO.rechazado)
    // Mismo criterio que `pedidoEsDelUsuario`: el id estable (username) o, para los
    // pedidos históricos que no lo traen, el nombre del solicitante.
    .input("acotar", sql.Bit, soloDe ? 1 : 0)
    .input("username", sql.NVarChar(200), soloDe?.username ?? "")
    .input("nombre", sql.NVarChar(200), soloDe?.nombre ?? "")
    .query(`
      SELECT
        (SELECT COUNT(*) FROM dbo.PedidoCompra p
          WHERE p.esEliminada = 0
            AND (@acotar = 0
              OR (@username <> '' AND p.creadoPor = @username)
              OR (@nombre <> '' AND p.solicitante = @nombre))
            AND (EXISTS (SELECT 1 FROM dbo.Estado e WHERE e.idEstado = p.idEstado AND e.modulo = 'Compras' AND e.estado = @devuelto)
              OR EXISTS (SELECT 1 FROM dbo.PedidoCompraDet d
                           JOIN dbo.Estado e2 ON e2.idEstado = d.idEstado AND e2.modulo = 'Compras'
                          WHERE d.idPedidoCompra = p.idPedidoCompra AND e2.estado = @devuelto))
        ) AS pedidosDevueltos,
        (SELECT COUNT(*) FROM dbo.OrdenCompra o
           JOIN dbo.Estado e ON e.idEstado = o.idEstado AND e.modulo = 'Compras'
          WHERE o.esEliminada = 0 AND e.estado = @rechazado AND @acotar = 0
        ) AS ordenesRechazadas`);
  const f = r.recordset[0];
  return { pedidosDevueltos: Number(f?.pedidosDevueltos ?? 0), ordenesRechazadas: Number(f?.ordenesRechazadas ?? 0) };
}

export async function listRecepciones(): Promise<Recepcion[]> {
  const pool = await getPool();
  // Cabecera y líneas son independientes: se piden a la vez (ver listPedidos).
  const [h, d] = await Promise.all([
    pedir(pool).query(`SELECT idRecepcionCompra, idOrdenCompra, numeroFactura, total, esParcial, creadoPor,
      fechaFactura, fechaRecepcion, fechaRegistro
      FROM dbo.RecepcionCompra WHERE esEliminada = 0 ORDER BY idRecepcionCompra DESC`),
    pedir(pool).query(`SELECT d.idRecepcionCompra, d.idOrdenCompraDet, d.quantityRecibida, d.precioFactura
      FROM dbo.RecepcionCompraDet d
      JOIN dbo.RecepcionCompra r ON r.idRecepcionCompra = d.idRecepcionCompra AND r.esEliminada = 0
      ORDER BY d.idRecepcionCompraDet`),
  ]);
  const porRecepcion = porCabecera(d.recordset, "idRecepcionCompra");
  return h.recordset.map((r): Recepcion => ({
    id: String(r.idRecepcionCompra), ordenId: String(r.idOrdenCompra), numeroFactura: r.numeroFactura ?? "",
    fechaFactura: (r.fechaFactura?.toISOString?.() ?? "").slice(0, 10),
    fechaRecepcion: (r.fechaRecepcion?.toISOString?.() ?? "").slice(0, 10),
    fechaRegistro: (r.fechaRegistro?.toISOString?.() ?? "").slice(0, 10),
    total: Number(r.total ?? 0), parcial: !!r.esParcial, recibidoPor: r.creadoPor ?? undefined,
    lineas: (porRecepcion.get(r.idRecepcionCompra) ?? [])
      .map((l): RecepcionLinea => ({
        ordenLineaId: String(l.idOrdenCompraDet),
        cantidadRecibida: Number(l.quantityRecibida ?? 0),
        precioFactura: l.precioFactura != null ? Number(l.precioFactura) : undefined,
      })),
  }));
}

const COLS_MOVIMIENTO = `idMovimiento, entidad, idEntidad, documentoNo, tipoMovimiento,
  idEstadoAnterior, idEstadoNuevo, detalle, usuario, rol, fecha`;

interface FilaMovimiento {
  idMovimiento: number; entidad: string; idEntidad: number; documentoNo: string | null;
  tipoMovimiento: string; idEstadoAnterior: number | null; idEstadoNuevo: number | null;
  detalle: string | null; usuario: string; rol: string; fecha: Date | null;
}

function mapMovimiento(m: FilaMovimiento): Movimiento {
  return {
    // `entidad` y `rol` vienen como texto de la base; los valores los escribe esta
    // misma app (ver logMov), así que se estrechan al tipo, igual que `rol`. Sin
    // esto la lista sale como string suelto y no calza con Movimiento[].
    id: String(m.idMovimiento), entidad: m.entidad as Movimiento["entidad"],
    idEntidad: String(m.idEntidad), documentoNo: m.documentoNo ?? "",
    tipoMovimiento: m.tipoMovimiento, estadoAnterior: codigoDeId(m.idEstadoAnterior), estadoNuevo: codigoDeId(m.idEstadoNuevo),
    detalle: m.detalle ?? undefined, usuario: m.usuario, rol: m.rol as Role, fecha: m.fecha?.toISOString() ?? "",
  };
}

/** La rebanada de bitácora que necesitan las LISTAS, y nada más.
 *
 *  Antes la carga inicial se traía dbo.Movimiento entera —miles de filas que crecen
 *  para siempre— para que dos pantallas respondieran dos preguntas muy chicas:
 *    · Mis solicitudes: quién devolvió un pedido (`devolucionInfo`).
 *    · Aprobación: si una orden volvió por BC (`ordenDevueltaPorBc`), que solo mira
 *      órdenes en "Pendiente de aprobación".
 *  La traza completa de un documento la carga su propia pantalla de detalle
 *  (`listMovimientos`), que es donde de verdad se lee. */
export async function listMovimientosResumen() {
  await ensureEstados();
  const pool = await getPool();
  const r = await pedir(pool)
    .input("devuelto", sql.NVarChar(50), NOMBRE_POR_CODIGO.devuelto)
    .input("pendiente", sql.NVarChar(50), NOMBRE_POR_CODIGO.pendiente_aprobacion)
    .query(`SELECT ${COLS_MOVIMIENTO} FROM dbo.Movimiento m
       WHERE (m.entidad = 'pedido' AND m.tipoMovimiento = 'devuelto'
              AND EXISTS (SELECT 1 FROM dbo.PedidoCompra p
                            JOIN dbo.Estado e ON e.idEstado = p.idEstado AND e.modulo = 'Compras'
                           WHERE p.idPedidoCompra = m.idEntidad AND p.esEliminada = 0 AND e.estado = @devuelto))
          OR (m.entidad = 'orden'
              AND EXISTS (SELECT 1 FROM dbo.OrdenCompra o
                            JOIN dbo.Estado e ON e.idEstado = o.idEstado AND e.modulo = 'Compras'
                           WHERE o.idOrdenCompra = m.idEntidad AND o.esEliminada = 0 AND e.estado = @pendiente))
       ORDER BY m.fecha DESC, m.idMovimiento DESC`);
  return r.recordset.map(mapMovimiento);
}

/** Las órdenes que la app de Proveeduría LANZÓ SOLA al enviarlas (menor a ₡210 000
 *  en colones, u Holcim): el histórico «Aprobación automática» de la bandeja.
 *
 *  Va aparte de la carga inicial a propósito: son más de la mitad de las órdenes en
 *  colones y la bitácora del bootstrap se recortó justamente para que no creciera
 *  para siempre. Son renglones de bitácora, no órdenes: la orden (líneas, proveedor,
 *  monto) ya la tiene el store, y la pantalla las cruza por id.
 *
 *  Quién la envió es el `enviado_aprobacion` INMEDIATAMENTE anterior de esa orden
 *  (Proveeduría escribe los dos renglones seguidos; el idMovimiento es correlativo).
 *
 *  UNA fila por orden, la de la ÚLTIMA vez que pasó sola, con `veces`. Holcim pasa
 *  casi siempre dos: al enviarla y cuando Bodega trae la boleta y Proveeduría la
 *  reabre para ajustar la cantidad recibida y la reenvía. Una fila por pasada sacaba
 *  cada orden de Holcim repetida. Todas las pasadas se leen en el historial. */
export async function listOrdenesSinAprobacion(): Promise<OrdenSinAprobacion[]> {
  const pool = await getPool();
  const r = await pedir(pool)
    .input("tipo", sql.NVarChar(50), MOV_APROBACION_AUTOMATICA)
    .query(`SELECT a.idMovimiento, a.idEntidad, a.fecha, a.detalle, e.usuario AS enviadoPor, e.fecha AS enviadoEl
       FROM dbo.Movimiento a
       JOIN dbo.OrdenCompra o ON o.idOrdenCompra = a.idEntidad AND o.esEliminada = 0
       OUTER APPLY (SELECT TOP 1 m.usuario, m.fecha FROM dbo.Movimiento m
                     WHERE m.entidad = 'orden' AND m.idEntidad = a.idEntidad
                       AND m.tipoMovimiento = 'enviado_aprobacion' AND m.idMovimiento < a.idMovimiento
                     ORDER BY m.idMovimiento DESC) e
       WHERE a.entidad = 'orden' AND a.tipoMovimiento = @tipo
       ORDER BY a.fecha DESC, a.idMovimiento DESC`);
  // Vienen de la más nueva a la más vieja: la primera de cada orden es la última pasada.
  const porOrden = new Map<string, OrdenSinAprobacion>();
  for (const f of r.recordset as { idMovimiento: number; idEntidad: number; fecha: Date | null; detalle: string | null; enviadoPor: string | null; enviadoEl: Date | null }[]) {
    const ordenId = String(f.idEntidad);
    const ya = porOrden.get(ordenId);
    if (ya) { ya.veces++; continue; }
    porOrden.set(ordenId, {
      id: String(f.idMovimiento), ordenId, fecha: f.fecha?.toISOString() ?? "",
      detalle: f.detalle ?? "", motivo: motivoSinAprobacion(f.detalle),
      enviadoPor: f.enviadoPor ?? undefined, enviadoEl: f.enviadoEl?.toISOString() ?? undefined,
      veces: 1,
    });
  }
  return [...porOrden.values()];
}

// ----------------------------------------------------------------- MOVIMIENTOS
interface MovIn {
  entidad: "pedido" | "orden" | "recepcion"; idEntidad: number; documentoNo: string;
  tipoMovimiento: string; estadoAnterior?: string; estadoNuevo?: string; detalle?: string; usuario: string; rol: Role;
}
async function logMov(tx: sql.Transaction, m: MovIn) {
  const idAnt = m.estadoAnterior ? await idDeEstado(m.estadoAnterior) : null;
  const idNue = m.estadoNuevo ? await idDeEstado(m.estadoNuevo) : null;
  await pedir(tx)
    .input("entidad", sql.NVarChar(20), m.entidad)
    .input("idEntidad", sql.Int, m.idEntidad)
    .input("documentoNo", sql.NVarChar(50), m.documentoNo)
    .input("tipoMovimiento", sql.NVarChar(50), m.tipoMovimiento)
    .input("idEstadoAnterior", sql.Int, idAnt)
    .input("idEstadoNuevo", sql.Int, idNue)
    .input("detalle", sql.NVarChar(sql.MAX), m.detalle ?? null)
    .input("usuario", sql.NVarChar(100), m.usuario)
    .input("rol", sql.NVarChar(20), m.rol)
    .query(`INSERT dbo.Movimiento (entidad,idEntidad,documentoNo,tipoMovimiento,idEstadoAnterior,idEstadoNuevo,detalle,usuario,rol,fecha)
            VALUES (@entidad,@idEntidad,@documentoNo,@tipoMovimiento,@idEstadoAnterior,@idEstadoNuevo,@detalle,@usuario,@rol,getdate())`);
}

export async function listMovimientos(entidad: string, idEntidad: number) {
  await ensureEstados();
  const pool = await getPool();
  const r = await pedir(pool).input("e", sql.NVarChar(20), entidad).input("id", sql.Int, idEntidad)
    .query(`SELECT ${COLS_MOVIMIENTO} FROM dbo.Movimiento WHERE entidad=@e AND idEntidad=@id ORDER BY fecha DESC, idMovimiento DESC`);
  return r.recordset.map(mapMovimiento);
}

/* ============================================================================
   Plantillas de solicitud (dbo.PlantillaSolicitud). Compartidas; el front
   filtra por creadoPor. Las líneas se guardan como JSON (code+cantidad+obra).
   ============================================================================ */

export type PlantillaLineaDB = { code: string; descripcion?: string; cantidad: number; unidad?: string; obraCodigo: string; variantCode?: string; variantNombre?: string };
export type TipoPlantilla = "general" | "bodega";
export type Plantilla = { id: number; nombre: string; creadoPor: string; idClasificacion: number | null; tipo: TipoPlantilla; lineas: PlantillaLineaDB[]; fechaCreacion: string };

function parseLineas(json: string): PlantillaLineaDB[] {
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

// ¿Existe ya la columna dbo.PlantillaSolicitud.tipo? (migración sql/plantilla_tipo.sql).
// Permite que el código funcione con o sin la columna, sin romper el listado.
async function plantillaTieneTipo(pool: sql.ConnectionPool): Promise<boolean> {
  try {
    const r = await pedir(pool).query("SELECT COL_LENGTH('dbo.PlantillaSolicitud','tipo') AS c");
    return r.recordset[0]?.c != null;
  } catch { return false; }
}
// tipo efectivo: el guardado, o inferido (sin clasificación ⇒ bodega) para filas viejas.
const tipoEfectivo = (tipo: unknown, idClas: number | null): TipoPlantilla =>
  tipo === "bodega" ? "bodega" : tipo === "general" ? "general" : (idClas == null ? "bodega" : "general");

export async function listPlantillas(): Promise<Plantilla[]> {
  const pool = await getPool();
  const hasTipo = await plantillaTieneTipo(pool);
  const cols = `idPlantillaSolicitud, nombre, creadoPor, idClasificacion, lineasJson, fechaCreacion${hasTipo ? ", tipo" : ""}`;
  const r = await pedir(pool).query(
    `SELECT ${cols} FROM dbo.PlantillaSolicitud WHERE esEliminada = 0 ORDER BY nombre`
  );
  return r.recordset.map((row) => {
    const idClas = row.idClasificacion ?? null;
    return {
      id: row.idPlantillaSolicitud,
      nombre: row.nombre,
      creadoPor: row.creadoPor,
      idClasificacion: idClas,
      tipo: tipoEfectivo(hasTipo ? row.tipo : undefined, idClas),
      lineas: parseLineas(row.lineasJson),
      fechaCreacion: row.fechaCreacion?.toISOString?.() ?? "",
    };
  });
}

export async function createPlantilla(input: { nombre: string; creadoPor: string; tipo?: TipoPlantilla; idClasificacion?: number | null; lineas: PlantillaLineaDB[] }): Promise<number> {
  const pool = await getPool();
  const hasTipo = await plantillaTieneTipo(pool);
  const lineasJson = JSON.stringify(input.lineas ?? []);
  const idClas = input.idClasificacion ?? null;
  const tipo: TipoPlantilla = input.tipo === "bodega" ? "bodega" : "general";
  // upsert por (nombre, creadoPor): si el mismo usuario reusa el nombre, se actualiza.
  const ex = await pedir(pool)
    .input("nombre", sql.NVarChar(100), input.nombre)
    .input("creadoPor", sql.NVarChar(100), input.creadoPor)
    .query("SELECT idPlantillaSolicitud FROM dbo.PlantillaSolicitud WHERE nombre=@nombre AND creadoPor=@creadoPor AND esEliminada=0");
  if (ex.recordset.length) {
    const id = ex.recordset[0].idPlantillaSolicitud as number;
    const req = pedir(pool)
      .input("id", sql.Int, id)
      .input("idClasificacion", sql.Int, idClas)
      .input("lineasJson", sql.NVarChar(sql.MAX), lineasJson)
      .input("modificadoPor", sql.NVarChar(100), input.creadoPor);
    if (hasTipo) req.input("tipo", sql.NVarChar(15), tipo);
    await req.query(`UPDATE dbo.PlantillaSolicitud SET idClasificacion=@idClasificacion, lineasJson=@lineasJson${hasTipo ? ", tipo=@tipo" : ""}, fechaModificacion=SYSUTCDATETIME(), modificadoPor=@modificadoPor WHERE idPlantillaSolicitud=@id`);
    return id;
  }
  const ins = pedir(pool)
    .input("nombre", sql.NVarChar(100), input.nombre)
    .input("creadoPor", sql.NVarChar(100), input.creadoPor)
    .input("idClasificacion", sql.Int, idClas)
    .input("lineasJson", sql.NVarChar(sql.MAX), lineasJson);
  if (hasTipo) ins.input("tipo", sql.NVarChar(15), tipo);
  const res = await ins.query(`INSERT dbo.PlantillaSolicitud (nombre, creadoPor, idClasificacion, lineasJson${hasTipo ? ", tipo" : ""}, esEliminada, fechaCreacion) OUTPUT INSERTED.idPlantillaSolicitud VALUES (@nombre,@creadoPor,@idClasificacion,@lineasJson${hasTipo ? ",@tipo" : ""},0,SYSUTCDATETIME())`);
  return res.recordset[0].idPlantillaSolicitud as number;
}

export async function updatePlantilla(id: number, input: { nombre: string; tipo?: TipoPlantilla; idClasificacion?: number | null; lineas: PlantillaLineaDB[]; usuario: string }): Promise<void> {
  const pool = await getPool();
  const hasTipo = await plantillaTieneTipo(pool);
  const tipo: TipoPlantilla = input.tipo === "bodega" ? "bodega" : "general";
  const req = pedir(pool)
    .input("id", sql.Int, id)
    .input("nombre", sql.NVarChar(100), input.nombre)
    .input("idClasificacion", sql.Int, input.idClasificacion ?? null)
    .input("lineasJson", sql.NVarChar(sql.MAX), JSON.stringify(input.lineas ?? []))
    .input("modificadoPor", sql.NVarChar(100), input.usuario || null);
  if (hasTipo) req.input("tipo", sql.NVarChar(15), tipo);
  await req.query(`UPDATE dbo.PlantillaSolicitud SET nombre=@nombre, idClasificacion=@idClasificacion, lineasJson=@lineasJson${hasTipo ? ", tipo=@tipo" : ""}, fechaModificacion=SYSUTCDATETIME(), modificadoPor=@modificadoPor WHERE idPlantillaSolicitud=@id`);
}

export async function deletePlantilla(id: number, usuario: string): Promise<void> {
  const pool = await getPool();
  await pedir(pool)
    .input("id", sql.Int, id)
    .input("modificadoPor", sql.NVarChar(100), usuario || null)
    .query("UPDATE dbo.PlantillaSolicitud SET esEliminada=1, fechaModificacion=SYSUTCDATETIME(), modificadoPor=@modificadoPor WHERE idPlantillaSolicitud=@id");
}

/* ============================================================================
   WBS: etapa -> partida -> sub_partida (maestro de clasificaciones) + matriz.
   "Clasificación" = sub_partida (nivel 1.1.1). Ver db/schema_clasificaciones.sql
   ============================================================================ */
export type WbsEtapa = { id: number; codigo: string; nombre: string };
export type WbsPartida = { id: number; codigo: string; nombre: string; etapaId: number | null };
export type WbsSubPartida = { id: number; codigo: string; nombre: string; partidaId: number | null };
export type Clasificacion = { id: number; nombre: string; partidaId: number | null; subPartidaId: number | null };

export async function listWbs(): Promise<{ etapas: WbsEtapa[]; partidas: WbsPartida[]; subpartidas: WbsSubPartida[]; clasificaciones: Clasificacion[] }> {
  const pool = await getPool();
  // OJO: en esta base, dbo.partida usa la convención "boletas" (idPartida/idEtapa/
  // esActivo) y NO existe dbo.sub_partidas. Aliaseamos las columnas de partida y las
  // clasificaciones cuelgan solo de partida (sin sub-partida).
  const [e, p, c] = await Promise.all([
    pedir(pool).query("SELECT id, codigo, nombre FROM dbo.etapa WHERE activo = 1 ORDER BY codigo"),
    pedir(pool).query("SELECT idPartida AS id, codigo, nombre, idEtapa AS etapa_id FROM dbo.partida WHERE esActivo = 1 ORDER BY codigo"),
    pedir(pool).query("SELECT id, nombre, partida_id, sub_partida_id FROM dbo.clasificacion WHERE activo = 1 ORDER BY nombre"),
  ]);
  return {
    etapas: e.recordset.map((r) => ({ id: r.id, codigo: String(r.codigo ?? ""), nombre: r.nombre ?? "" })),
    partidas: p.recordset.map((r) => ({ id: r.id, codigo: String(r.codigo ?? ""), nombre: r.nombre ?? "", etapaId: r.etapa_id ?? null })),
    subpartidas: [],
    clasificaciones: c.recordset.map((r) => ({ id: r.id, nombre: r.nombre ?? "", partidaId: r.partida_id ?? null, subPartidaId: r.sub_partida_id ?? null })),
  };
}

// Etapas (especialidades) de un ingeniero, por username → dbo.UsuarioEtapa.
// Defensiva: si la tabla aún no existe o el usuario no tiene mapeo, devuelve []
// (la Matriz cae a "Todas las etapas" sin romperse).
export async function etapasDeUsuario(username: string): Promise<number[]> {
  const u = (username ?? "").trim();
  if (!u) return [];
  try {
    const pool = await getPool();
    const r = await pedir(pool).input("u", sql.NVarChar(256), u).query(
      "SELECT ue.idEtapa FROM dbo.UsuarioEtapa ue " +
      "JOIN dbo.Usuario us ON us.idUsuario = ue.idUsuario " +
      "WHERE us.username = @u"
    );
    return r.recordset.map((x) => x.idEtapa as number).filter((n) => n != null);
  } catch {
    return []; // tabla no creada aún / sin mapeo
  }
}

// Crea una clasificación (control del ingeniero) colgando de una partida O de una sub_partida.
export async function createClasificacion(input: { nombre: string; partidaId?: number | null; subPartidaId?: number | null }): Promise<number> {
  const pool = await getPool();
  const nombre = input.nombre.trim();
  const partidaId = input.partidaId ?? null;
  const subPartidaId = input.subPartidaId ?? null;
  if (!nombre) throw new Error("Falta el nombre");
  if ((partidaId == null) === (subPartidaId == null)) throw new Error("Indicá una partida O una sub-partida (una sola)");
  const ins = await pedir(pool)
    .input("nombre", sql.NVarChar(160), nombre)
    .input("partidaId", sql.Int, partidaId)
    .input("subPartidaId", sql.Int, subPartidaId)
    .query("INSERT dbo.clasificacion (nombre, partida_id, sub_partida_id, activo, creado_en) OUTPUT INSERTED.id VALUES (@nombre,@partidaId,@subPartidaId,1,SYSUTCDATETIME())");
  return ins.recordset[0].id as number;
}

// Actualiza una clasificación existente (nombre y padre). Mantiene el XOR
// partida/sub-partida por el CHECK de la tabla. En AdelanteSBX solo hay partida.
export async function updateClasificacion(id: number, input: { nombre: string; partidaId?: number | null; subPartidaId?: number | null }): Promise<void> {
  const pool = await getPool();
  const nombre = input.nombre.trim();
  const partidaId = input.partidaId ?? null;
  const subPartidaId = input.subPartidaId ?? null;
  if (!nombre) throw new Error("Falta el nombre");
  if ((partidaId == null) === (subPartidaId == null)) throw new Error("Indicá una partida O una sub-partida (una sola)");
  await pedir(pool)
    .input("id", sql.Int, id)
    .input("nombre", sql.NVarChar(160), nombre)
    .input("partidaId", sql.Int, partidaId)
    .input("subPartidaId", sql.Int, subPartidaId)
    .query("UPDATE dbo.clasificacion SET nombre=@nombre, partida_id=@partidaId, sub_partida_id=@subPartidaId WHERE id=@id AND activo=1");
}

// Crea una clasificación (sub_partida) bajo una partida; el código se autogenera
// como <codigoPartida>.<siguiente>.
export async function createSubPartida(input: { partidaId: number; nombre: string }): Promise<number> {
  const pool = await getPool();
  const pr = await pedir(pool).input("pid", sql.Int, input.partidaId).query("SELECT codigo FROM dbo.partida WHERE id=@pid");
  if (!pr.recordset.length) throw new Error("Partida no encontrada");
  const pcod = String(pr.recordset[0].codigo);
  const mx = await pedir(pool).input("pid", sql.Int, input.partidaId)
    .query("SELECT MAX(CAST(RIGHT(codigo, CHARINDEX('.', REVERSE(codigo)) - 1) AS INT)) AS m FROM dbo.sub_partidas WHERE partida_id=@pid AND codigo LIKE '%.%.%'");
  const next = (mx.recordset[0].m ?? 0) + 1;
  const codigo = `${pcod}.${next}`;
  const ins = await pedir(pool)
    .input("codigo", sql.VarChar(20), codigo)
    .input("nombre", sql.NVarChar(200), input.nombre)
    .input("pid", sql.Int, input.partidaId)
    .query("INSERT dbo.sub_partidas (codigo, nombre, partida_id, activo, creado_en) OUTPUT INSERTED.id VALUES (@codigo,@nombre,@pid,1,SYSUTCDATETIME())");
  return ins.recordset[0].id as number;
}

export type ObraLite = { idObra: number; numeroObra: string; nombreMostrado: string; areaCosteo: string; proyecto: string };
export async function listObras(): Promise<ObraLite[]> {
  const pool = await getPool();
  const r = await pedir(pool).query("SELECT idObra, numeroObra, nombreMostrado, areaCosteo, proyectoPadre FROM dbo.Obra ORDER BY numeroObra");
  return r.recordset.map((x) => {
    const numero = x.numeroObra ?? "";
    // Proyecto = proyectoPadre si viene, si no el prefijo del código (VN, VC, VB…).
    const prefijo = String(numero).split(/[-.\s]/)[0] || "";
    return { idObra: x.idObra, numeroObra: numero, nombreMostrado: x.nombreMostrado ?? "", areaCosteo: x.areaCosteo ?? "", proyecto: (x.proyectoPadre ?? "") || prefijo };
  });
}

export type MatrizCelda = { idObra: number; idClasificacion: number; estado: string };
/**
 * Celdas de la matriz obra × clasificación, con su estado.
 *
 * `autor` recorta a las solicitudes de UNA persona (un ingeniero de obra que ve solo lo
 * suyo, decisión 2026-10-07). La vista `vw_MatrizObraClasificacion` NO lleva autor, así
 * que para el recorte se replica su MISMO cuerpo acá con el filtro por `creadoPor`
 * (username estable) o `solicitante` (nombre, para pedidos viejos). Sin `autor` se usa la
 * vista tal cual, como siempre. OJO: si cambia la vista en la migración
 * (migrations/2026-08-19_compras_a_pro.sql), cambiar también este SELECT.
 */
export async function matrizCeldas(autor?: { username?: string; nombre?: string }): Promise<MatrizCelda[]> {
  const pool = await getPool();
  if (!autor || (!autor.username && !autor.nombre)) {
    const r = await pedir(pool).query("SELECT idObra, idClasificacion, estado FROM dbo.vw_MatrizObraClasificacion");
    return r.recordset.map((x) => ({ idObra: x.idObra, idClasificacion: x.idClasificacion, estado: x.estado ?? "" }));
  }
  const r = await pedir(pool)
    .input("username", sql.NVarChar(100), autor.username ?? "")
    .input("nombre", sql.NVarChar(100), autor.nombre ?? "")
    .query(`
      WITH p AS (
        SELECT o.idObra, pc.idClasificacion,
          CASE e.estado WHEN 'Cerrado' THEN 4 WHEN 'En orden' THEN 3 WHEN 'Aprobado' THEN 2 WHEN 'Borrador' THEN 1 ELSE 0 END AS rk
        FROM dbo.PedidoCompra pc
        JOIN dbo.Estado e ON e.idEstado = pc.idEstado
        JOIN dbo.Obra o   ON o.numeroObra = pc.obra
        WHERE pc.esEliminada = 0 AND pc.idClasificacion IS NOT NULL
          AND ((@username <> '' AND pc.creadoPor = @username) OR (@nombre <> '' AND pc.solicitante = @nombre))
      )
      SELECT idObra, idClasificacion,
        CASE MAX(rk) WHEN 4 THEN 'ENTREGADO' WHEN 3 THEN 'COMPRADO' WHEN 2 THEN 'PEDIDO' WHEN 1 THEN 'BORRADOR' ELSE NULL END AS estado
      FROM p
      GROUP BY idObra, idClasificacion`);
  return r.recordset.map((x) => ({ idObra: x.idObra, idClasificacion: x.idClasificacion, estado: x.estado ?? "" }));
}

/* ============================================================================
   Vistas de tabla guardadas por usuario (DataTable / TanStack). Ver
   db/schema_tabla_vistas.sql
   ============================================================================ */
export type TablaVista = { id: number; nombre: string; config: any; esPredeterminada: boolean };

export async function listVistas(usuario: string, tablaKey: string): Promise<TablaVista[]> {
  const pool = await getPool();
  const r = await pedir(pool)
    .input("usuario", sql.NVarChar(100), usuario)
    .input("tablaKey", sql.NVarChar(60), tablaKey)
    .query("SELECT id, nombre, configJson, esPredeterminada FROM dbo.TablaVista WHERE esEliminada=0 AND usuario=@usuario AND tablaKey=@tablaKey ORDER BY nombre");
  return r.recordset.map((row) => {
    let config: any = {};
    try { config = JSON.parse(row.configJson); } catch { config = {}; }
    return { id: row.id, nombre: row.nombre, config, esPredeterminada: !!row.esPredeterminada };
  });
}

export async function saveVista(input: { usuario: string; tablaKey: string; nombre: string; config: any; esPredeterminada?: boolean }): Promise<number> {
  const pool = await getPool();
  const configJson = JSON.stringify(input.config ?? {});
  const pred = input.esPredeterminada ? 1 : 0;
  if (pred) {
    await pedir(pool).input("usuario", sql.NVarChar(100), input.usuario).input("tablaKey", sql.NVarChar(60), input.tablaKey)
      .query("UPDATE dbo.TablaVista SET esPredeterminada=0 WHERE usuario=@usuario AND tablaKey=@tablaKey");
  }
  const ex = await pedir(pool)
    .input("usuario", sql.NVarChar(100), input.usuario).input("tablaKey", sql.NVarChar(60), input.tablaKey).input("nombre", sql.NVarChar(100), input.nombre)
    .query("SELECT id FROM dbo.TablaVista WHERE usuario=@usuario AND tablaKey=@tablaKey AND nombre=@nombre AND esEliminada=0");
  if (ex.recordset.length) {
    const id = ex.recordset[0].id as number;
    await pedir(pool).input("id", sql.Int, id).input("configJson", sql.NVarChar(sql.MAX), configJson).input("pred", sql.Bit, pred)
      .query("UPDATE dbo.TablaVista SET configJson=@configJson, esPredeterminada=@pred, fechaModificacion=SYSUTCDATETIME() WHERE id=@id");
    return id;
  }
  const ins = await pedir(pool)
    .input("usuario", sql.NVarChar(100), input.usuario).input("tablaKey", sql.NVarChar(60), input.tablaKey).input("nombre", sql.NVarChar(100), input.nombre)
    .input("configJson", sql.NVarChar(sql.MAX), configJson).input("pred", sql.Bit, pred)
    .query("INSERT dbo.TablaVista (usuario, tablaKey, nombre, configJson, esPredeterminada, esEliminada, fechaCreacion) OUTPUT INSERTED.id VALUES (@usuario,@tablaKey,@nombre,@configJson,@pred,0,SYSUTCDATETIME())");
  return ins.recordset[0].id as number;
}

export async function deleteVista(id: number, usuario: string): Promise<void> {
  const pool = await getPool();
  await pedir(pool).input("id", sql.Int, id).input("usuario", sql.NVarChar(100), usuario)
    .query("UPDATE dbo.TablaVista SET esEliminada=1, fechaModificacion=SYSUTCDATETIME() WHERE id=@id AND usuario=@usuario");
}

/* ============================================================================
   NOTAS DE CRÉDITO (Bodega) — líneas de factura recibida con problema (dañado /
   menos cantidad / precio distinto) para emitir una nota de crédito.
   Tabla dbo.NotaCreditoDet (ver sql/notas_credito.sql). Aislado del bootstrap.
   ============================================================================ */
export interface NewNotaCreditoDB {
  idOrdenCompra: number;
  usuario: string;
  lineas: { ordenLineaId?: string; articuloNo?: string; descripcion: string; motivo: string; cantidad: number; precioUnitario?: number; nota?: string }[];
}

export async function createNotasCredito(input: NewNotaCreditoDB): Promise<number> {
  const pool = await getPool();
  let n = 0;
  for (const l of input.lineas) {
    if (!l.descripcion || !(l.cantidad > 0)) continue;
    await pedir(pool)
      .input("idOrdenCompra", sql.Int, input.idOrdenCompra)
      .input("idOrdenCompraDet", sql.Int, l.ordenLineaId ? Number(l.ordenLineaId) : null)
      .input("articuloNo", sql.NVarChar(40), l.articuloNo ?? null)
      .input("descripcion", sql.NVarChar(200), l.descripcion)
      .input("motivo", sql.NVarChar(30), l.motivo)
      .input("cantidad", sql.Decimal(18, 4), l.cantidad)
      .input("precioUnitario", sql.Decimal(18, 4), l.precioUnitario ?? null)
      .input("nota", sql.NVarChar(300), l.nota ?? null)
      .input("creadoPor", sql.NVarChar(100), input.usuario)
      .query(`INSERT dbo.NotaCreditoDet (idOrdenCompra,idOrdenCompraDet,articuloNo,descripcion,motivo,cantidad,precioUnitario,nota,estado,esEliminada,fechaCreacion,creadoPor)
              VALUES (@idOrdenCompra,@idOrdenCompraDet,@articuloNo,@descripcion,@motivo,@cantidad,@precioUnitario,@nota,'pendiente',0,getdate(),@creadoPor)`);
    n++;
  }
  return n;
}

export async function listNotasCredito(): Promise<NotaCreditoLinea[]> {
  const pool = await getPool();
  const r = await pedir(pool).query(`
    SELECT nc.idNotaCreditoDet, nc.idOrdenCompra, nc.idOrdenCompraDet, nc.articuloNo, nc.descripcion,
           nc.motivo, nc.cantidad, nc.precioUnitario, nc.nota, nc.estado, nc.fechaCreacion, o.ordenNo, o.bcNo
    FROM dbo.NotaCreditoDet nc
    LEFT JOIN dbo.OrdenCompra o ON o.idOrdenCompra = nc.idOrdenCompra
    WHERE ISNULL(nc.esEliminada,0)=0
    ORDER BY nc.fechaCreacion DESC`);
  return r.recordset.map((x: any) => ({
    id: String(x.idNotaCreditoDet),
    ordenId: String(x.idOrdenCompra),
    // El N.º de BC si la orden ya está allá; si no, "Interno 62". Nunca el `ordenNo`
    // crudo: se lee igual que un pedido de BC y en BC no existe (Contabilidad lo busca
    // allá y no aparece).
    ordenNumero: x.bcNo || etiquetaInterna(x.ordenNo ?? ""),
    ordenLineaId: x.idOrdenCompraDet != null ? String(x.idOrdenCompraDet) : undefined,
    articuloNo: x.articuloNo ?? undefined,
    descripcion: x.descripcion ?? "",
    motivo: x.motivo,
    cantidad: Number(x.cantidad) || 0,
    precioUnitario: x.precioUnitario != null ? Number(x.precioUnitario) : undefined,
    nota: x.nota ?? undefined,
    fecha: x.fechaCreacion instanceof Date ? x.fechaCreacion.toISOString() : String(x.fechaCreacion ?? ""),
    estado: (x.estado ?? "pendiente") as NotaCreditoLinea["estado"],
  }));
}

/** Pedidos de la app que tienen ese artículo de BC en alguna línea (hasta 4, del
 *  más nuevo al más viejo). Lo usa la ficha de productos: un artículo que ya está
 *  en un pedido no se borra de BC, porque el pedido quedaría apuntando a nada. */
export async function pedidosConArticulo(itemNo: string): Promise<number[]> {
  const pool = await getPool();
  const r = await pedir(pool).input("itemNo", sql.NVarChar(50), itemNo).query(
    "SELECT DISTINCT TOP 4 idPedidoCompra FROM dbo.PedidoCompraDet WHERE itemNo=@itemNo ORDER BY idPedidoCompra DESC",
  );
  return r.recordset.map((x: { idPedidoCompra: number }) => Number(x.idPedidoCompra));
}
