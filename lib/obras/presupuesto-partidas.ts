import 'server-only';
import { getDb, sql } from '@/lib/db';
import { getAdelanteDb } from '@/lib/db-adelantedb';
import { detallePresupuestoObraBC, versionMostrable } from '@/lib/bc/presupuestos';

export interface PartidaPresup { codigo: string; nombre: string; grupo: string; monto: number; peso: number }
export interface GrupoPresup { nombre: string; monto: number; peso: number }

export interface PresupuestoPorPartida {
  cargado: boolean;
  fuente?: 'bc' | 'bc-otra' | 'bi';
  compania?: string | null;
  fecha?: string | null;
  version: string | null;
  total: number;
  grupos: GrupoPresup[];
  partidas: PartidaPresup[];
  /** Costo INDIRECTO de la misma versión (CI.SC servicios centrales, CI.PV postventa). */
  indirectos: PartidaPresup[];
}

const GRUPO_INDIRECTO = 'Costo indirecto';

/**
 * Presupuesto de costo directo de la obra (versión vigente) por partida y por grupo.
 * Se leen las fuentes y gana la que tenga importes:
 *
 *   · BC en vivo (workLines) de la compañía del app — la verdad; incluye lo
 *     presupuestado hoy.
 *   · BC en vivo de las compañías anteriores (BC_COMPANY_IDS_LEGACY).
 *   · pro_bi.fact_presupuesto — snapshot ETL, con los nombres/grupos del catálogo
 *     de partidas. Cubre obras que en BC quedaron con la estructura en ₡0.
 *
 * La usan el modal "Detalle del presupuesto" y Presupuesto vs real: el BAC tiene que
 * ser el mismo número en las dos pantallas.
 */
export async function presupuestoPorPartida(worksNo: string): Promise<PresupuestoPorPartida> {
  const [enBC, etl] = await Promise.all([
    detallePresupuestoObraBC(worksNo).catch(() => null),
    detalleETL(worksNo).catch(() => null),
  ]);
  const bc = enBC?.detalle ?? null;

  // Gana la fuente con importes; si las dos tienen, manda BC (en vivo).
  const elegido =
    bc && bc.total_costo > 0 ? 'bc' :
    etl && etl.total > 0 ? 'etl' :
    bc && bc.partidas.length > 0 ? 'bc' :
    etl && etl.partidas.length > 0 ? 'etl' : null;

  if (elegido === 'bc' && bc) {
    const grupoDe = (taskNo: string) =>
      bc.grupos.find((g) => g.task_no === taskNo.split('.')[0])?.descripcion ?? 'Otros';
    return {
      cargado: true,
      fuente: enBC?.compania ? 'bc-otra' : 'bc',
      compania: enBC?.compania ?? null,
      version: versionMostrable(bc.version_code),
      total: bc.total_costo,
      grupos: bc.grupos.map((g) => ({ nombre: g.descripcion, monto: g.total, peso: g.peso_pct })),
      partidas: bc.partidas.map((p) => ({
        codigo: p.task_no,
        nombre: p.descripcion,
        grupo: grupoDe(p.task_no),
        monto: p.importe,
        peso: p.peso_pct,
      })),
      indirectos: (bc.indirectos ?? []).map((p) => ({
        codigo: p.task_no, nombre: p.descripcion, grupo: GRUPO_INDIRECTO, monto: p.importe, peso: 0,
      })),
    };
  }
  if (elegido === 'etl' && etl) return { cargado: true, fuente: 'bi', ...etl };
  return { cargado: false, version: null, total: 0, grupos: [], partidas: [], indirectos: [] };
}

/**
 * Detalle desde el snapshot ETL (pro_bi.fact_presupuesto), enriquecido con el
 * catálogo de partidas (nombre / grupo / orden) de dbo — la misma fuente que
 * usan los reportes y AD Obras Control ("Detalle del presupuesto").
 */
