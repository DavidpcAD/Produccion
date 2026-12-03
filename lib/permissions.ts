import type { JWTPayload } from './auth';

// ─────────────────────────────────────────────────────────────────────────
// La tabla dbo.Rol NO tiene NivelAdmin, pero el control de acceso de la app se
// basa en niveles (1=empleado, 2=admin, 4=superadmin). Acá se centraliza la
// correspondencia Rol→nivel; para ajustar permisos, editá SOLO estos mapas.
//
// El nivel se resuelve por MÓDULOS (roles de Producción) o por NOMBRE (roles
// legacy de otras apps), nunca por idRol. Antes había un `ROLE_LEVEL_BY_ID`
// ({1:4, 2:1, 3:2, 4:2, 5:1, 6:1}) como último recurso, y un id no significa lo
// mismo en cada base: en AdelantePRO los idRol 4 y 5 son "Digitacion general" y
// "Digitacion maderas" (del app de Digitación), no "Jefe de Cuadrillas" y
// "Proveeduría". Atar un permiso a ese número es atarlo a una coincidencia.
// ─────────────────────────────────────────────────────────────────────────

// Fallback por nombre (por si los IDs cambian en otra instancia). Se compara en
// minúsculas y sin espacios extra. Aquí se define qué rol da qué nivel.
const ROLE_LEVEL_BY_NAME: Record<string, number> = {
  'superadministrador': 4,
  'super administrador': 4,
  'superadmin': 4,
  'super admin': 4,
  'administrador': 4,
  'contabilidad': 1,
  // OJO: acá NO van los roles de Producción (Ingenieria, Presupuestista,
  // Administracion…). Su nivel se DERIVA de sus módulos en `nivelDeRol`, que es
  // lo correcto, y listarlos por nombre además es peligroso: los nombres se
  // repiten entre apps. Estaban 'digitacion general|maderas' y 'digitador' → 4
  // pensando en el rol *Administracion·Digitacion* de Producción, pero esos son
  // TAMBIÉN los nombres de los roles del app de Digitación (idApp 1). Desde que
  // ambos padrones viven en AdelantePRO, seis usuarios de Digitación
  // (mauricio, jessi, fabian, jerson, bryan, alessandra) quedaban con nivel 4
  // en Producción —sin ningún rol de idApp 10— y con eso pasaban el nivel 4 que
  // exige /compras. Se quitaron: ellos siguen igual en SU app, que no usa este
  // archivo, y en Producción caen al nivel que les da su rol legacy.
  // Roles legacy (otras apps) que aún aparecen:
  'ingeniero residente': 2,
  'jefe de cuadrillas': 2,
  'maestro de obras': 1,
  'proveeduría': 1,
  'proveeduria': 1,
  'facturador bodega': 1,
};

// Nivel que exige cada módulo (la acción más alta que contiene). El nivel de un
// rol de Producción se DERIVA de sus módulos, así no depende de calzar nombres.
const MODULE_LEVEL: Record<string, number> = {
  dashboard: 1, presupuesto: 4, ingenieria: 4, avance: 2, concreto: 4, desembolsos: 1,
  // Bodega solo crea y ve SUS pedidos: no aprueba ni registra en BC, así que su
  // rol no debe elevar el nivel del usuario (con 4 entraría a todo lo demás).
  bodega: 1,
  // Recepción de material y facturas. Mismo criterio que bodega: no eleva el nivel.
  recepcion: 1,
  admin: 4,
  // Mantenimiento es operativo: no debe elevar el nivel del usuario (con 4 vería
  // todo lo demás). El rol "Mantenimiento" queda en nivel 1, igual que Bodega.
  mantenimiento: 1,
  // Gerencia solo VE KPIs (lectura): no debe elevar el nivel del usuario. El rol
  // "Gerencia" queda en nivel 1; entra a su tablero por módulo, no por nivel.
  gerencia: 1,
  // Operario de maquinaria: solo la app móvil (checklist antes de arrancar). No
  // eleva el nivel: con su rol no abre nada más de Producción.
  maquinaria: 1,
  // Mecánico: solo la app móvil (taller: máquinas, OT y repuestos). Igual que el
  // operario, no eleva el nivel ni abre pantallas de la web.
  mecanico: 1,
};

/** Calcula el nivelAdmin efectivo a partir de los roles del usuario.
 *  Para roles de Producción (idApp 10) el nivel se deriva de sus módulos
 *  (rol+tipo); para los legacy de otras apps se usa el mapa por nombre/ID. */
/** Nivel de UN rol. Roles de Producción: se deriva de sus módulos (rol+tipo);
 *  roles de otras apps: por nombre. Sin coincidencia, el mínimo (1). */
export function nivelDeRol(r: { nombre?: string; idApp?: number; tipo?: string }): number {
  const porNombre = r.nombre ? ROLE_LEVEL_BY_NAME[r.nombre.trim().toLowerCase()] : undefined;
  if (r.idApp !== undefined && r.idApp !== PROD_APP_ID) {
    // Rol de OTRA app: nivel legacy por nombre (no lo eleva el modelo nuevo).
    return porNombre ?? 1;
  }
  const m = modulosDeRol(r.nombre, r.tipo);
  if (m === '*') return 4;
  if (m) return Math.max(...m.map((mod) => MODULE_LEVEL[mod] ?? 1));
  return porNombre ?? 1;
}

export function computeNivelAdmin(
  roles: Array<{ idRol: number; nombre?: string; idApp?: number; tipo?: string }>,
): number {
  let max = 0;
  for (const r of roles) {
    const lvl = nivelDeRol(r);
    if (lvl > max) max = lvl;
  }
  return max;
}

