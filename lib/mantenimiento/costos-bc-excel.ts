// Excel general de costos de Business Central por equipo: hoja "Resumen" con una
// fila por equipo ligado y una hoja por equipo con todos sus movimientos
// (repuestos, recursos y cuentas). Lo baja el botón "Descargar costos BC" de
// Mantenimiento → Equipos.
//
// Cada máquina es una consulta a BC (bcMovimientosDeMaquina, con caché de 5 min);
// se hacen de a pocas a la vez para no saturar la API. Si una falla, su hoja dice
// el error y el resto del archivo sale igual. Solo CONSULTA.
import * as XLSX from 'xlsx';
import { armarLibroCostosBc, type ResultadoEquipoBc } from './costos-bc-libro';
import { getDb } from '@/lib/db';
import { bcMovimientosDeMaquina } from '@/lib/compras/bc';
import { cargarClasificador, type Clasificador } from './clases-costo-db';

const A_LA_VEZ = 4;
interface EquipoLigado {
  codigo: string;
  nombre: string;
  maquinaBcNo: string;
}

type Resultado = ResultadoEquipoBc;

async function equiposLigados(): Promise<EquipoLigado[]> {
  const pool = await getDb();
  const conColumna = (await pool.request().query("SELECT COL_LENGTH('mant.Equipos', 'maquinaBcNo') AS largo")).recordset[0].largo != null;
  if (!conColumna) return [];
  const r = await pool.request().query(
    "SELECT codigo, nombre, maquinaBcNo FROM mant.Equipos WHERE maquinaBcNo IS NOT NULL AND LTRIM(RTRIM(maquinaBcNo)) <> '' ORDER BY codigo",
  );
  return r.recordset.map((f: { codigo: string | null; nombre: string | null; maquinaBcNo: string }) => ({
    codigo: String(f.codigo ?? ''),
    nombre: String(f.nombre ?? ''),
    maquinaBcNo: String(f.maquinaBcNo).trim().toUpperCase(),
  }));
}

async function consultarTodos(equipos: EquipoLigado[], clasificador: Clasificador): Promise<Resultado[]> {
  const resultados: Resultado[] = new Array(equipos.length);
  let siguiente = 0;
  async function trabajador() {
    while (siguiente < equipos.length) {
      const i = siguiente++;
      const e = equipos[i];
      try {
        resultados[i] = { ...e, movimientos: clasificador.clasificar(await bcMovimientosDeMaquina(e.maquinaBcNo)), error: null };
      } catch (err) {
        console.error('costos BC de la máquina', e.maquinaBcNo, err);
        resultados[i] = { ...e, movimientos: [], error: (err as Error).message || 'No se pudo leer de Business Central.' };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(A_LA_VEZ, equipos.length) }, trabajador));
  return resultados;
}

export async function excelCostosBc(): Promise<{ archivo: Buffer; equipos: number; conError: number }> {
  const [equipos, clasificador] = await Promise.all([equiposLigados(), cargarClasificador()]);
  const resultados = await consultarTodos(equipos, clasificador);
  const archivo = XLSX.write(armarLibroCostosBc(resultados, new Date(), clasificador.categoriasLeidas), { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return { archivo, equipos: resultados.length, conError: resultados.filter((r) => r.error != null).length };
}
