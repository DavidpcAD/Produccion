// Repuestos del almacén MAQ de Business Central, para la pestaña Repuestos de la
// app de maquinaria. Solo CONSULTA: todavía no se relacionan con las máquinas ni
// se descuentan al terminar una OT (eso sigue en mant.Repuestos, lib/movil/taller.ts).
//
//   · stock     → bcExistencias({ locationCode: 'MAQ' }) = inventoryByLocation de BC,
//                 quantityOnHand por artículo + variante. Una sola llamada.
//   · categoría y mínimo → bcItems() (catálogo, ya cacheado 5 min). El mínimo es el
//                 punto de pedido del artículo (Reorder Point); 0 = sin mínimo.
//
// Se memoriza 60 s: bcExistencias va sin caché y varios mecánicos abriendo la
// pestaña a la vez no tienen que pegarle a BC cada uno.
import { bcExistencias, bcItems, type BcItem } from '@/lib/compras/bc';
import { ALMACEN_MAQUINARIA } from '@/lib/compras/helpers';

export interface RepuestoBc {
  /** itemNo, o itemNo|variante si el artículo tiene variantes. */
  id: string;
  codigo: string;
  variante: string | null;
  nombre: string;
  categoria: string | null;
  unidad: string | null;
  stockActual: number;
  stockMinimo: number;
}

export interface RepuestosBc {
  almacen: string;
  actualizado: string;
  repuestos: RepuestoBc[];
}

const TTL_MS = 60_000;
let cache: { datos: RepuestosBc; exp: number } | null = null;
let enVuelo: Promise<RepuestosBc> | null = null;

export async function repuestosBcMaq(): Promise<RepuestosBc> {
  if (cache && cache.exp > Date.now()) return cache.datos;
  if (enVuelo) return enVuelo;
  enVuelo = construir()
    .then((datos) => {
      cache = { datos, exp: Date.now() + TTL_MS };
      return datos;
    })
    .finally(() => {
      enVuelo = null;
    });
  return enVuelo;
}

async function construir(): Promise<RepuestosBc> {
  const [existencias, catalogo] = await Promise.all([
    bcExistencias({ locationCode: ALMACEN_MAQUINARIA }),
    // Sin catálogo igual se listan: solo faltan la categoría y el mínimo.
    bcItems().catch((e): BcItem[] => {
      console.warn('repuestos BC: sin catálogo de artículos', e);
      return [];
    }),
  ]);
  const porCodigo = new Map(catalogo.map((it) => [it.code, it]));

  const repuestos = existencias
    .filter((e) => e.itemNo)
    .map((e): RepuestoBc => {
      const it = porCodigo.get(e.itemNo);
      const variante = e.variantCode || null;
      return {
        id: variante ? `${e.itemNo}|${variante}` : e.itemNo,
        codigo: e.itemNo,
        variante,
        nombre: e.descripcion || it?.descripcion || e.itemNo,
        categoria: it?.categoria || null,
        unidad: e.unidad || it?.unidad || null,
        stockActual: Number.isFinite(e.cantidad) ? e.cantidad : 0,
        stockMinimo: Math.max(0, Number(it?.reorderPoint ?? 0) || 0),
      };
    })
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));

  return { almacen: ALMACEN_MAQUINARIA, actualizado: new Date().toISOString(), repuestos };
}