export function requireMinLevel(session: JWTPayload | null, level: number): boolean {
  if (!session) return false;
  return session.nivelAdmin >= level;
}

export function getRouteLevel(pathname: string): number {
  if (pathname.startsWith('/login')) return 0;
  // API de las apps móviles: no usan la cookie sino `Authorization: Bearer`, así
  // que el proxy (que solo mira la cookie) las deja pasar y CADA handler valida
  // el token, la sesión en la base y el módulo (ver lib/movil/sesion.ts).
  if (pathname.startsWith('/api/movil/')) return 0;
  // Órdenes de Compra (Ingeniería / Proveeduría / Aprobación): por ahora SOLO superadmin,
  // hasta definir los roles reales (Ingeniería / Gerencia / etc.). Cubre páginas y API.
  if (pathname.startsWith('/compras') || pathname.startsWith('/api/compras')) return 4;
  // Integración BC: escribir a BC (reportar/registrar) exige superadmin (N4); ver
  // el listado/detalle/presupuestos desde N2. Los /api/bc/{dimensions,jobs,tasks,
  // inventory-groups} existentes quedan intactos (default N1, los usa el editor de obras).
  if (pathname.startsWith('/api/bc/reportar') || pathname.startsWith('/api/bc/registrar')) return 4;
  if (pathname.startsWith('/api/bc/preview') || pathname.startsWith('/api/bc/resumen')) return 2;
  if (pathname.startsWith('/api/presupuestos')) return 2;
  // Reporte de inventario (snapshot a SQL para Reportes): SOLO Super Admin. Va antes
  // que el /bc genérico. El endpoint /api/bc/inventario/almacen además se auto-gatea
  // a N4 en su handler.
  if (pathname.startsWith('/bc/reporte-inventario')) return 4;
  if (pathname.startsWith('/bc/presupuesto-liquidado')) return 4;
  // Almacenes (marca Real/Virtual): solo Super Admin, pantalla y API.
  if (pathname.startsWith('/bc/almacenes') || pathname.startsWith('/api/bc/almacenes')) return 4;
  if (pathname.startsWith('/bc')) return 2;
  if (pathname.startsWith('/apps')) return 4;
  if (pathname.startsWith('/roles')) return 4;
  if (pathname.startsWith('/cuentas')) return 4;
  if (pathname.startsWith('/obras')) return 2;
  if (pathname.startsWith('/usuarios/nuevo') || pathname.startsWith('/usuarios/') && pathname.includes('/editar')) return 2;
  if (pathname.startsWith('/proyectos') || pathname.startsWith('/cuadrillas')) return 2;
  if (pathname.startsWith('/encargados')) return 2;
  if (pathname.startsWith('/auditoria')) return 2;
  // Pantallas que el Sidebar ya mostraba con `minLevel` pero que acá caían al
  // default 1: quien no las ve en el menú igual entraba escribiendo la URL.
  // Los números son EXACTAMENTE los de SIDEBAR_ITEMS (components/layout/Sidebar.tsx);
  // si cambia uno, cambian los dos.
  if (pathname.startsWith('/partidas')) return 4;
  if (pathname.startsWith('/presupuesto')) return 2;
  if (pathname.startsWith('/concreto')) return 2;
  if (pathname.startsWith('/desembolsos')) return 2;
  // Mantenimiento: el acceso real lo da el MÓDULO del rol (gobierna para quien
  // tiene rol de Producción). El nivel 4 solo cierra la puerta a los usuarios
  // SIN rol de Producción —que caen por nivel— para que nadie llegue por URL.
  if (pathname.startsWith('/mantenimiento')) return 4;
  // Gerencia: igual criterio que Mantenimiento. El acceso real lo da el MÓDULO
  // 'gerencia' del rol; el nivel 4 solo cierra la puerta por URL a quien NO tiene
  // rol de Producción (cae por nivel).
  if (pathname.startsWith('/gerencia')) return 4;
  if (pathname.startsWith('/utilidades')) return 2;
  if (pathname.startsWith('/avance')) return 2;
  if (pathname.startsWith('/marcaje')) return 2;
  // Reporte H4 son las marcas de TODO el personal (entradas, salidas, anomalías).
  // Acá va también la API porque sus rutas no traen chequeo propio de nivel.
  if (pathname.startsWith('/reporte-h4') || pathname.startsWith('/api/reporte-h4')) return 2;
  if (pathname.startsWith('/usuarios')) return 1;
  return 1;
}

