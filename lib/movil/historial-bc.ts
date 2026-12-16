// Historial de una máquina en Business Central, para la app de maquinaria (perfil
// mecánico y mantenimiento): qué repuestos y qué costos se le cargaron.
//
//   · la máquina de BC sale de mant.Equipos.maquinaBcNo (migración 2026-12-16), que
//     se liga en Mantenimiento → Equipos. Sin ligar no hay nada que buscar.
//   · los movimientos salen de BC con bcMovimientosDeMaquina (movimientos de
//     proyecto con N.º de máquina, AdelanteAPI 1.2.41.0), con caché de 5 min.
//
// Solo CONSULTA: no toca BC ni mant.Repuestos.
import { getDb, sql } from '@/lib/db';
import { bcMaquinasParque, bcMovimientosDeMaquina, type BcMovimientoMaquina } from '@/lib/compras/bc';
import { ErrorTaller } from './taller';

export interface HistorialBcEquipo {
  equipo: { id: string; codigo: string; nombre: string };
  /** null = el equipo todavía no está ligado a una máquina de BC. */
  maquinaBc: { no: string; nombre: string | null } | null;
  actualizado: string;
  movimientos: BcMovimientoMaquina[];
  resumen: {
    /** Líneas de artículo (repuestos). */
    repuestos: number;
    costoRepuestos: number;
    /** Todo lo cargado a la máquina: repuestos, recursos y cuentas. */
    costoTotal: number;
  };
}

export async function historialBcDeEquipo(equipoId: string): Promise<HistorialBcEquipo | null> {
  const pool = await getDb();
  const req = pool.request().input('id', sql.UniqueIdentifier, equipoId);
  // Sin la migración todavía (se aplica al arrancar) la columna no existe: se trata
  // como equipo sin ligar en vez de romper.
  const conColumna = (await pool.request().query("SELECT COL_LENGTH('mant.Equipos', 'maquinaBcNo') AS largo")).recordset[0].largo != null;
  const r = await req.query(
    `SELECT id, codigo, nombre${conColumna ? ', maquinaBcNo' : ''} FROM mant.Equipos WHERE id = @id`,
  );
  const f = r.recordset[0];
  if (!f) return null;

  const equipo = { id: String(f.id).toUpperCase(), codigo: String(f.codigo ?? ''), nombre: String(f.nombre ?? '') };
  const no = f.maquinaBcNo ? String(f.maquinaBcNo).trim().toUpperCase() : '';
  const actualizado = new Date().toISOString();
  if (!no) {
    return { equipo, maquinaBc: null, actualizado, movimientos: [], resumen: { repuestos: 0, costoRepuestos: 0, costoTotal: 0 } };
  }

  let movimientos: BcMovimientoMaquina[];
  try {
    movimientos = await bcMovimientosDeMaquina(no);
  } catch (e) {
    console.error('historial BC de la máquina', no, e);
    const msg = (e as Error).message ?? '';
    throw new ErrorTaller(
      /AdelanteAPI/.test(msg) ? msg : 'No se pudo leer el historial de la máquina en Business Central. Probá de nuevo.',
      502,
    );
  }
  // El nombre es adorno: si el catálogo no contesta, igual se muestra el N.º.
  const nombre = await bcMaquinasParque()
    .then((ms) => ms.find((m) => m.no === no)?.nombre ?? null)
    .catch(() => null);

  const items = movimientos.filter((m) => m.tipo === 'Item');
  return {
    equipo,
    maquinaBc: { no, nombre },
    actualizado,
    movimientos,
    resumen: {
      repuestos: items.length,
      costoRepuestos: items.reduce((s, m) => s + m.costoTotal, 0),
      costoTotal: movimientos.reduce((s, m) => s + m.costoTotal, 0),
    },
  };
}
