// Presupuesto vs real de una obra con VALOR GANADO, por partida, por grupo y total.
// Cálculo puro (sin BC ni SQL) para poder probarlo; lo de leer las fuentes está en
// valor-ganado-bc.ts.
//
//   BAC  presupuesto a la conclusión  = importe de costo directo de la partida
//   AC   costo real                   = Σ movimientos de proyecto de consumo de la tarea
//   %    avance físico                = Cantidad de la línea de producción de BC (0–1)
//   EV   valor ganado                 = BAC × %
//   CV   variación del costo          = EV − AC        (+ ahorro, − sobrecosto)
//   CPI  rendimiento del costo        = EV ÷ AC        (≥ 1 bien, < 1 gastando de más)
//   ETC  estimado para terminar       = (BAC − EV) ÷ CPI
//   EAC  estimado a la conclusión     = AC + ETC
//   VAC  variación a la conclusión    = BAC − EAC      (+ sobra, − falta)
//
// Los grupos y el total NO suman los CPI/ETC de las partidas: suman BAC, AC y EV y
// recalculan los índices con esos totales (así se agrega el valor ganado).
//
// COSTO INDIRECTO (CI.SC servicios centrales, CI.PV postventa): va en su propio bloque.
// No se construye: se gana a medida que se construye lo directo, así que su avance es
// el avance físico del costo directo (EV directo ÷ BAC directo) — salvo que la tarea
// tenga línea de producción propia en BC, que manda.

export interface PartidaPresupuesto { codigo: string; nombre: string; grupo: string; bac: number }
export interface ConsumoTarea { tarea: string; tipo: string; costo: number; fecha?: string }
/** Avance físico por tarea, como fracción 0–1 (la Cantidad de la línea de producción). */
export interface AvanceTarea { tarea: string; fraccion: number }

export interface Metricas {
  bac: number;
  ac: number;
  ev: number;
  /** EV ÷ BAC × 100. En una partida es el avance reportado tal cual. */
  avancePct: number;
  cv: number;
  /** null = sin costo real todavía (no hay con qué medir el rendimiento). */
  cpi: number | null;
  /** null = hay gasto pero cero avance: el rendimiento es 0 y no se puede proyectar. */
  etc: number | null;
  eac: number | null;
  vac: number | null;
}

export interface FilaPartida extends Metricas {
  codigo: string;
  nombre: string;
  grupo: string;
  /** La partida no tiene línea de producción en BC: el avance cuenta como 0. */
  sinLineaAvance: boolean;
  /** Indirecto sin línea propia: el avance es el del costo directo. */
  avanceProrrateado: boolean;
}

export interface FilaGrupo extends Metricas { nombre: string; partidas: FilaPartida[] }

export interface ResultadoValorGanado {
  /** Costo directo (las partidas). */
  total: Metricas;
  grupos: FilaGrupo[];
  /** Bloque de costo indirecto; null si el presupuesto no trae líneas indirectas. */
  indirecto: FilaGrupo | null;
  /** Directo + indirecto: la obra completa. */
  general: Metricas;
  /** Costo real cargado a tareas que no están en el presupuesto (ni directo ni indirecto). */
  fuera: { tarea: string; costo: number }[];
  fueraTotal: number;
  /** Costo real por tipo de movimiento (artículo, recurso, cuenta), de lo que cae en el presupuesto. */
  porTipo: { tipo: string; costo: number }[];
  ultimoMovimiento: string | null;
  partidasSinLineaAvance: number;
}

const norm = (s: string) => s.trim().toUpperCase();

export function metricas(bac: number, ac: number, ev: number): Metricas {
  const cv = ev - ac;
  const cpi = ac > 0 ? ev / ac : null;
  // Lo que falta construir, valorado a presupuesto. Si el avance pasa de 100 % ya
  // no falta nada (no se devuelve plata por adelantarse).
  const falta = Math.max(0, bac - ev);
  // Sin costo real todavía no hay rendimiento medido: se asume 1 (lo que falta cuesta
  // lo presupuestado). Con gasto y cero avance el rendimiento es 0: no se proyecta.
  const etc = cpi === null ? falta : cpi > 0 ? falta / cpi : (falta === 0 ? 0 : null);
  const eac = etc === null ? null : ac + etc;
  const vac = eac === null ? null : bac - eac;
  return { bac, ac, ev, avancePct: bac > 0 ? (ev / bac) * 100 : 0, cv, cpi, etc, eac, vac };
}

/**
 * La partida del presupuesto a la que pertenece una tarea de proyecto: la misma
 * (1.1 → 1.1) o, si el proyecto se lleva a un nivel más fino, la partida más larga
 * que sea su prefijo (1.1.03 → 1.1). null = fuera del presupuesto.
 */