// ─────────────────────────────────────────────────────────────────────────
// Acceso por ROL → MÓDULOS (modelo de Producción). Cada rol de Producción entra
// solo a sus módulos; Super Admin a todos. Los roles de OTRAS apps no cuentan
// aquí: si un usuario no tiene ningún rol de Producción, computeAllowedModules
// devuelve null (el front cae al filtro por nivel de siempre, así nadie queda
// sin menú). Para ajustar qué ve cada rol, editá SOLO estos mapas.
// ─────────────────────────────────────────────────────────────────────────
export type Modulo =
  | 'dashboard' | 'presupuesto' | 'ingenieria' | 'avance' | 'concreto' | 'desembolsos'
  // Dos cosas distintas dentro de Órdenes de Compra:
  //   · 'bodega'    (rol "Bodega", ej. jersonm) PIDE material para el stock de bodega:
  //     lo mismo que un ingeniero, solo en "Mis solicitudes".
  //   · 'recepcion' RECIBE el material y sus facturas ("Órdenes por recibir" /
  //     "Recibidas"). Lo lleva Fábrica de Maderas, que pide Y recibe lo suyo.
  | 'bodega' | 'recepcion' | 'admin'
  // 'cuadrillas' es su PROPIO módulo, aparte de 'ingenieria'. Se mantiene separado
  // para poder darlo/quitarlo sin tocar Órdenes de Compra. Hoy lo llevan Ingeniería
  // (los tres tipos), el Super Admin y el rol legacy "Jefe de cuadrillas" (que entra
  // por nivel, sin módulo de Producción). Estuvo fuera de Ingeniería entre el
  // 2026-10-07 y el 2026-10-22, cuando David lo devolvió.
  | 'cuadrillas'
  // Mantenimiento (Control de Reparaciones): equipos, OTs, preventivo, repuestos.
  // Módulo propio del rol "Mantenimiento" (idApp 10); nadie más lo ve salvo Super
  // Admin. El app en sí se embebe (ver app/(protected)/mantenimiento).
  | 'mantenimiento'
  // Gerencia (KPI Adelante): tablero de KPIs para el equipo gerencial. Módulo
  // propio del rol "Gerencia" (idApp 10) y EXCLUSIVO: SOLO lo ve ese rol, ni
  // siquiera el Super Admin (ver MODULOS_EXCLUSIVOS). Es solo lectura (datos de
  // ejemplo del prototipo), sin API propia. Ver app/(protected)/gerencia.
  | 'gerencia'
  // Operario de maquinaria (rol "Operario Maquinaria", idApp 10): SOLO la app
  // móvil de maquinaria (checklist antes de arrancar, solicitar material,
  // reportar avería), con su API en /api/movil/maquinaria. No tiene pantallas en
  // la web. EXCLUSIVO: el Super Admin no lo hereda por el comodín.
  | 'maquinaria'
  // Mecánico (rol "Mecánico", idApp 10): SOLO la app móvil de maquinaria, en su
  // vista de taller: ve TODAS las máquinas y sus OT, las empieza y las termina
  // (cuánto duró y qué repuestos de mant.Repuestos usó). API en
  // /api/movil/taller. EXCLUSIVO, igual que 'maquinaria'.
  | 'mecanico';

/** ── Interruptor de "Avance de obra" ──────────────────────────────────────
 *  El módulo está incompleto, así que NO sale a producción todavía: en `false`
 *  desaparece del menú, del dashboard y de sus rutas — nadie entra a /avance,
 *  ni Super Admin. Los catálogos que viven bajo /avance (tipos de casa,
 *  sprints, sub-partidas, pesos) son de Presupuesto y siguen abiertos.
 *  Para volver a publicarlo: poner `true`. Nada más. */
export const AVANCE_OBRA_ACTIVO = false;

const MODULOS_BASE: Modulo[] =
  ['dashboard', 'presupuesto', 'ingenieria', 'avance', 'concreto', 'desembolsos', 'bodega', 'recepcion', 'admin', 'cuadrillas', 'mantenimiento', 'gerencia', 'maquinaria', 'mecanico'];

/** Módulos publicados (los apagados no salen para nadie). */
export const MODULOS_TODOS: Modulo[] =
  MODULOS_BASE.filter((m) => m !== 'avance' || AVANCE_OBRA_ACTIVO);

/** Módulos EXCLUSIVOS: el comodín '*' (Super Admin) NO los otorga. Solo los ve el
 *  rol que los tiene asignado explícitamente. Gerencia es así por pedido de David
 *  (2026-10-29): el tablero de KPIs es SOLO del rol "Gerencia", ni el Super Admin
 *  lo ve. (Un usuario que tenga Super Admin Y Gerencia sí lo ve, por su rol Gerencia.) */
export const MODULOS_EXCLUSIVOS: Modulo[] = ['gerencia', 'maquinaria', 'mecanico'];

/** Cómo se llama cada módulo para una persona. Se usa al rebotar a alguien de
 *  una ruta que no le toca: decirle "no tenés acceso a Desembolsos" es una
 *  explicación; dejarlo caer callado en otra pantalla parece la app rota. */
const NOMBRE_MODULO: Record<Modulo, string> = {
  dashboard: 'esa pantalla',
  presupuesto: 'Presupuesto',
  ingenieria: 'Órdenes de Compra',
  avance: 'Avance de obra',
  concreto: 'Concreto',
  desembolsos: 'Desembolsos',
  bodega: 'Órdenes de Compra',
  recepcion: 'Recibir material',
  admin: 'Administración',
  cuadrillas: 'Cuadrillas',
  mantenimiento: 'Mantenimiento',
  gerencia: 'Gerencia',
  maquinaria: 'la app de maquinaria',
  mecanico: 'la app de maquinaria (taller)',
};

/** Pantallas que comparten módulo pero tienen nombre propio. Casi todas caen en
 *  'admin', que agrupa cosas que no se parecen en nada: contestarle
 *  "no abrís Administración" a quien pidió Utilidades no explica nada. */
