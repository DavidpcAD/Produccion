// Clasificación de los costos que Business Central tiene cargados a una máquina.
// Seis clases, por reglas; la primera que aplica gana:
//
//   1. movimiento  corrección a mano de UN movimiento
//   2. codigo      cuenta, artículo o recurso exacto (vale para todas las máquinas)
//   3. categoria   categoría del artículo en BC (vale para todas las máquinas)
//   4. base        REGLAS_BASE (código y luego categoría); un recurso → operador
//   5. sin clasificar: cuenta o artículo sin regla todavía. Un artículo de categoría
//      desconocida cae acá y no en mantenimiento, para no inflarlo sin que se note.
//
// 1 a 3 se guardan en mant.ClasesCostoBc (clases-costo-db.ts). La descripción NO se
// usa: cambia según quién digita. Preventivo y correctivo van juntos en
// "mantenimiento": el movimiento de BC no trae ese dato.
//
// Sin imports de servidor: lo usan la ficha, el Excel y las pruebas.
import type { BcMovimientoMaquina } from '../compras/bc.ts';

export const CLASES_COSTO = [
  { id: 'posesion', nombre: 'Posesión', detalle: 'depreciación, seguro, marchamo', color: 'var(--ds-color-gray-500)' },
  { id: 'operador', nombre: 'Operador', detalle: 'mano de obra de operación', color: 'var(--ds-color-gray-300)' },
  { id: 'combustible', nombre: 'Combustible', detalle: 'diésel, gasolina', color: 'var(--ds-text)' },
  { id: 'mantenimiento', nombre: 'Mantenimiento', detalle: 'aceites, filtros, repuestos, taller', color: 'var(--ds-color-green-100)' },
  { id: 'mejora', nombre: 'Mejoras', detalle: 'agrega valor, no repara', color: 'var(--ds-color-yellow)' },
  { id: 'sin_clasificar', nombre: 'Sin clasificar', detalle: 'sin regla todavía', color: 'var(--ds-color-red-100)' },
] as const;

export type ClaseCosto = (typeof CLASES_COSTO)[number]['id'];
export type AlcanceRegla = 'movimiento' | 'codigo' | 'categoria';
export type OrigenClase = AlcanceRegla | 'base';

export interface ReglaClase {
  alcance: AlcanceRegla;
  /** Tipo de BC (Item, Resource, G/L Account) en las de código; '' en las demás. */
  tipo: string;
  /** N.º de movimiento, código o categoría, según el alcance. */
  clave: string;
  clase: ClaseCosto;
}

export interface MovimientoClasificado extends BcMovimientoMaquina {
  categoria: string | null;
  clase: ClaseCosto;
  /** Qué regla decidió la clase. */
  origen: OrigenClase;
}

/** Reglas de fábrica; las de la base les ganan. */
const REGLAS_BASE: ReglaClase[] = [
  // "Gasto por Depreciación Equipo y Maquinaria"
  { alcance: 'codigo', tipo: 'G/L Account', clave: '70-10-000-000-004', clase: 'posesion' },
  // Diésel: también por código, por si BC no da las categorías
  { alcance: 'codigo', tipo: 'Item', clave: 'M20-0016', clase: 'combustible' },
  // Grasa SD Polyurea: en BC está en EQUIPO_MENOR, pero es lubricante
  { alcance: 'codigo', tipo: 'Item', clave: 'M20-0024', clase: 'mantenimiento' },
  { alcance: 'categoria', tipo: '', clave: 'COMBUSTIBLE', clase: 'combustible' },
  { alcance: 'categoria', tipo: '', clave: 'REPUESTOS', clase: 'mantenimiento' },
];

const norm = (s: string | null | undefined) => (s ?? '').trim().toUpperCase();
const llave = (alcance: AlcanceRegla, tipo: string, clave: string) =>
  `${alcance}|${alcance === 'codigo' ? norm(tipo) : ''}|${norm(clave)}`;

export const nombreClase = (id: ClaseCosto): string => CLASES_COSTO.find((c) => c.id === id)!.nombre;

/** Clases que se pueden asignar a mano ("Sin clasificar" es la falta de regla). */
export const esClaseAsignable = (v: unknown): v is ClaseCosto => v !== 'sin_clasificar' && CLASES_COSTO.some((c) => c.id === v);

export function clasificarMovimientos(
  movimientos: BcMovimientoMaquina[],
  reglas: ReglaClase[],
  /** Código de artículo → categoría de BC. */
  categorias: ReadonlyMap<string, string>,
): MovimientoClasificado[] {
  const guardadas = new Map(reglas.map((r) => [llave(r.alcance, r.tipo, r.clave), r.clase]));
  const base = new Map(REGLAS_BASE.map((r) => [llave(r.alcance, r.tipo, r.clave), r.clase]));

  return movimientos.map((m) => {
    const categoria = m.tipo === 'Item' ? categorias.get(m.codigo) || null : null;
    const listo = (clase: ClaseCosto, origen: OrigenClase): MovimientoClasificado => ({ ...m, categoria, clase, origen });

    const porMovimiento = guardadas.get(llave('movimiento', '', String(m.entryNo)));
    if (porMovimiento) return listo(porMovimiento, 'movimiento');
    const porCodigo = guardadas.get(llave('codigo', m.tipo, m.codigo));
    if (porCodigo) return listo(porCodigo, 'codigo');
    const porCategoria = categoria ? guardadas.get(llave('categoria', '', categoria)) : undefined;
    if (porCategoria) return listo(porCategoria, 'categoria');

    const deBase = base.get(llave('codigo', m.tipo, m.codigo)) ?? (categoria ? base.get(llave('categoria', '', categoria)) : undefined);
    if (deBase) return listo(deBase, 'base');
    if (m.tipo === 'Resource') return listo('operador', 'base');
    return listo('sin_clasificar', 'base');
  });
}

export interface TotalClase {
  clase: ClaseCosto;
  movimientos: number;
  costo: number;
}

/** Una fila por clase, siempre las seis y en el mismo orden. */
export function totalesPorClase(movimientos: MovimientoClasificado[]): TotalClase[] {
  const totales = CLASES_COSTO.map((c): TotalClase => ({ clase: c.id, movimientos: 0, costo: 0 }));
  const porClase = new Map(totales.map((t) => [t.clase, t]));
  for (const m of movimientos) {
    const t = porClase.get(m.clase)!;
    t.movimientos += 1;
    t.costo += m.costoTotal;
  }
  return totales;
}

/** Costo por mes calendario, los últimos `cuantos` meses hasta el más reciente con datos. */
export function costoPorMes(movimientos: MovimientoClasificado[], cuantos = 12): { mes: string; costo: number }[] {
  const porMes = new Map<string, number>();
  for (const m of movimientos) {
    const mes = m.fecha?.slice(0, 7);
    if (mes) porMes.set(mes, (porMes.get(mes) ?? 0) + m.costoTotal);
  }
  const meses = [...porMes.keys()].sort();
  if (!meses.length) return [];
  const indice = (mes: string) => Number(mes.slice(0, 4)) * 12 + Number(mes.slice(5, 7)) - 1;
  const hasta = indice(meses[meses.length - 1]);
  const desde = Math.max(indice(meses[0]), hasta - cuantos + 1);
  const salida: { mes: string; costo: number }[] = [];
  for (let i = desde; i <= hasta; i++) {
    const mes = `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
    salida.push({ mes, costo: porMes.get(mes) ?? 0 });
  }
  return salida;
}