export function partidaDeTarea(tarea: string, codigos: string[]): string | null {
  const t = norm(tarea);
  let mejor: string | null = null;
  for (const c of codigos) {
    const k = norm(c);
    if (t === k) return c;
    if (t.startsWith(`${k}.`) && (!mejor || k.length > norm(mejor).length)) mejor = c;
  }
  return mejor;
}

export function calcularValorGanado(
  partidas: PartidaPresupuesto[],
  consumos: ConsumoTarea[],
  avance: AvanceTarea[],
  indirectos: PartidaPresupuesto[] = [],
): ResultadoValorGanado {
  // Directos e indirectos no comparten códigos (1.1 vs CI.SC): se buscan juntos.
  const codigos = [...partidas, ...indirectos].map((p) => p.codigo);
  const acPorPartida = new Map<string, number>();
  const fuera = new Map<string, number>();
  const tipos = new Map<string, number>();
  let ultimo: string | null = null;

  for (const c of consumos) {
    if (c.fecha && (!ultimo || c.fecha > ultimo)) ultimo = c.fecha;
    const p = partidaDeTarea(c.tarea, codigos);
    if (p === null) {
      const k = c.tarea || '(sin tarea)';
      fuera.set(k, (fuera.get(k) ?? 0) + c.costo);
      continue;
    }
    acPorPartida.set(p, (acPorPartida.get(p) ?? 0) + c.costo);
    tipos.set(c.tipo || 'Otro', (tipos.get(c.tipo || 'Otro') ?? 0) + c.costo);
  }

  const avancePorTarea = new Map<string, number>();
  for (const a of avance) avancePorTarea.set(norm(a.tarea), a.fraccion);

  const filas: FilaPartida[] = partidas.map((p) => {
    const tieneLinea = avancePorTarea.has(norm(p.codigo));
    const fraccion = tieneLinea ? (avancePorTarea.get(norm(p.codigo)) as number) : 0;
    const ac = acPorPartida.get(p.codigo) ?? 0;
    const m = metricas(p.bac, ac, p.bac * fraccion);
    // En la partida el % es el reportado, aunque el BAC sea 0.
    return {
      ...m, avancePct: fraccion * 100, codigo: p.codigo, nombre: p.nombre, grupo: p.grupo,
      sinLineaAvance: !tieneLinea, avanceProrrateado: false,
    };
  });

  // Grupos en el orden en que aparecen sus partidas.
  const orden: string[] = [];
  const porGrupo = new Map<string, FilaPartida[]>();
  for (const f of filas) {
    if (!porGrupo.has(f.grupo)) { porGrupo.set(f.grupo, []); orden.push(f.grupo); }
    (porGrupo.get(f.grupo) as FilaPartida[]).push(f);
  }
  const sumar = (fs: Metricas[]) => metricas(
    fs.reduce((s, f) => s + f.bac, 0),
    fs.reduce((s, f) => s + f.ac, 0),
    fs.reduce((s, f) => s + f.ev, 0),
  );
  const grupos: FilaGrupo[] = orden.map((nombre) => {
    const ps = porGrupo.get(nombre) as FilaPartida[];
    return { ...sumar(ps), nombre, partidas: ps };
  });

  const total = sumar(filas);

  // Indirectos: línea de producción propia si la hay; si no, el avance del directo.
  const avanceDirecto = total.bac > 0 ? total.ev / total.bac : 0;
  const filasInd: FilaPartida[] = indirectos.map((p) => {
    const propia = avancePorTarea.has(norm(p.codigo));
    const fraccion = propia ? (avancePorTarea.get(norm(p.codigo)) as number) : avanceDirecto;
    const m = metricas(p.bac, acPorPartida.get(p.codigo) ?? 0, p.bac * fraccion);
    return {
      ...m, avancePct: fraccion * 100, codigo: p.codigo, nombre: p.nombre, grupo: p.grupo,
      sinLineaAvance: false, avanceProrrateado: !propia,
    };
  });
  const indirecto: FilaGrupo | null = filasInd.length
    ? { ...sumar(filasInd), nombre: filasInd[0].grupo, partidas: filasInd }
    : null;

  const fueraLista = Array.from(fuera, ([tarea, costo]) => ({ tarea, costo }))
    .sort((a, b) => a.tarea.localeCompare(b.tarea, undefined, { numeric: true }));
  return {
    total,
    grupos,
    indirecto,
    general: sumar([...filas, ...filasInd]),
    fuera: fueraLista,
    fueraTotal: fueraLista.reduce((s, f) => s + f.costo, 0),
    porTipo: Array.from(tipos, ([tipo, costo]) => ({ tipo, costo })).sort((a, b) => b.costo - a.costo),
    ultimoMovimiento: ultimo,
    partidasSinLineaAvance: filas.filter((f) => f.sinLineaAvance).length,
  };
}