const NOMBRE_RUTA: { prefijo: string; nombre: string }[] = [
  // Dentro de /compras/facturacion conviven dos oficios. Las pestañas de
  // CONTABILIDAD van primero —gana la coincidencia más específica— porque a un
  // bodeguero, que SÍ abre "Recibir material", decirle que no lo abre sería
  // falso: lo que no abre son las notas de crédito.
  { prefijo: '/compras/facturacion/notas-credito', nombre: 'Órdenes de Compra' },
  { prefijo: '/compras/facturacion/cargo', nombre: 'Órdenes de Compra' },
  { prefijo: '/compras/facturacion/todas', nombre: 'Órdenes de Compra' },
  { prefijo: '/compras/facturacion/archivo', nombre: 'Órdenes de Compra' },
  // El resto de la recepción la abren DOS módulos con nombres distintos
  // (ingenieria + recepcion); sin esta línea caía en el genérico "esa pantalla".
  // Se usa el rótulo del menú.
  { prefijo: '/compras/facturacion', nombre: 'Recibir material' },
  { prefijo: '/utilidades', nombre: 'Utilidades' },
  { prefijo: '/reporte-h4', nombre: 'el Reporte H4' },
  { prefijo: '/marcaje', nombre: 'Marcaje' },
  { prefijo: '/auditoria', nombre: 'Auditoría' },
  { prefijo: '/compras/aprobacion', nombre: 'Aprobación de órdenes' },
  { prefijo: '/bc', nombre: 'Business Central' },
];

/** Nombre legible de lo que hay detrás de una ruta ("Desembolsos", "Concreto").
 *  Para rutas sin módulo propio devuelve algo neutro: nunca una ruta cruda, que
 *  no le dice nada a nadie. */
export function nombreDeRuta(pathname: string): string {
  const p = pathname.startsWith('/api/') ? pathname.slice(4) : pathname;
  const propio = NOMBRE_RUTA.find((r) => p === r.prefijo || p.startsWith(r.prefijo + '/'));
  if (propio) return propio.nombre;
  const mods = modulosDeRuta(pathname);
  // Varias rutas de Compras las abren dos módulos; el nombre es el mismo.
  const nombres = Array.from(new Set(mods.map((m) => NOMBRE_MODULO[m])));
  return nombres.length === 1 ? nombres[0] : 'esa pantalla';
}

/** ¿El módulo está publicado? (respeta los interruptores de arriba). */
export function moduloPublicado(m: Modulo): boolean {
  return MODULOS_TODOS.includes(m);
}

const norm = (s?: string) => (s ?? '').trim().toLowerCase();

/** Roles "satélite": una fábrica que pide su material a SU almacén y recibe SOLO lo
 *  que entra a SUS bodegas. La bodega central, en cambio, recibe todo lo que llega.
 *  Los códigos son los de la tabla Location de BC.
 *
 *  · `pide`: el almacén con el que ARRANCA su pedido con ALM o Stock. Desde el
 *    2026-11-19 la fábrica pide TODO a ALM-FAB ("ALMACEN FABRICA", nuevo en BC), que
 *    reemplaza a las bodegas F-* (F-MADERAS, F-METALES, F-AGREGADO, F-PREFA…); desde
 *    el 2026-11-24 las F-* no le salen a nadie (ver `almacenesParaPedir`).
 *    Hoy el rol lo tienen solo Alessandra y Bryan.
 *  · `recibe`: ALM-FAB y las dos de Maderas —F-MADERAS ("Fabrica Maderas") y
 *    F-MAD-NUE ("Fabrica Maderas Nuevas")—, que todavía tienen órdenes en camino. */
const ALMACENES_DE_FABRICA: { rol: RegExp; pide: string; recibe: string[] }[] = [
  { rol: /^fabrica.*madera/, pide: 'ALM-FAB', recibe: ['ALM-FAB', 'F-MADERAS', 'F-MAD-NUE'] },
];

/** Almacenes en los que recibe este usuario, o `null` si recibe TODO lo que llega.
 *  Se decide por el NOMBRE del rol y no por el módulo, porque Bodega y Fábrica de
 *  Maderas llevan los mismos módulos y se diferencian justo en esto.
 *  Una fábrica que todavía no esté en el mapa de arriba cae en `null` (recibe todo),
 *  que es exactamente lo que hace hoy: acá no se le quita acceso a nadie. */
export function almacenesQueRecibe(roleNames?: string[]): string[] | null {
  const codigos = new Set<string>();
  for (const r of roleNames ?? []) {
    const n = norm(r);
    for (const f of ALMACENES_DE_FABRICA) if (f.rol.test(n)) f.recibe.forEach((a) => codigos.add(a));
  }
  return codigos.size ? [...codigos] : null;
}

/** Almacén al que pide este usuario por ser de una fábrica (ALM-FAB), o `null` si
 *  no es de ninguna: ese pide a los almacenes físicos de siempre. */
export function almacenQuePide(roleNames?: string[]): string | null {
  for (const r of roleNames ?? []) {
    const n = norm(r);
    const f = ALMACENES_DE_FABRICA.find((x) => x.rol.test(n));
    if (f) return f.pide;
  }
  return null;
}

/** ¿Es el rol de una fábrica satélite? (Fábrica de Maderas, hoy la única). */
function esFabricaMaderas(n: string): boolean {
  return n.startsWith('fabrica') && n.includes('madera');
}

/**
 * Módulos de un rol de Producción, según su NOMBRE y su TIPO (dbo.TipoRol).
 * Los roles de Producción (idApp 10) comparten nombre (Administracion ×3,
 * Ingenieria ×3) y se distinguen por el tipo — igual que en la pantalla de roles.
 * '*' = todo · undefined = no es rol de Producción (no cuenta).
 */