async function detalleETL(worksNo: string): Promise<{
  version: string | null; fecha: string | null; total: number; grupos: GrupoPresup[]; partidas: PartidaPresup[];
  indirectos: PartidaPresup[];
} | null> {
  // El snapshot del ETL sigue en AdelanteSBX (pro_bi); el catálogo ya vive en h4
  // de la base principal. Dos conexiones a propósito.
  const [bi, db] = await Promise.all([getAdelanteDb(), getDb()]);
  const [todas, cat] = await Promise.all([
    bi.request().input('o', sql.NVarChar(20), worksNo).query<{
      taskNo: string; tipo: string; monto: number; descripcion: string | null; versionCode: string | null; fecha: Date | null;
    }>(`
      SELECT fp.task_no AS taskNo, fp.tipo_costo AS tipo, SUM(fp.line_amount) AS monto,
             MAX(fp.description) AS descripcion, MAX(fp.version_code) AS versionCode,
             MAX(fp.etl_loaded_at) AS fecha
      FROM pro_bi.fact_presupuesto fp
      WHERE fp.works_no = @o AND fp.task_type = 'Posting' AND fp.tipo_costo IN ('Cost', 'Indirect Cost')
        AND CAST(fp.es_ultima_version AS INT) = 1
      GROUP BY fp.task_no, fp.tipo_costo`),
    db.request().query<{ codigo: string; nombre: string; grupo: string | null; grupoOrden: number | null; partidaOrden: number | null }>(`
      SELECT p.codigo, p.nombre, g.nombre AS grupo, g.orden AS grupoOrden, p.orden AS partidaOrden
      FROM dbo.Partida p
      LEFT JOIN dbo.Etapa g ON g.id = p.idEtapa`),
  ]);
  const lineas = todas.recordset.filter((l) => l.tipo === 'Cost');
  if (lineas.length === 0) return null;
  const indirectos = todas.recordset
    .filter((l) => l.tipo === 'Indirect Cost')
    .sort((a, b) => a.taskNo.localeCompare(b.taskNo, undefined, { numeric: true }))
    .map((l) => ({ codigo: l.taskNo, nombre: l.descripcion ?? l.taskNo, grupo: GRUPO_INDIRECTO, monto: Number(l.monto) || 0, peso: 0 }));

  // Catálogo de partidas (código → nombre/grupo/orden).
  const catMap = new Map<string, { nombre: string; grupo: string; grupoOrden: number; partidaOrden: number }>();
  for (const c of cat.recordset) {
    catMap.set(c.codigo.toUpperCase(), {
      nombre: c.nombre, grupo: c.grupo ?? 'Otros',
      grupoOrden: c.grupoOrden ?? 999, partidaOrden: c.partidaOrden ?? 999,
    });
  }

  let total = 0;
  let version: string | null = null;
  let fecha: Date | null = null;
  const partidas = lineas.map((l) => {
    const monto = Number(l.monto) || 0;
    total += monto;
    if (!version && l.versionCode) version = l.versionCode.trim();
    if (l.fecha && (!fecha || l.fecha > fecha)) fecha = l.fecha;
    const meta = catMap.get(l.taskNo.toUpperCase());
    return {
      codigo: l.taskNo,
      nombre: meta?.nombre ?? l.descripcion ?? l.taskNo,
      grupo: meta?.grupo ?? 'Otros',
      grupoOrden: meta?.grupoOrden ?? 999,
      partidaOrden: meta?.partidaOrden ?? 999,
      monto,
      peso: 0,
    };
  });

  // peso% por partida + orden estable (grupo, código).
  for (const p of partidas) p.peso = total > 0 ? (p.monto / total) * 100 : 0;
  partidas.sort((a, b) =>
    a.grupoOrden - b.grupoOrden || a.codigo.localeCompare(b.codigo, undefined, { numeric: true }));

  // Resumen por grupo.
  const gmap = new Map<string, { nombre: string; orden: number; monto: number }>();
  for (const p of partidas) {
    const g = gmap.get(p.grupo) ?? { nombre: p.grupo, orden: p.grupoOrden, monto: 0 };
    g.monto += p.monto;
    gmap.set(p.grupo, g);
  }
  const grupos = Array.from(gmap.values())
    .map((g) => ({ nombre: g.nombre, monto: g.monto, peso: total > 0 ? (g.monto / total) * 100 : 0 }))
    .sort((a, b) => (gmap.get(a.nombre)!.orden - gmap.get(b.nombre)!.orden));

  return {
    version: versionMostrable(version),
    fecha: fecha ? (fecha as Date).toISOString() : null,
    total,
    grupos,
    partidas: partidas.map((p) => ({ codigo: p.codigo, nombre: p.nombre, grupo: p.grupo, monto: p.monto, peso: p.peso })),
    indirectos,
  };
}
