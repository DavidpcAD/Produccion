import 'server-only';
import { getDb, sql } from '@/lib/db';
import { bcCompanies, bcConstructionConfigured } from '@/lib/bc-construction';
import { estructuraDeCompania } from './estructura-bc';
import { getTipoObra } from './tipos-obra';
import { obrasDelTipo, sincronizarEstructura, type LineaEstructura, type ResultadoEstructura } from './sync-estructura';

/**
 * Las casas de las obras Postventa (PV-*) de BC → catálogo de H4.
 *
 * H4 (las horas) no lee las tareas de BC: lee el catálogo de dbo.Etapa / Partida /
 * SubPartida, que para POSTVENTA es por obra (etapa = bloque, partida = casa,
 * subpartida = la casa otra vez). Bloquear una casa la da de alta en su PV en BC,
 * pero al catálogo solo llegaba si alguien apretaba «Traer de BC» en Partidas: el
 * 11-dic-2026 faltaban 26 casas, entre ellas VN-K.16 y VN-M.18, bloqueadas desde
 * esta misma app.
 *
 * Lo llaman el bloqueo de obras (/api/obras/[id]/bloqueo, al momento) y la corrida
 * de fondo de cada 30 minutos (lib/partidas/postventa-h4-auto.ts), que agarra lo
 * que se bloquea directo en BC.
 *
 * Diferencias con «Traer de BC» (/api/partidas/sync-bc), a propósito:
 *   · SOLO AGREGA las casas que faltan. Las que ya están no se tocan: «Traer de BC»
 *     les vuelve a poner el nombre de BC y las reactiva, y corriendo solo cada 30
 *     minutos desharía cualquier casa que alguien apagó a mano en H4. Una casa que
 *     existe apagada cuenta como existente. `forzar` es la excepción: la casa que
 *     se está bloqueando se pasa igual, así un re-bloqueo la vuelve a prender.
 *   · Lee SOLO la compañía del app y SOLO de BC en vivo. Sin el respaldo del
 *     snapshot del ETL ni la compañía anterior: esos traen versiones viejas
 *     (partidas PRUEBA en PV-NOVARUM) y el sync es aditivo. Si BC falla, no se
 *     escribe nada y se reintenta en la próxima corrida.
 *
 * Lo que no sabe: si una casa se desbloqueó (BC la deja en la PV marcada
 * «Revertida», un campo que la API de líneas no trae), igual entra. Pasó con
 * VN-M.09 el 10-dic.
 */

export interface ResultadoPostventaH4 {
  pv: string;
  /** Casas que se crearon en H4 (código — nombre). */
  casasNuevas: string[];
  /** Bloques (etapas) nuevos. */
  bloquesNuevos: string[];
  /** De las casas de `forzar`, las que BC sí tiene en la PV (quedaron en H4, nuevas o refrescadas). */
  forzadasEnBC: string[];
  /** Por qué no se hizo nada, cuando no se hizo nada a propósito. */
  omitido?: string;
}

/**
 * Código de casa (VB-5.15, VN-M.01, VI-11.22). Su nombre en H4 es el mismo código, aunque
 * BC traiga otra descripción: hasta la extensión 1.2.38.0 la línea de la PV salía con el
 * modelo de la casa («Estella Techo», «SIN DEFINIR»). Las líneas que no son casas
 * (INF-BAR, PV-MAT) conservan la descripción de BC.
 */
const CASA = /^[A-Z]{2}-[A-Z0-9]+\.\d+$/;

/** Códigos de todas las partidas que la PV ya tiene en el catálogo, prendidas o apagadas. */
async function casasEnH4(pv: string): Promise<Set<string>> {
  const db = await getDb();
  const r = await db.request()
    .input('pv', sql.VarChar(20), pv)
    .query<{ codigo: string }>(`
      SELECT p.codigo
      FROM dbo.Partida p
      JOIN dbo.Etapa g ON g.id = p.idEtapa
      WHERE g.tipoObra = 'POSTVENTA' AND g.bcWorksNo = @pv
    `);
  return new Set(r.recordset.map((f) => String(f.codigo).trim().toUpperCase()));
}