function modulosDeRol(nombre?: string, tipo?: string): Modulo[] | '*' | undefined {
  const n = norm(nombre), t = norm(tipo);
  // Super Admin (por nombre o por tipo de "Administracion")
  if (n.startsWith('superadmin') || n === 'super admin' || n === 'administrador' ||
      t === 'super admin' || t === 'superadmin' || t === 'superadministrador') return '*';
  // Presupuestista: su módulo 'presupuesto' MÁS 'bodega' para hacer pedidos de
  // material en "Mis solicitudes" (decisión de David 2026-12-03), igual que
  // Mantenimiento. No recibe material ni entra a proveeduría/aprobación. Su
  // pantalla de entrada sigue siendo /proyectos (va antes que Compras).
  if (n === 'presupuestista') return ['presupuesto', 'bodega'];
  // Gerencia (KPI Adelante): su único módulo 'gerencia' (tablero de KPIs). Se
  // matchea por NOMBRE, igual que presupuestista/mantenimiento (el tipo del rol es
  // "General"/vacío). Es EXCLUSIVO: el '*' del Super Admin NO lo otorga, solo este rol.
  if (n === 'gerencia' || n === 'gerente') return ['gerencia'];
  // Ingeniería = Órdenes de Compra ('ingenieria'), Avance de obra ('avance') y
  // Cuadrillas ('cuadrillas'). Si Avance está apagado, computeAllowedModules lo saca.
  // El 2026-10-07 se le había quitado 'cuadrillas' (el ingeniero "no administra
  // cuadrillas"); el 2026-10-22 David lo revirtió —los ingenieros de obra ocupan ver
  // las cuadrillas y sus integrantes— así que vuelve a verlas y administrarlas, como
  // antes de ese cambio.
  if (n === 'ingenieria' || n === 'ingeniería' || n === 'ingeniero' || n.startsWith('ingeniero ')) return ['ingenieria', 'avance', 'cuadrillas'];
  if (n === 'administracion' || n === 'administración') {
    // Digitación (jessieCor): decisión de David 21/08/2026 — este rol pasa a ser SOLO
    // de Órdenes de Compra (pedir material, igual que Bodega/Locales) y deja de abrir
    // Concreto. Ojo: con esto el módulo de Concreto queda solo para Super Admin.
    if (t === 'digitacion' || t === 'digitación') return ['bodega'];
    if (t === 'contabilidad' || t === 'contabilidad general') return ['desembolsos'];
    // Administración de LOCALES (ej. milenav): pide material igual que un ingeniero,
    // así que lleva el mismo módulo que Bodega (solo "Mis solicitudes", ver
    // modulosDeRuta). No recibe material ni entra a proveeduría/aprobación.
    if (t.startsWith('local')) return ['bodega'];
    return undefined; // "Administracion" sin tipo reconocido → no scopea (fallback)
  }
  // El mismo rol si en RH quedó con todo en el NOMBRE ("Administracion Locales")
  // en vez de nombre + tipo.
  if (n.startsWith('administracion') && n.includes('local')) return ['bodega'];
  // Mantenimiento (ingeniero de mantenimiento, ej. Steven): su módulo propio
  // 'mantenimiento' (Control de Reparaciones) MÁS 'bodega' para pedir material de
  // repuestos en "Mis solicitudes" —como dice la descripción del rol en RH—. No
  // recibe material ni entra a proveeduría/aprobación. Se matchea por NOMBRE (el
  // tipo del rol es "General"), igual que presupuestista/bodega.
  if (n === 'mantenimiento') return ['mantenimiento', 'bodega'];
  // Operario de maquinaria: solo la app móvil. Por NOMBRE (tipo "General").
  if (n === 'operario maquinaria' || n === 'operario de maquinaria') return ['maquinaria'];
  // Mecánico: la app móvil en su vista de taller. Por NOMBRE, con o sin tilde.
  if (n === 'mecánico' || n === 'mecanico') return ['mecanico'];
  // Bodega (hoy solo jerson): pide material como un ingeniero Y recibe el material.
  // Nada más: no entra a proveeduría, aprobación ni a las herramientas del ingeniero.
  if (n === 'bodega') return ['bodega', 'recepcion'];
  // Fábrica de Maderas: igual que Bodega —pide y recibe—, pero es un satélite: solo
  // recibe el material que entra a SUS bodegas (ver almacenesQueRecibe).
  if (esFabricaMaderas(n)) return ['bodega', 'recepcion'];
  // Legacy / nombres explícitos
  if (n.startsWith('digitacion') || n.startsWith('digitación') || n === 'digitador') return ['concreto'];
  if (n === 'contabilidad') return ['desembolsos'];
  return undefined;
}

/**
 * Módulos permitidos para un usuario según sus roles de Producción (rol + tipo).
 * → `null` significa "sin rol de Producción": el front usa el filtro por nivel
 *   de siempre (fallback seguro, no deja a nadie sin menú).
 */
/** idApp de la app Producción en dbo.Rol. Solo estos roles definen el acceso. */
export const PROD_APP_ID = 10;

export function computeAllowedModules(
  roles: Array<{ idRol: number; nombre?: string; idApp?: number; tipo?: string }>,
): Modulo[] | null {
  const mods = new Set<Modulo>(['dashboard']);
  let known = false;
  let comodin = false; // algún rol es Super Admin ('*')
  // Solo cuentan los roles de Producción (idApp 10). Los de otras apps (ej. un
  // "Administrador" legacy) NO deben dar acceso aquí.
  for (const r of roles) {
    if (r.idApp !== undefined && r.idApp !== PROD_APP_ID) continue;
    const m = modulosDeRol(r.nombre, r.tipo);
    if (m === undefined) continue;
    known = true;
    if (m === '*') { comodin = true; continue; }
    for (const x of m) mods.add(x);
  }
  // El '*' (Super Admin) da TODOS los módulos publicados MENOS los exclusivos (ver
  // MODULOS_EXCLUSIVOS). Se resuelve DESPUÉS del loop —y no con un return al toparse
  // con '*'— para no perder un módulo exclusivo que otro rol del MISMO usuario sí
  // otorgue (ej. alguien que sea Super Admin Y Gerencia).
  if (comodin) for (const x of MODULOS_TODOS) if (!MODULOS_EXCLUSIVOS.includes(x)) mods.add(x);
  // Los módulos apagados (ver AVANCE_OBRA_ACTIVO) no se entregan a nadie.
  return known ? [...mods].filter(moduloPublicado) : null;
}

