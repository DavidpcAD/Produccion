// ── EL N.º DEL ARTÍCULO, NUNCA SU GUID (14 dic 2026) ─────────────────────────────
// La solicitud guarda en PedidoCompraDet.itemNo el N.º del artículo (M20-1207), y con
// eso Proveeduría (OrdenesCompra) crea el pedido en Business Central. Si en lugar del
// N.º llega el GUID interno de BC (systemId, 1af5e479-…), BC rechaza el pedido entero:
// "You must select an existing item". Caso real: PED-001490 → CP-002127, el
// arrancador M20-1207 creado desde el presupuestista 4 min antes de la solicitud.
//
// La causa de raíz se arregló en lib/compras/bc.ts (el catálogo ya no entrega el GUID
// como `id`). Esto es el freno del servidor: antes de guardar una solicitud, cada
// itemNo con forma de GUID se traduce a su N.º. Si BC no lo encuentra o no responde,
// la solicitud no se guarda y el mensaje dice qué línea y qué hacer.

const GUID = /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i;

/** ¿Tiene forma de GUID? Un N.º de BC es Code[20], así que nunca lo es. */
export function esGuid(s: string | null | undefined): boolean {
  return GUID.test((s ?? "").trim());
}

/** Devuelve las líneas con cada itemNo-GUID cambiado por su N.º. `numeroDeId` lo
 *  busca en BC (bcNumeroDeItemId) y devuelve null si no pudo. Tira un Error con el
 *  mensaje para la persona si alguna no se pudo traducir. Sin GUIDs, no consulta BC. */
export async function corregirGuidsDeArticulo<L extends { itemNo: string; descripcion?: string }>(
  lineas: L[],
  numeroDeId: (id: string) => Promise<string | null>,
): Promise<L[]> {
  if (!Array.isArray(lineas) || !lineas.some((l) => esGuid(l?.itemNo))) return lineas;
  const traducidos = new Map<string, string | null>();
  for (const l of lineas) {
    const id = (l?.itemNo ?? "").trim().replace(/^\{|\}$/g, "").toLowerCase();
    if (!esGuid(id) || traducidos.has(id)) continue;
    traducidos.set(id, await numeroDeId(id));
  }
  return lineas.map((l) => {
    if (!esGuid(l?.itemNo)) return l;
    const id = l.itemNo.trim().replace(/^\{|\}$/g, "").toLowerCase();
    const numero = traducidos.get(id);
    if (!numero) {
      const cual = l.descripcion?.trim() ? `«${l.descripcion.trim()}»` : "de un artículo";
      throw new Error(
        `La línea ${cual} no trae el N.º del artículo sino un código interno de Business Central (${l.itemNo}), ` +
        `y no se pudo traducir. Quitá esa línea, volvé a elegir el artículo en el buscador y guardá de nuevo.`,
      );
    }
    return { ...l, itemNo: numero };
  });
}
