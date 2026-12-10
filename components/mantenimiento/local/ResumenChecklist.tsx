"use client";

// Popup "Checklist del día" de la lista de equipos: resumen de los checklists
// diarios de UN equipo en un período, todo en una sola vista (sin pestañas):
// hoy, números del período con mini calendario, actividades que más fallan e
// historial desplegable. La cuenta vive en lib/mantenimiento/resumenChecklist.ts.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { apiGet, aplanarDocs } from "@/lib/mantenimiento/api";
import {
  haceCuanto,
  primerDia,
  resumirChecklist,
  tieneFalla,
  type DiaChecklist,
  type EstadoDia,
  type RangoChecklist,
} from "@/lib/mantenimiento/resumenChecklist";
import type { Equipo, InspeccionDiaria } from "@/lib/mantenimiento/types";
import { Button } from "@/components/mantenimiento/ds/Button/Button";
import { FilterChips } from "./FilterChips";
import { IconoMaquina } from "./IconoMaquina";
import { Modal } from "./Modal";
import { Pill } from "./Table";

const RANGOS: { value: string; label: string }[] = [
  { value: "7", label: "7 días" },
  { value: "15", label: "15 días" },
  { value: "30", label: "30 días" },
  { value: "mes", label: "Este mes" },
];

const COLOR_DIA: Record<EstadoDia, string> = {
  completo: "var(--ds-color-green-200)",
  falla: "var(--ds-color-red-200)",
  sin: "var(--ds-color-gray-100)",
};
const TEXTO_ESTADO: Record<EstadoDia, string> = { completo: "Completo", falla: "Con falla", sin: "Sin checklist" };
const TONO_ESTADO: Record<EstadoDia, "green" | "red" | "gray"> = { completo: "green", falla: "red", sin: "gray" };
const DIAS_SEMANA = ["L", "K", "M", "J", "V", "S", "D"];