/** Etiqueta de rol para mostrar en el pie del menú: el rol de Producción
 *  (idApp 10) con su tipo — "Ingenieria · Electrico", "Presupuestista · General".
 *  Toma el primer rol de Producción con nombre; si no hay ninguno devuelve
 *  undefined y el front cae a la etiqueta por nivel (no deja a nadie sin rótulo).
 *  El tipo solo existe en producción (dbo.TipoRol); en dev muestra solo el nombre. */
export function rolLabelDeUsuario(
  roles: Array<{ nombre?: string; idApp?: number; tipo?: string }>,
): string | undefined {
  const prod = roles.find(
    (r) => (r.idApp === undefined || r.idApp === PROD_APP_ID) && (r.nombre ?? '').trim(),
  );
  if (!prod) return undefined;
  const nombre = (prod.nombre ?? '').trim();
  const tipo = (prod.tipo ?? '').trim();
  return tipo ? `${nombre} · ${tipo}` : nombre;
}

/** Módulo de Producción al que pertenece una ruta (para gatear páginas). */
/** APIs de CATÁLOGO que lee más de un módulo y que por eso NO se pueden atar a
 *  uno solo: Cuadrillas (ingeniería) lee obras y usuarios, Partidas lee sprints,
 *  Compras lee obras… Atarlas rompería pantallas ajenas — es la trampa que avisa
 *  el comentario que estaba en proxy.ts. Siguen gateadas por NIVEL, igual
 *  que hoy; lo que se cierra con el módulo son las pantallas y las APIs propias
 *  de cada módulo. Son todas de solo lectura. */
const API_CATALOGO_COMPARTIDO = [
  '/api/obras', '/api/proyectos', '/api/usuarios', '/api/cuadrillas',
  '/api/partidas', '/api/subpartidas', '/api/etapas', '/api/tipos-obra',
  '/api/catalogos', '/api/encargados-partida',
];

export function getRouteModule(pathname: string): Modulo {
  // Una API pertenece al MISMO módulo que su pantalla: `/api/desembolsos/...` es
  // de Desembolsos igual que `/desembolsos/...`. Sin esto, todo `/api/*` que no
  // fuera de compras o concreto caía en 'dashboard' —o sea, abierto a cualquiera
  // con nivel— y la pantalla quedaba cerrada mientras su API contestaba igual.
  if (API_CATALOGO_COMPARTIDO.some((c) => pathname === c || pathname.startsWith(c + '/') || pathname.startsWith(c + '?'))) {
    return 'dashboard';
  }
  const p = pathname.startsWith('/api/') ? pathname.slice(4) : pathname;
  if (p === '/' ) return 'dashboard';
  // Reporte de inventario → módulo 'admin' (solo Super Admin), antes que el /bc
  // genérico que es del dominio Presupuesto. Así el menú lo esconde para el resto.
  if (p.startsWith('/bc/reporte-inventario')) return 'admin';
  if (p.startsWith('/bc/presupuesto-liquidado')) return 'admin';
  if (p.startsWith('/bc/almacenes')) return 'admin';
  // Business Central (integración de avance + presupuestos por obra) = dominio Presupuesto.
  if (p.startsWith('/bc') || p.startsWith('/presupuestos')) return 'presupuesto';
  // Catálogos que viven bajo /avance pero son del dominio de Partidas (Presupuesto).
  // Catálogos de obra (pestañas de /partidas): viven bajo /avance pero son de
  // Presupuesto, así que NO los apaga el interruptor de Avance de obra.
  if (p.startsWith('/avance/tipos-casa') || p.startsWith('/avance/sprints') ||
      p.startsWith('/avance/sub-partidas') || p.startsWith('/avance/pesos')) return 'presupuesto';
  if (p.startsWith('/obras') || p.startsWith('/proyectos') || p.startsWith('/partidas') || p.startsWith('/presupuesto')) return 'presupuesto';
  // Aprobación OC es solo de Super Admin (no de los ingenieros).
  if (p.startsWith('/compras/aprobacion')) return 'admin';
  if (p.startsWith('/avance')) return 'avance';
  // Cuadrillas es su PROPIO módulo. La abren Ingeniería (los tres tipos), el Super
  // Admin y el rol legacy "Jefe de cuadrillas" (por nivel). /encargados y /compras
  // siguen siendo del módulo 'ingenieria'.
  if (p.startsWith('/cuadrillas')) return 'cuadrillas';
  if (p.startsWith('/encargados') || p.startsWith('/compras')) return 'ingenieria';
  if (p.startsWith('/concreto')) return 'concreto';
  if (p.startsWith('/desembolsos')) return 'desembolsos';
  // Mantenimiento: la página /mantenimiento y sus sub-rutas (la app de Steven
  // embebida; su API vive en SU propio deploy, no en Produccion).
  if (p.startsWith('/mantenimiento')) return 'mantenimiento';
  // Gerencia: la página /gerencia (tablero de KPIs) Y /gerencia-app/*, los
  // archivos de la app de Marcos que esa página carga en un iframe (están en
  // public/, y el proxy también los filtra: su matcher no excluye public). Sin API
  // propia (datos de ejemplo).
  if (p.startsWith('/gerencia')) return 'gerencia';
  // Marcaje va con Reporte H4: es la misma familia (marcas de los relojes de H4) y
  // no cuelga de ningún menú — se entra escribiendo la dirección. Sin esto caía en
  // 'dashboard', o sea abierto a cualquiera con rol de Producción.
  if (p.startsWith('/utilidades') || p.startsWith('/reporte-h4') || p.startsWith('/marcaje') || p.startsWith('/roles') || p.startsWith('/apps') || p.startsWith('/cuentas') || p.startsWith('/usuarios') || p.startsWith('/auditoria')) return 'admin';
  return 'dashboard';
}

