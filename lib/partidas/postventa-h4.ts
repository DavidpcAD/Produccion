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
 * Estar en el catálogo no alcanza para que la casa le salga a la gente: el celular
 * de H4 le ofrece a cada encargado solo lo que está en el frente de su cuadrilla
 * (dbo.CuadrillaSubPartida). El 18-dic la VN-J.08 estaba en el catálogo desde el
 * 14 y las cuadrillas de muebles no la veían: nadie las asignaba. Por eso cada
 * corrida también pasa al frente de las cuadrillas de postventa las casas de la
 * PV que no tienen ninguna cuadrilla (asignarCasasSinCuadrilla).
 *
 * Lo que no sabe: si una casa se desbloqueó (BC la deja en la PV marcada
 * «Revertida», un campo que la API de líneas no trae), igual entra. Pasó con
 * VN-M.09 el 10-dic. Para sacarla se apaga la casa en Partidas: apagada no se
 * vuelve a traer ni se asigna.
 */

export interface ResultadoPostventaH4 {
  pv: string;
  /** Casas que se crearon en H4 (código — nombre). */
  casasNuevas: string[];
  /** Bloques (etapas) nuevos. */
  bloquesNuevos: string[];
  /** De las casas de `forzar`, las que BC sí tiene en la PV (quedaron en H4, nuevas o refrescadas). */
  forzadasEnBC: string[];
  /** Casas que no tenían ninguna cuadrilla y se pasaron al frente de las de postventa. */
  casasAsignadas: string[];
  /** Las cuadrillas a las que se asignaron (nombres). */
  cuadrillasPostventa: string[];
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

/**
 * Las casas de la PV que no tienen NINGUNA cuadrilla → al frente de las cuadrillas
 * de postventa, para que les salgan en el celular de H4 y puedan cargarles horas.
 *
 * Las cuadrillas de postventa no van escritas aquí: son las activas que tienen la
 * obra PV en su frente (dbo.CuadrillaObra) y que llevan al menos la mitad de las
 * casas de todas las PV. En dic-2026 eso da Reparaciones, Instalación de Muebles y
 * Fabricación de Muebles; Electricos y Enchapes, con una casa suelta cada una, no
 * entran. Si mañana se arma otra cuadrilla de postventa y le asignan las casas, la
 * regla la recoge sola.
 *
 * Solo toca las casas sin ninguna cuadrilla: quitarle una casa a UNA cuadrilla a
 * mano (en H4 o en Cuadrillas) se respeta; la corrida no la vuelve a poner.
 * Las líneas que no son casas (INF-BAR, PV-MAT) no se asignan.
 * En dryRun solo dice qué casas YA en el catálogo asignaría.
 */
async function asignarCasasSinCuadrilla(
  pv: string,
  dryRun: boolean,
): Promise<{ casas: string[]; cuadrillas: string[] }> {
  const db = await getDb();
  const r = await db.request()
    .input('pv', sql.VarChar(20), pv)
    .query<{ idObra: number | null; idProyecto: number | null }>(`
      SELECT TOP 1 idObra, idProyecto FROM dbo.Obra WHERE numeroObra = @pv
    `);
  const obra = r.recordset[0];
  // H4 cruza la asignación con la casa por proyecto (cs.idProyecto = o.idProyecto):
  // sin proyecto en la obra PV no hay dónde asignar.
  if (!obra?.idObra || obra.idProyecto == null) return { casas: [], cuadrillas: [] };

  const datos = await db.request()
    .input('pv', sql.VarChar(20), pv)
    .input('obra', sql.BigInt, obra.idObra)
    .query(`
      DECLARE @casasPV TABLE (idSubPartida INT PRIMARY KEY);
      INSERT INTO @casasPV (idSubPartida)
      SELECT sp.idSubPartida
      FROM dbo.SubPartida sp
      JOIN dbo.Partida p ON p.idPartida = sp.idPartida
      JOIN dbo.Etapa g ON g.id = p.idEtapa
      WHERE g.tipoObra = 'POSTVENTA' AND g.activo = 1 AND p.esActivo = 1 AND sp.esActivo = 1;

      SELECT c.IDCuadrilla AS id, c.Nombre AS nombre
      FROM dbo.Cuadrilla c
      WHERE c.Activo = 1
        AND EXISTS (SELECT 1 FROM dbo.CuadrillaObra co WHERE co.IDCuadrilla = c.IDCuadrilla AND co.idObra = @obra)
        AND (SELECT COUNT(DISTINCT cs.idSubPartida) FROM dbo.CuadrillaSubPartida cs
             WHERE cs.IDCuadrilla = c.IDCuadrilla AND cs.idSubPartida IN (SELECT idSubPartida FROM @casasPV)) * 2
            >= (SELECT COUNT(*) FROM @casasPV)
      ORDER BY c.IDCuadrilla;

      SELECT sp.idSubPartida AS id, p.codigo
      FROM dbo.SubPartida sp
      JOIN dbo.Partida p ON p.idPartida = sp.idPartida
      JOIN dbo.Etapa g ON g.id = p.idEtapa
      WHERE g.tipoObra = 'POSTVENTA' AND g.bcWorksNo = @pv
        AND g.activo = 1 AND p.esActivo = 1 AND sp.esActivo = 1
        AND NOT EXISTS (SELECT 1 FROM dbo.CuadrillaSubPartida cs WHERE cs.idSubPartida = sp.idSubPartida)
      ORDER BY p.codigo;
    `);
  const [cuadrillasRs, sinCuadrillaRs] = datos.recordsets as unknown as [
    { id: number; nombre: string }[],
    { id: number; codigo: string }[],
  ];
  const casas = sinCuadrillaRs.filter((s) => CASA.test(String(s.codigo ?? '').trim().toUpperCase()));
  if (cuadrillasRs.length === 0 || casas.length === 0) return { casas: [], cuadrillas: [] };

  const resultado = {
    casas: casas.map((s) => String(s.codigo).trim()),
    cuadrillas: cuadrillasRs.map((c) => String(c.nombre ?? c.id).trim()),
  };
  if (dryRun) return resultado;

  await db.request()
    .input('cuadrillas', sql.NVarChar(sql.MAX), JSON.stringify(cuadrillasRs.map((c) => c.id)))
    .input('subs', sql.NVarChar(sql.MAX), JSON.stringify(casas.map((s) => s.id)))
    .input('proyecto', sql.Int, obra.idProyecto)
    .query(`
      INSERT INTO dbo.CuadrillaSubPartida (IDCuadrilla, idSubPartida, idProyecto)
      SELECT c.id, s.id, @proyecto
      FROM OPENJSON(@cuadrillas) WITH (id INT '$') c
      CROSS JOIN OPENJSON(@subs) WITH (id INT '$') s
      WHERE NOT EXISTS (
        SELECT 1 FROM dbo.CuadrillaSubPartida cs
        WHERE cs.IDCuadrilla = c.id AND cs.idSubPartida = s.id AND cs.idProyecto = @proyecto
      );
    `);
  return resultado;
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
  const vacio: ResultadoPostventaH4 = {
    pv: obra, casasNuevas: [], bloquesNuevos: [], forzadasEnBC: [], casasAsignadas: [], cuadrillasPostventa: [],
  };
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
  let res: ResultadoEstructura | null = null;
  if (aTraer.some((l) => l.taskType !== 'Total')) {
    res = await sincronizarEstructura(tipo, obra, aTraer, dryRun);
    if (res.bloqueado) return { ...vacio, omitido: res.bloqueado };
  }

  // Con las casas ya en el catálogo (las de recién y las que se quedaron sin
  // cuadrilla en otra corrida), que le salgan a la gente.
  const asignadas = await asignarCasasSinCuadrilla(obra, dryRun);
  return {
    pv: obra,
    casasNuevas: res?.partidasCreadas ?? [],
    bloquesNuevos: res?.gruposCreados ?? [],
    forzadasEnBC,
    casasAsignadas: asignadas.casas,
    cuadrillasPostventa: asignadas.cuadrillas,
  };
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