const fechaHora = (iso: string) => new Date(iso).toLocaleString("es-CR", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const hora = (iso: string) => new Date(iso).toLocaleTimeString("es-CR", { hour: "numeric", minute: "2-digit" });
const horas = (n: number) => `${n.toLocaleString("es-CR")} h`;

export function ResumenChecklist({ equipo, onClose, onAbrirFicha }: { equipo: Equipo | null; onClose: () => void; onAbrirFicha: (eq: Equipo) => void }) {
  const [rango, setRango] = useState<RangoChecklist>(30);
  const [inspecciones, setInspecciones] = useState<InspeccionDiaria[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargadoPara, setCargadoPara] = useState<string | null>(null);

  // Se pide solo el período elegido (la API filtra por fecha).
  useEffect(() => {
    if (!equipo) return;
    let vigente = true;
    const desde = primerDia(rango, new Date()).toISOString();
    apiGet(`/api/inspeccionesDiarias?equipoId=${encodeURIComponent(equipo.id)}&desde=${encodeURIComponent(desde)}`)
      .then((r) => {
        if (!vigente) return;
        setInspecciones(aplanarDocs<InspeccionDiaria>(r));
        setError(null);
        setCargadoPara(`${equipo.id}|${rango}`);
      })
      .catch((e: Error) => {
        if (!vigente) return;
        setError(e.message);
        setCargadoPara(`${equipo.id}|${rango}`);
      });
    return () => {
      vigente = false;
    };
  }, [equipo, rango]);

  const listo = !!equipo && cargadoPara === `${equipo.id}|${rango}`;
  const resumen = useMemo(() => (listo && inspecciones ? resumirChecklist(inspecciones, rango) : null), [listo, inspecciones, rango]);

  return (
    <Modal
      open={!!equipo}
      onClose={onClose}
      title={`Checklist de ${equipo?.nombre ?? "equipo"}`}
      maxWidth={1080}
      pantallaCompletaMovil
      header={
        equipo && (
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-4)", minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-4)", minWidth: 0 }}>
              <div style={{ background: "var(--ds-color-gray-100)", borderRadius: "var(--ds-radius-lg)", padding: "10px 14px", flexShrink: 0 }}>
                <IconoMaquina tipo={equipo.tipo} nombre={equipo.nombre} ancho={96} fondo="var(--ds-color-gray-100)" />
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-1)", minWidth: 0 }}>
                <span style={{ fontSize: "var(--ds-font-size-subtitle)", fontWeight: "var(--ds-font-weight-semibold)", overflowWrap: "anywhere" }}>Checklist · {equipo.nombre}</span>
                <span style={{ color: "var(--ds-color-gray-400)" }}>{[equipo.codigo, equipo.tipo].filter(Boolean).join(" · ")}</span>
              </div>
            </div>
            <FilterChips options={RANGOS} value={String(rango)} onChange={(v) => setRango(v === "mes" ? "mes" : (Number(v) as RangoChecklist))} />
          </div>
        )
      }
      footer={
        <>
          <Button label="Cerrar" color="white" onClick={onClose} />
          {equipo && <Button label="Abrir ficha completa" color="black" onClick={() => onAbrirFicha(equipo)} />}
        </>
      }
    >
      {!listo ? (
        <div style={{ color: "var(--ds-color-gray-400)", padding: "var(--ds-space-6) 0" }}>Cargando los checklists…</div>
      ) : error ? (
        <div style={{ background: "var(--ds-color-red-100)", borderRadius: "var(--ds-radius-md)", padding: "var(--ds-space-4)" }}>No se pudieron cargar los checklists: {error}</div>
      ) : resumen ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-6)" }}>
          <Seccion titulo="Hoy">
            <Hoy dia={resumen.hoy} />
          </Seccion>

          <Seccion titulo="Resumen del período">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 140px), 1fr))", gap: "var(--ds-space-3)" }}>
              <Cifra
                label="Cumplimiento (días hábiles)"
                valor={resumen.cumplimiento == null ? "—" : `${resumen.cumplimiento} %`}
                detalle={`${resumen.habilesConChecklist} de ${resumen.habilesContados} días`}
                tono={resumen.cumplimiento == null ? undefined : resumen.cumplimiento >= 90 ? "green" : resumen.cumplimiento >= 70 ? "yellow" : "red"}
              />
              <Cifra label="Días con falla" valor={String(resumen.diasConFalla)} tono={resumen.diasConFalla ? "red" : "green"} />
              <Cifra label="Seguidos sin falla" valor={String(resumen.rachaSinFalla)} detalle="checklists, desde el último" />
              <Cifra
                label="Último checklist"
                valor={resumen.ultima ? haceCuanto(resumen.ultima.fecha) : "Ninguno"}
                detalle={resumen.ultima ? `${fechaHora(resumen.ultima.fecha)} · ${resumen.ultima.usuarioNombre || "—"}` : "en el período"}
                tono={resumen.ultima ? undefined : "red"}
              />
            </div>
            <Calendario dias={resumen.dias} />
          </Seccion>

          <Seccion titulo="Actividades que más fallan">
            {resumen.fallasFrecuentes.length === 0 ? (
              <Vacio>Ninguna actividad falló en el período.</Vacio>
            ) : (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {resumen.fallasFrecuentes.slice(0, 8).map((f, i) => (
                  <div
                    key={f.titulo}
                    style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-3)", padding: "var(--ds-space-3) 0", borderTop: i ? "1px solid var(--ds-color-gray-100)" : "none" }}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: "var(--ds-font-weight-semibold)" }}>{f.titulo}</div>
                      <div style={{ color: "var(--ds-color-gray-400)", fontSize: "var(--ds-font-size-label)" }}>
                        Última: {fechaHora(f.ultimaFecha)}
                        {f.ultimaObservacion ? ` · “${f.ultimaObservacion}”` : ""}
                      </div>
                    </div>
                    <Pill tone="red">{f.veces === 1 ? "1 vez" : `${f.veces} veces`}</Pill>
                  </div>
                ))}
              </div>
            )}
          </Seccion>

          <Seccion titulo={`Historial (${resumen.historial.length})`}>
            {resumen.historial.length === 0 ? (
              <Vacio>No hay checklists en el período.</Vacio>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-2)" }}>
                {resumen.historial.map((insp) => {
                  const aviso = resumen.avisos.get(insp.id);
                  const falla = tieneFalla(insp);
                  const bien = insp.checklist.filter((c) => c.hecho).length;
                  return (
                    <details key={insp.id} style={{ background: "var(--ds-color-gray-100)", borderRadius: "var(--ds-radius-md)", padding: "var(--ds-space-3) var(--ds-space-4)" }}>
                      <summary style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--ds-space-3)", cursor: "pointer" }}>
                        <strong>{fechaHora(insp.fecha)}</strong>
                        <span>{insp.usuarioNombre || "—"}</span>
                        {insp.horometro != null && <span style={{ color: "var(--ds-color-gray-500)" }}>{horas(insp.horometro)}</span>}
                        <Pill tone={falla ? "red" : "green"}>{falla ? `Con falla · ${bien}/${insp.checklist.length}` : `Completo · ${bien}/${insp.checklist.length}`}</Pill>
                        {aviso && (
                          <Pill tone="yellow">
                            {aviso.tipo === "retrocede" ? `Horómetro bajó (${horas(aviso.anterior)} → ${horas(aviso.actual)})` : `Horómetro saltó +${horas(aviso.actual - aviso.anterior)}`}
                          </Pill>
                        )}
                        {insp.fotos.length > 0 && <span style={{ color: "var(--ds-color-gray-400)", fontSize: "var(--ds-font-size-label)" }}>{insp.fotos.length} foto(s)</span>}
                      </summary>
                      <Respuestas insp={insp} />
                    </details>
                  );
                })}
              </div>
            )}
          </Seccion>
        </div>
      ) : null}
    </Modal>
  );
}