// Subsecciones de Órdenes de Compra que son SOLO de Ingeniería (Bodega no entra):
// las otras etapas del flujo y las herramientas del ingeniero.
const COMPRAS_SOLO_INGENIERIA =
  /^\/(?:api\/)?compras\/proveeduria/;
const COMPRAS_INGENIERIA_INTERNO =
  // `resumen` va acá y no en la lista compartida con Bodega a propósito: es el
  // panorama de la plata (montos por año, saldo pendiente, proveedores a los que
  // corretearle, lo que BC tiene recibido sin facturar). Bodega pide material, no
  // lleva la compra.
  /^\/compras\/ingenieria\/(?:matriz|clasificaciones|plantillas|inventarios|seguimiento|devoluciones|resumen)/;
// Dentro de /compras/facturacion conviven DOS oficios: la RECEPCIÓN del material
// (bodeguero: por recibir, recibidas, el detalle y el registro de la recepción) y
// lo de CONTABILIDAD (Kattya: notas de crédito, cargos sobre factura, todas,
// archivo). El bodeguero entra solo a lo primero.
const COMPRAS_SOLO_CONTABILIDAD =
  /^\/compras\/facturacion\/(?:notas-credito|cargo|todas|archivo)/;

/**
 * Módulos que ABREN una ruta. Casi todas tienen uno solo (`getRouteModule`); las
 * de Órdenes de Compra se comparten:
 *   · /compras/ingenieria y las APIs del módulo → 'ingenieria' + 'bodega'
 *     (crear y ver pedidos; es lo único que hace Bodega)
 *   · proveeduría, facturación y las herramientas del ingeniero → 'ingenieria'
 *   · aprobación → 'admin' (como ya definía getRouteModule)
 * Se usa para gatear en el proxy y para armar el menú.
 */
export function modulosDeRuta(pathname: string): Modulo[] {
  if (pathname.startsWith('/compras') || pathname.startsWith('/api/compras')) {
    if (pathname.startsWith('/compras/aprobacion')) return ['admin'];
    // Las APIs del módulo las comparten los tres roles de Órdenes de Compra: no
    // están partidas por etapa (el scope real lo hace la pantalla). La excepción
    // son las notas de crédito, que son de contabilidad.
    if (pathname.startsWith('/api/compras')) {
      if (pathname.startsWith('/api/compras/notas-credito')) return ['ingenieria'];
      return ['ingenieria', 'bodega', 'recepcion'];
    }
    if (COMPRAS_SOLO_CONTABILIDAD.test(pathname)) return ['ingenieria'];
    // Recepción de material: el bodeguero (y también ingeniería).
    if (pathname.startsWith('/compras/facturacion')) return ['ingenieria', 'recepcion'];
    if (COMPRAS_SOLO_INGENIERIA.test(pathname) || COMPRAS_INGENIERIA_INTERNO.test(pathname)) return ['ingenieria'];
    return ['ingenieria', 'bodega'];
  }
  return [getRouteModule(pathname)];
}

// ─────────────────────────────────────────────────────────────────────────
// PANTALLA DE ENTRADA
//
// La app ya no tiene Dashboard: se entra directo a trabajar. Pero "directo a
// Proyectos" no sirve para todos —Proyectos es del módulo Presupuesto y un
// bodeguero o el de concreto no lo abren—, así que la entrada es la PRIMERA
// pantalla del menú que esa persona sí puede abrir, en el mismo orden en que la ve.
//
// OJO al tocar esto: la ruta que salga de acá tiene que pasar TAMBIÉN el filtro del
// proxy y el del layout (protected). Si devuelve una que alguno de los dos rebota,
// ese rebote vuelve a "/" y queda un ciclo infinito; por eso `puedeEntrar` repite
// las reglas de los dos en vez de confiar en una sola.
// ─────────────────────────────────────────────────────────────────────────

/** El menú, en orden y con el mismo `minLevel` que usa Sidebar.tsx. Tiene que quedar
 *  igual a esa lista: si acá sobra una ruta, la app entra a una pantalla que la
 *  persona no tiene en el menú. */
