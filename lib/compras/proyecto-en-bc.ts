// ── EL ARTÍCULO DE UNA OBRA VA A SU ALMACÉN, NO AL PROYECTO (9 dic 2026) ──────
// Regla de Contabilidad para pedidos y facturas:
//   1. Artículo: Almacén, CC y AC.
//   2. Servicio: Proyecto, Tarea, CC y AC.
//   3. Cargo de producto: Almacén, CC y AC.
// El artículo de inventario de una obra NO lleva Proyecto/Tarea en la línea de
// compra: entra al almacén de la obra (mismo código que la obra) y se liquida a la
// tarea con BOLETA. Con Proyecto, BC consumía en el mismo registro usando el grupo
// del proveedor (NACIONAL × BIENES) y pegaba en «Costo por productos elaborados»;
// la boleta pega en «Costo por servicios de construcción», que es la correcta
// (medido en los movimientos contables de BC Production, 9 dic 2026).
// Proveeduría (OrdenesCompra) ya no lo manda; esto es para que Aprobar no se lo
// vuelva a poner. Sin tipo conocido = inventario (el 97 % del catálogo).
export function llevaProyectoEnBc(
  l: { jobNo?: string; jobTaskNo?: string; esActivo?: boolean },
  tipo: string | undefined,   // BcItemTipo: "inventario" | "servicio" | "no-inventario"
): boolean {
  return !!(l.jobNo && l.jobTaskNo) && !l.esActivo && (tipo ?? "inventario") !== "inventario";
}