function Seccion({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-3)" }}>
      <h3 style={{ margin: 0, fontSize: "var(--ds-font-size-label)", fontWeight: "var(--ds-font-weight-semibold)", color: "var(--ds-color-gray-500)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
        {titulo}
      </h3>
      {children}
    </section>
  );
}

function Vacio({ children }: { children: ReactNode }) {
  return <div style={{ color: "var(--ds-color-gray-400)" }}>{children}</div>;
}

function Cifra({ label, valor, detalle, tono }: { label: string; valor: string; detalle?: string; tono?: "green" | "yellow" | "red" }) {
  const color = tono === "green" ? "var(--ds-color-green-200)" : tono === "yellow" ? "var(--ds-color-yellow)" : tono === "red" ? "var(--ds-color-red-200)" : "var(--ds-text)";
  return (
    <div style={{ border: "1px solid var(--ds-color-gray-100)", borderRadius: "var(--ds-radius-lg)", padding: "var(--ds-space-4)", display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
      <span style={{ color: "var(--ds-color-gray-500)", fontSize: "var(--ds-font-size-label)" }}>{label}</span>
      <span style={{ fontSize: "var(--ds-font-size-subtitle)", fontWeight: "var(--ds-font-weight-semibold)", color }}>{valor}</span>
      {detalle && <span style={{ color: "var(--ds-color-gray-400)", fontSize: "var(--ds-font-size-label)" }}>{detalle}</span>}
    </div>
  );
}

function Hoy({ dia }: { dia: DiaChecklist }) {
  const insp = dia.inspeccion;
  if (!insp) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-3)", flexWrap: "wrap" }}>
        <Pill tone="gray">Sin checklist</Pill>
        <span style={{ color: "var(--ds-color-gray-500)" }}>{dia.habil ? "Todavía nadie hizo el checklist hoy." : "Hoy no es día hábil."}</span>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-3)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-3)", flexWrap: "wrap" }}>
        <Pill tone={TONO_ESTADO[dia.estado]}>{TEXTO_ESTADO[dia.estado]}</Pill>
        <span>
          {insp.usuarioNombre || "—"} · {hora(insp.fecha)}
          {insp.horometro != null ? ` · ${horas(insp.horometro)}` : ""}
        </span>
      </div>
      <Respuestas insp={insp} soloFallas={dia.estado === "falla"} />
    </div>
  );
}