const RUTAS_DE_ENTRADA: { href: string; minLevel: number }[] = [
  { href: '/proyectos', minLevel: 2 },
  { href: '/obras', minLevel: 2 },
  { href: '/cuadrillas', minLevel: 2 },
  { href: '/partidas', minLevel: 4 },
  { href: '/presupuesto', minLevel: 2 },
  { href: '/bc/integracion', minLevel: 2 },
  { href: '/avance', minLevel: 2 },
  { href: '/concreto/dashboard', minLevel: 2 },
  // Gerencia: el rol "Gerencia" solo lleva este módulo, así que su pantalla de
  // entrada es el tablero de KPIs. Va DESPUÉS de /proyectos para no cambiar la
  // entrada del Super Admin (que sigue entrando en /proyectos).
  { href: '/gerencia', minLevel: 4 },
  // Mantenimiento va ANTES de Órdenes de Compra: el rol "Mantenimiento" también
  // lleva 'bodega' (pedir material), así que sin esto aterrizaría en "Mis
  // solicitudes" en vez de en su app. Va DESPUÉS de los módulos de Presupuesto
  // para que el Super Admin siga entrando en /proyectos, no en Mantenimiento.
  { href: '/mantenimiento', minLevel: 4 },
  { href: '/compras/ingenieria', minLevel: 4 },
  { href: '/compras/aprobacion', minLevel: 4 },
  { href: '/compras/facturacion', minLevel: 4 },
  { href: '/desembolsos/dashboard', minLevel: 2 },
  { href: '/utilidades', minLevel: 2 },
  { href: '/reporte-h4', minLevel: 2 },
];

function puedeEntrar(item: { href: string; minLevel: number }, modules: string[] | undefined, nivelAdmin: number): boolean {
  const { href, minLevel } = item;
  // Módulo apagado (Avance de obra, ver AVANCE_OBRA_ACTIVO): no existe para nadie.
  if (!moduloPublicado(getRouteModule(href))) return false;
  // 1) ¿Está en SU menú? Es la misma regla del Sidebar: con rol de Producción manda
  //    el módulo; sin él, el nivel.
  const enElMenu = modules
    ? modulosDeRuta(href).some((m) => modules.includes(m))
    : nivelAdmin >= minLevel;
  if (!enElMenu) return false;
  // 2) ¿La deja pasar el proxy? La MISMA función que usa el proxy, no una copia:
  //    sin esto la entrada puede caer en una ruta que el proxy rebota de vuelta a
  //    "/" (bucle) o descartar una que sí pasa (y entonces le dice a la persona
  //    que no tiene pantallas cuando sí las tiene).
  return puedeAbrirRuta(href, modules, nivelAdmin, getRouteLevel(href));
}

/** A dónde entra esta persona al abrir la app. `null` = su rol no habilita ninguna
 *  pantalla (hay que decírselo, no mandarla a dar vueltas). */
export function rutaDeEntrada(modules: string[] | undefined, nivelAdmin: number): string | null {
  return RUTAS_DE_ENTRADA.find((r) => puedeEntrar(r, modules, nivelAdmin))?.href ?? null;
}

/** LA REGLA DE ACCESO, en un solo lugar.
 *
 *  La usan el proxy (proxy.ts) y la pantalla de entrada (`puedeEntrar`). Antes
 *  cada uno la escribía por su lado "para no confiar en el otro", y el 2026-10-01
 *  se pagó: al pasar el proxy a mandar por módulo, la entrada se quedó con la
 *  regla vieja y Contabilidad —que SÍ puede abrir Desembolsos— entraba al app y
 *  le salía "tu rol todavía no tiene pantallas asignadas". Una sola función no se
 *  puede desincronizar.
 *
 *    · sin rol de Producción (`modules` ausente) → manda el NIVEL, como siempre;
 *    · ruta CLASIFICADA (tiene módulo propio)    → manda el MÓDULO, abre y cierra;
 *    · ruta sin clasificar (cae en 'dashboard')  → manda el nivel, para que una
 *      ruta nueva que nadie clasifique no nazca abierta.
 */
export function puedeAbrirRuta(
  pathname: string,
  modules: string[] | undefined,
  nivelAdmin: number,
  nivelRequerido: number,
): boolean {
  if (!modules) return nivelAdmin >= nivelRequerido;
  const mods = modulosDeRuta(pathname);
  const estaClasificada = !(mods.length === 1 && mods[0] === 'dashboard');
  return estaClasificada ? rutaPermitida(pathname, modules) : nivelAdmin >= nivelRequerido;
}

/** ¿Esta entrada del menú se le muestra a esta persona?
 *
 *  La usa el Sidebar (padres y submenús) y la usa `scripts/verificar-acceso.mjs`
 *  para comprobar que lo que el menú MUESTRA el proxy lo DEJA ABRIR. Estaba
 *  escrita a mano dentro del JSX del Sidebar; si vuelve a escribirse ahí, el
 *  verificador deja de verla y la desincronización pasa sin que nadie se entere
 *  —que es justo como se rompió la entrada de Contabilidad el 2026-10-01.
 *
 *  Ojo con `minLevel`: solo decide para quien NO tiene rol de Producción. Con
 *  módulos mandan los módulos, igual que en `puedeAbrirRuta`. */
export function visibleEnMenu(
  href: string,
  modules: string[] | undefined,
  nivelAdmin: number,
  minLevel?: number,
): boolean {
  // Módulo apagado (Avance de obra, ver AVANCE_OBRA_ACTIVO): fuera del menú para
  // todos, con rol de Producción o sin él.
  if (!moduloPublicado(getRouteModule(href))) return false;
  if (modules) return rutaPermitida(href, modules);
  return !minLevel || nivelAdmin >= minLevel;
}

/** ¿Los módulos de un usuario abren esta ruta? `modules` undefined = sin rol de
 *  Producción (quien llama decide el fallback, normalmente el nivel). */
export function rutaPermitida(pathname: string, modules: string[] | undefined): boolean {
  if (!modules) return false;
  return modulosDeRuta(pathname).some((m) => modules.includes(m));
}

export function getInitials(nombre: string): string {
  return nombre
    .split(' ')
    .slice(0, 2)
    .map(n => n[0])
    .join('')
    .toUpperCase();
}
