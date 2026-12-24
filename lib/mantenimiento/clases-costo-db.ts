// Reglas de clase de costo guardadas (mant.ClasesCostoBc) y su aplicación a los
// movimientos de BC. La lógica de cuál regla gana está en clases-costo.ts.
import { ejecutar } from './db';
import { bcItems, type BcMovimientoMaquina } from '@/lib/compras/bc';
import { historialBcDeEquipo, type HistorialBcEquipo } from '@/lib/movil/historial-bc';
import { clasificarMovimientos, type AlcanceRegla, type MovimientoClasificado, type ReglaClase } from './clases-costo';

export interface HistorialBcClasificado extends Omit<HistorialBcEquipo, 'movimientos'> {
  movimientos: MovimientoClasificado[];
  /** false = BC no dio las categorías: las reglas por categoría no se aplicaron. */
  categoriasLeidas: boolean;
}

export interface Clasificador {
  clasificar: (movimientos: BcMovimientoMaquina[]) => MovimientoClasificado[];
  categoriasLeidas: boolean;
}

async function reglasGuardadas(): Promise<ReglaClase[]> {
  // Sin la migración todavía (se aplica al arrancar) quedan las reglas de fábrica.
  const existe = await ejecutar((r) => r.query("SELECT OBJECT_ID('mant.ClasesCostoBc', 'U') AS id"));
  if (existe.recordset[0].id == null) return [];
  const r = await ejecutar((q) => q.query<ReglaClase>('SELECT alcance, tipo, clave, clase FROM mant.ClasesCostoBc'));
  return r.recordset;
}

async function categoriasDeArticulos(): Promise<Map<string, string>> {
  try {
    return new Map((await bcItems()).filter((i) => i.categoria).map((i) => [i.code, i.categoria!]));
  } catch (e) {
    console.warn('clases de costo: sin categorías de artículos de BC', e);
    return new Map();
  }
}

/** Reglas y categorías ya leídas, para clasificar una máquina o todas. */
export async function cargarClasificador(): Promise<Clasificador> {
  const [reglas, categorias] = await Promise.all([reglasGuardadas(), categoriasDeArticulos()]);
  return {
    clasificar: (movimientos) => clasificarMovimientos(movimientos, reglas, categorias),
    categoriasLeidas: categorias.size > 0,
  };
}

export async function historialBcClasificado(equipoId: string): Promise<HistorialBcClasificado | null> {
  const [historial, clasificador] = await Promise.all([historialBcDeEquipo(equipoId), cargarClasificador()]);
  if (!historial) return null;
  return { ...historial, movimientos: clasificador.clasificar(historial.movimientos), categoriasLeidas: clasificador.categoriasLeidas };
}

/** Guarda la regla. `quitar` son las más específicas del mismo movimiento, que si no
 *  le seguirían ganando a la nueva y parecería que no se guardó. */
export async function guardarRegla(regla: ReglaClase, quitar: Omit<ReglaClase, 'clase'>[], usuario: string): Promise<void> {
  await ejecutar((r) => {
    r.input('alcance', regla.alcance).input('tipo', regla.tipo).input('clave', regla.clave).input('clase', regla.clase).input('usuario', usuario.slice(0, 150));
    const borrar = quitar.map((q, i) => {
      r.input(`qa${i}`, q.alcance).input(`qt${i}`, q.tipo).input(`qc${i}`, q.clave);
      return `DELETE FROM mant.ClasesCostoBc WHERE alcance = @qa${i} AND tipo = @qt${i} AND clave = @qc${i};`;
    });
    return r.query(
      `SET XACT_ABORT ON; BEGIN TRAN; ${borrar.join(' ')}
       MERGE mant.ClasesCostoBc WITH (HOLDLOCK) AS d
       USING (SELECT @alcance AS alcance, @tipo AS tipo, @clave AS clave) AS o
         ON d.alcance = o.alcance AND d.tipo = o.tipo AND d.clave = o.clave
       WHEN MATCHED THEN UPDATE SET clase = @clase, actualizadoPor = @usuario, actualizadoEn = SYSUTCDATETIME()
       WHEN NOT MATCHED THEN INSERT (alcance, tipo, clave, clase, actualizadoPor) VALUES (@alcance, @tipo, @clave, @clase, @usuario);
       COMMIT;`,
    );
  });
}

export async function quitarRegla(alcance: AlcanceRegla, tipo: string, clave: string): Promise<void> {
  await ejecutar((r) =>
    r.input('alcance', alcance).input('tipo', tipo).input('clave', clave)
      .query('DELETE FROM mant.ClasesCostoBc WHERE alcance = @alcance AND tipo = @tipo AND clave = @clave'),
  );
}