/** Respuestas de una inspección (o solo las fallas) y sus fotos. */
export function Respuestas({ insp, soloFallas }: { insp: InspeccionDiaria; soloFallas?: boolean }) {
  const items = soloFallas ? insp.checklist.filter((c) => !c.hecho) : insp.checklist;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-2)", marginTop: "var(--ds-space-2)" }}>
      {items.length > 0 && (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6 }}>
          {items.map((c) => (
            <li key={c.itemId || c.titulo} style={{ display: "flex", gap: "var(--ds-space-2)", alignItems: "baseline" }}>
              <span aria-hidden style={{ width: 10, height: 10, borderRadius: 999, flexShrink: 0, background: c.hecho ? "var(--ds-color-green-200)" : "var(--ds-color-red-200)", transform: "translateY(1px)" }} />
              <span>
                <span style={{ fontWeight: c.hecho ? undefined : "var(--ds-font-weight-semibold)" }}>{c.titulo}</span>
                <span style={{ color: "var(--ds-color-gray-400)" }}> · {c.hecho ? "Bien" : "Falla"}</span>
                {c.observacion && <span style={{ color: "var(--ds-color-gray-500)" }}> — {c.observacion}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {insp.fotos.length > 0 && (
        <div style={{ display: "flex", gap: "var(--ds-space-2)", flexWrap: "wrap" }}>
          {insp.fotos.map((id) => (
            <a key={id} href={`/api/mantenimiento/blob/${id}`} target="_blank" rel="noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/mantenimiento/blob/${id}`} alt="Foto del checklist" style={{ width: 84, height: 84, objectFit: "cover", borderRadius: "var(--ds-radius-md)", display: "block" }} />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

/** Un cuadro por día, semanas de lunes a domingo. */
function Calendario({ dias }: { dias: DiaChecklist[] }) {
  if (!dias.length) return null;
  const relleno = (dias[0].fecha.getDay() + 6) % 7; // lunes = 0
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-2)", marginTop: "var(--ds-space-2)" }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 28px)", gap: 6 }}>
        {DIAS_SEMANA.map((d) => (
          <span key={d} style={{ textAlign: "center", color: "var(--ds-color-gray-400)", fontSize: "var(--ds-font-size-label)" }}>
            {d}
          </span>
        ))}
        {Array.from({ length: relleno }, (_, i) => (
          <span key={`r${i}`} />
        ))}
        {dias.map((d) => {
          const etiqueta = `${d.fecha.toLocaleDateString("es-CR", { weekday: "long", day: "numeric", month: "short" })}: ${TEXTO_ESTADO[d.estado]}`;
          return (
            <span
              key={d.fecha.toISOString()}
              title={etiqueta}
              aria-label={etiqueta}
              role="img"
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                background: COLOR_DIA[d.estado],
                opacity: d.habil || d.estado !== "sin" ? 1 : 0.45,
                outline: d.hoy ? "2px solid var(--ds-color-black)" : "none",
                outlineOffset: 1,
                display: "grid",
                placeItems: "center",
                fontSize: 11,
                color: d.estado === "sin" ? "var(--ds-color-gray-500)" : "var(--ds-color-black)",
              }}
            >
              {d.fecha.getDate()}
            </span>
          );
        })}
      </div>
      <div style={{ display: "flex", gap: "var(--ds-space-4)", flexWrap: "wrap", color: "var(--ds-color-gray-500)", fontSize: "var(--ds-font-size-label)" }}>
        {(["completo", "falla", "sin"] as EstadoDia[]).map((e) => (
          <span key={e} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 12, height: 12, borderRadius: 4, background: COLOR_DIA[e] }} />
            {TEXTO_ESTADO[e]}
          </span>
        ))}
        <span>Fin de semana más tenue · hoy con borde</span>
      </div>
    </div>
  );
}
