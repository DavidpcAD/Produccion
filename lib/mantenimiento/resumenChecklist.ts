// Resumen del checklist diario de UN equipo en un período (popup "Checklist del
// día" de la lista de equipos). Funciones puras sobre las inspecciones que
// devuelve /api/inspeccionesDiarias?equipoId=… — sin React, para poder probarlas.
//
// Mismas reglas que el gráfico del Panel (EquiposChecklistDia):
// - Día LOCAL (el del navegador, Costa Rica).
// - Si hay varias inspecciones el mismo día, cuenta la última.
// - Completo = todas las actividades en "Bien"; alguna en "Falla" = con falla.
// - El cumplimiento se mide en días hábiles (lunes a viernes). Hoy cuenta solo
//   si ya tiene checklist: el día todavía no terminó.

import type { InspeccionDiaria } from "./types";

export type RangoChecklist = 7 | 15 | 30 | "mes";
export type EstadoDia = "completo" | "falla" | "sin";

export interface DiaChecklist {
  fecha: Date;
  habil: boolean;
  hoy: boolean;
  estado: EstadoDia;
  inspeccion?: InspeccionDiaria;
}

export interface FallaFrecuente {
  titulo: string;
  veces: number;
  ultimaFecha: string;
  ultimaObservacion?: string;
}

export type AvisoHorometro = { tipo: "retrocede" | "salto"; anterior: number; actual: number };

export interface ResumenChecklist {
  dias: DiaChecklist[];
  hoy: DiaChecklist;
  habilesConChecklist: number;
  habilesContados: number;
  /** 0–100, o null si no hay días hábiles que contar. */
  cumplimiento: number | null;
  diasConFalla: number;
  /** Checklists seguidos sin falla, contando desde el último. */
  rachaSinFalla: number;
  ultima?: InspeccionDiaria;
  fallasFrecuentes: FallaFrecuente[];
  /** Por id de inspección: el horómetro bajó, o subió más de lo posible. */
  avisos: Map<string, AvisoHorometro>;
  /** Todas las inspecciones del período, la más reciente primero. */
  historial: InspeccionDiaria[];
}

export function inicioDelDia(fecha: Date): Date {
  return new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate());
}

export function sumarDias(fecha: Date, dias: number): Date {
  const otra = new Date(fecha);
  otra.setDate(otra.getDate() + dias);
  return otra;
}

const claveDia = (f: Date) => `${f.getFullYear()}-${f.getMonth()}-${f.getDate()}`;

export function primerDia(rango: RangoChecklist, hoy: Date): Date {
  const h = inicioDelDia(hoy);
  return rango === "mes" ? new Date(h.getFullYear(), h.getMonth(), 1) : sumarDias(h, -(rango - 1));
}

export function tieneFalla(insp: InspeccionDiaria): boolean {
  return insp.checklist.some((c) => !c.hecho);
}

const fechaDe = (insp: InspeccionDiaria) => new Date(insp.fecha);

export function resumirChecklist(inspecciones: InspeccionDiaria[], rango: RangoChecklist, ahora = new Date()): ResumenChecklist {
  const desde = primerDia(rango, ahora);
  const hoyIni = inicioDelDia(ahora);
  const historial = inspecciones
    .filter((i) => i.fecha && !isNaN(fechaDe(i).getTime()) && fechaDe(i) >= desde)
    .sort((a, b) => fechaDe(b).getTime() - fechaDe(a).getTime());

  // Última inspección de cada día (historial va de la más nueva a la más vieja).
  const ultimaDelDia = new Map<string, InspeccionDiaria>();
  for (const i of historial) {
    const k = claveDia(fechaDe(i));
    if (!ultimaDelDia.has(k)) ultimaDelDia.set(k, i);
  }

  const dias: DiaChecklist[] = [];
  for (let f = desde; f <= hoyIni; f = sumarDias(f, 1)) {
    const insp = ultimaDelDia.get(claveDia(f));
    const dow = f.getDay();
    dias.push({
      fecha: f,
      habil: dow >= 1 && dow <= 5,
      hoy: f.getTime() === hoyIni.getTime(),
      estado: insp ? (tieneFalla(insp) ? "falla" : "completo") : "sin",
      inspeccion: insp,
    });
  }
  const hoy = dias[dias.length - 1];

  const contados = dias.filter((d) => d.habil && (!d.hoy || d.estado !== "sin"));
  const conChecklist = contados.filter((d) => d.estado !== "sin").length;

  let racha = 0;
  for (const i of historial) {
    if (tieneFalla(i)) break;
    racha++;
  }

  // Actividades en falla: todas las inspecciones del período, no solo la última del día.
  const porActividad = new Map<string, FallaFrecuente>();
  for (const i of historial) {
    for (const c of i.checklist) {
      if (c.hecho) continue;
      const titulo = (c.titulo || "Actividad sin nombre").trim();
      const k = titulo.toLowerCase();
      const f = porActividad.get(k);
      if (f) f.veces++;
      else porActividad.set(k, { titulo, veces: 1, ultimaFecha: i.fecha, ultimaObservacion: c.observacion?.trim() || undefined });
    }
  }
  const fallasFrecuentes = [...porActividad.values()].sort((a, b) => b.veces - a.veces || b.ultimaFecha.localeCompare(a.ultimaFecha));

  // Horómetro: de la más vieja a la más nueva. Retrocede = error seguro; salto =
  // más horas que las que pasaron en el reloj (con un día de margen). Se compara
  // siempre contra la última lectura VÁLIDA: una que retrocedió no pasa a ser la
  // base, así el día siguiente no sale como "salto" por culpa del error anterior.
  const avisos = new Map<string, AvisoHorometro>();
  let previa: InspeccionDiaria | null = null;
  for (const i of [...historial].reverse()) {
    if (i.horometro == null) continue;
    if (previa && previa.horometro != null) {
      const horasReloj = (fechaDe(i).getTime() - fechaDe(previa).getTime()) / 3_600_000;
      if (i.horometro < previa.horometro) {
        avisos.set(i.id, { tipo: "retrocede", anterior: previa.horometro, actual: i.horometro });
        continue;
      }
      if (i.horometro - previa.horometro > horasReloj + 24) avisos.set(i.id, { tipo: "salto", anterior: previa.horometro, actual: i.horometro });
    }
    previa = i;
  }

  return {
    dias,
    hoy,
    habilesConChecklist: conChecklist,
    habilesContados: contados.length,
    cumplimiento: contados.length ? Math.round((conChecklist / contados.length) * 100) : null,
    diasConFalla: dias.filter((d) => d.estado === "falla").length,
    rachaSinFalla: racha,
    ultima: historial[0],
    fallasFrecuentes,
    avisos,
    historial,
  };
}

/** "hace 3 horas", "ayer", "hace 4 días". */
export function haceCuanto(iso: string, ahora = new Date()): string {
  const f = new Date(iso);
  const dias = Math.round((inicioDelDia(ahora).getTime() - inicioDelDia(f).getTime()) / 86_400_000);
  if (dias <= 0) {
    const h = Math.floor((ahora.getTime() - f.getTime()) / 3_600_000);
    return h < 1 ? "hace menos de una hora" : h === 1 ? "hace 1 hora" : `hace ${h} horas`;
  }
  return dias === 1 ? "ayer" : `hace ${dias} días`;
}