/** Lee la PV de la compañía del app, con un reintento (con 400+ líneas BC falla por red cada tanto). */
async function lineasDeBC(pv: string): Promise<LineaEstructura[]> {
  const [principal] = bcCompanies();
  let ultimo: unknown = null;
  for (let intento = 0; intento < 2; intento++) {
    try {
      return (await estructuraDeCompania(pv, principal))?.lineas ?? [];
    } catch (e) {
      ultimo = e;
      if (intento === 0) await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw ultimo;
}

/**
 * Agrega a H4 las casas de la PV que están en BC y faltan en el catálogo.
 *   forzar — códigos que se pasan aunque ya existan (la casa recién bloqueada).
 *   dryRun — no escribe: solo dice qué agregaría.
 * Lanza si BC o la base fallan.
 */
export async function traerPostventaAH4(
  pv: string,
  { forzar = [], dryRun = false }: { forzar?: string[]; dryRun?: boolean } = {},
): Promise<ResultadoPostventaH4> {
  const obra = String(pv ?? '').trim().toUpperCase();
  const vacio: ResultadoPostventaH4 = { pv: obra, casasNuevas: [], bloquesNuevos: [], forzadasEnBC: [] };
  if (!obra) return { ...vacio, omitido: 'Falta la obra Postventa.' };
  if (!bcConstructionConfigured()) return { ...vacio, omitido: 'BC no está configurado en este entorno.' };

  const tipo = await getTipoObra('POSTVENTA');
  if (!tipo) return { ...vacio, omitido: 'No existe el tipo de obra POSTVENTA.' };

  const [lineas, existentes] = await Promise.all([lineasDeBC(obra), casasEnH4(obra)]);
  const forzadas = new Set(forzar.map((c) => c.trim().toUpperCase()));
  // Los «Total» (bloques) van todos y en su orden: de ahí sale de qué bloque cuelga
  // cada casa. Un bloque sin casas nuevas no se toca (sincronizarEstructura solo
  // crea o mira los capítulos que tienen alguna partida).
  const aTraer = lineas
    .filter((l) => {
      if (l.taskType === 'Total') return true;
      const cod = String(l.taskNo ?? '').trim().toUpperCase();
      return !existentes.has(cod) || forzadas.has(cod);
    })
    .map((l) => (l.taskType !== 'Total' && CASA.test(String(l.taskNo ?? '').trim())
      ? { ...l, description: String(l.taskNo).trim() }
      : l));
  const forzadasEnBC = [...new Set(lineas
    .filter((l) => l.taskType !== 'Total')
    .map((l) => String(l.taskNo ?? '').trim().toUpperCase())
    .filter((c) => forzadas.has(c)))];
  if (!aTraer.some((l) => l.taskType !== 'Total')) return { ...vacio, forzadasEnBC };

  const res: ResultadoEstructura = await sincronizarEstructura(tipo, obra, aTraer, dryRun);
  if (res.bloqueado) return { ...vacio, omitido: res.bloqueado };
  return { pv: obra, casasNuevas: res.partidasCreadas, bloquesNuevos: res.gruposCreados, forzadasEnBC };
}

/** Todas las PV de dbo.Obra (tipo POSTVENTA). Una que falla no frena a las demás. */
export async function traerTodasLasPostventasAH4(dryRun = false): Promise<{ resultados: ResultadoPostventaH4[]; errores: string[] }> {
  const resultados: ResultadoPostventaH4[] = [];
  const errores: string[] = [];
  for (const pv of await obrasDelTipo('POSTVENTA')) {
    try {
      resultados.push(await traerPostventaAH4(pv, { dryRun }));
    } catch (e) {
      errores.push(`${pv}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { resultados, errores };
}
