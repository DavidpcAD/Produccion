"use client";

// Sección "Costos en Business Central" de la ficha del equipo: todo lo que BC tiene
// cargado al N.º de máquina (movimientos de proyecto, AdelanteAPI 1.2.41.0), repartido
// en seis clases (lib/mantenimiento/clases-costo.ts). Con su propio pedido: BC puede
// tardar o fallar y el resto de la ficha no tiene que esperarlo.

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/mantenimiento/ds/Button/Button";
import { FilterChips } from "@/components/mantenimiento/local/FilterChips";
import { FormSelect } from "@/components/mantenimiento/local/FormExtras";
import { Modal } from "@/components/mantenimiento/local/Modal";
import { Seccion } from "@/components/mantenimiento/local/Seccion";
import { Table, type ColumnaTabla } from "@/components/mantenimiento/local/Table";
import { useToast } from "@/components/mantenimiento/local/Toast";
import { apiGet } from "@/lib/mantenimiento/api";
import {
  CLASES_COSTO,
  costoPorMes,
  esClaseAsignable,
  nombreClase,
  totalesPorClase,
  type AlcanceRegla,
  type ClaseCosto,
  type MovimientoClasificado
} from "@/lib/mantenimiento/clases-costo";
import type { HistorialBcClasificado } from "@/lib/mantenimiento/clases-costo-db";
import "./CostosBcEquipo.css";

const colones = (n: number) => `₡${Math.round(n).toLocaleString("es-CR")}`;
const porcentaje = (parte: number, total: number) =>
  total > 0 ? `${((parte / total) * 100).toLocaleString("es-CR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %` : "—";
const fechaBc = (iso: string | null) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("es-CR", { day: "numeric", month: "short", year: "numeric" }) : "—";
const nombreMes = (mes: string) => new Date(`${mes}-15T12:00:00`).toLocaleDateString("es-CR", { month: "short" }).replace(".", "");
const TIPO_BC: Record<string, string> = { Item: "Artículo", Resource: "Recurso", "G/L Account": "Cuenta" };
const COLOR = Object.fromEntries(CLASES_COSTO.map((c) => [c.id, c.color])) as Record<ClaseCosto, string>;
const SIN_CATEGORIAS = "Business Central no dio las categorías de los artículos: las reglas por categoría no se aplicaron.";

async function loadXLSX(): Promise<typeof import("xlsx")> {
  const m = await import("xlsx");
  return ((m as unknown as { default?: typeof import("xlsx") }).default ?? m) as typeof import("xlsx");
}

// Excel con TODOS los costos que BC tiene cargados a la máquina, sin importar los
// filtros de pantalla: hoja "Costos" con cada movimiento y hoja "Resumen" por clase.
async function descargarCostosBc(h: HistorialBcClasificado) {
  const XLSX = await loadXLSX();
  const maq = h.maquinaBc!;
  const filas = [...h.movimientos].sort((a, b) => (a.fecha ?? "").localeCompare(b.fecha ?? "") || a.entryNo - b.entryNo);
  const detalle: (string | number | Date | null)[][] = [
    ["Fecha", "Clase", "Tipo", "Código", "Variante", "Descripción", "Cantidad", "Unidad", "Costo unitario", "Costo total", "Documento", "Proyecto", "Tarea", "Almacén", "Proveedor", "Mov. BC"]
  ];
  for (const m of filas) {
    detalle.push([
      m.fecha ? new Date(`${m.fecha.slice(0, 10)}T12:00:00`) : null,
      nombreClase(m.clase),
      TIPO_BC[m.tipo] ?? m.tipo,
      m.codigo,
      m.variante,
      m.descripcion,
      m.cantidad,
      m.unidad,
      m.costoUnitario,
      m.costoTotal,
      m.documento,
      m.proyecto,
      m.tarea,
      m.almacen,
      m.proveedor,
      m.entryNo
    ]);
  }
  const total = filas.reduce((t, m) => t + m.costoTotal, 0);
  detalle.push([null, "Total", null, null, null, null, null, null, null, total]);
  const hojaDetalle = XLSX.utils.aoa_to_sheet(detalle, { cellDates: true, dateNF: "dd/mm/yyyy" });
  hojaDetalle["!cols"] = [12, 15, 10, 14, 10, 44, 10, 8, 14, 14, 16, 14, 12, 10, 30, 10].map((wch) => ({ wch }));
  hojaDetalle["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: filas.length, c: 15 } }) };

  const resumen: (string | number)[][] = [
    ["Equipo", `${h.equipo.codigo} · ${h.equipo.nombre}`],
    ["Máquina en BC", `${maq.no}${maq.nombre ? ` · ${maq.nombre}` : ""}`],
    ["Consultado", new Date(h.actualizado).toLocaleString("es-CR")],
    [],
    ["Clase", "Movimientos", "Costo total"],
    ...totalesPorClase(filas).map((t) => [nombreClase(t.clase), t.movimientos, t.costo]),
    ["Total", filas.length, total],
    ...(h.categoriasLeidas ? [] : [[], [SIN_CATEGORIAS]])
  ];
  const hojaResumen = XLSX.utils.aoa_to_sheet(resumen);
  hojaResumen["!cols"] = [{ wch: 16 }, { wch: 48 }, { wch: 16 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, hojaDetalle, "Costos");
  XLSX.utils.book_append_sheet(wb, hojaResumen, "Resumen");
  const hoy = new Date().toLocaleDateString("en-CA");
  XLSX.writeFile(wb, `costos-bc_${h.equipo.codigo || maq.no}_${maq.no}_${hoy}.xlsx`);
}

function Tarjeta({ rotulo, monto, detalle, total }: { rotulo: string; monto: number; detalle: string; total?: boolean }) {
  return (
    <div className={`mnt-costos__tarjeta${total ? " mnt-costos__tarjeta--total" : ""}`}>
      <div className="mnt-costos__rotulo">{rotulo}</div>
      <div className="mnt-costos__monto">{colones(monto)}</div>
      <div className="mnt-costos__detalle">{detalle}</div>
    </div>
  );
}

function ClasificarModal({ m, onCerrar, onGuardado }: { m: MovimientoClasificado; onCerrar: () => void; onGuardado: () => void }) {
  const toast = useToast();
  const [clase, setClase] = useState<string>(m.clase === "sin_clasificar" ? "" : m.clase);
  const [alcance, setAlcance] = useState<AlcanceRegla>(m.origen !== "base" ? m.origen : m.codigo ? "codigo" : "movimiento");
  const [guardando, setGuardando] = useState(false);

  const tipo = (TIPO_BC[m.tipo] ?? m.tipo).toLowerCase();
  const alcances: { value: AlcanceRegla; label: string }[] = [
    { value: "movimiento", label: "Solo este movimiento" },
    ...(m.codigo ? [{ value: "codigo" as const, label: `Todo lo cargado con ${tipo} ${m.codigo}, en todas las máquinas` }] : []),
    ...(m.categoria ? [{ value: "categoria" as const, label: `Toda la categoría ${m.categoria}, en todas las máquinas` }] : [])
  ];

  async function enviar(metodo: "PUT" | "DELETE", regla: AlcanceRegla) {
    setGuardando(true);
    try {
      const r = await fetch("/api/mantenimiento/costos-bc/clases", {
        method: metodo,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ alcance: regla, clase, movimiento: { entryNo: m.entryNo, tipo: m.tipo, codigo: m.codigo, categoria: m.categoria } })
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `Error ${r.status} al guardar.`);
      toast.exito(metodo === "PUT" ? "Clasificación guardada." : "Regla quitada.");
      onGuardado();
    } catch (err) {
      toast.error((err as Error).message);
      setGuardando(false);
    }
  }

  const listo = !guardando && esClaseAsignable(clase);
  return (
    <Modal
      open
      title="Clasificar costo"
      onClose={onCerrar}
      footer={
        <>
          {m.origen !== "base" && (
            <Button label="Quitar regla" color="white" size="sm" state={guardando ? "disabled" : "standard"} onClick={() => !guardando && enviar("DELETE", m.origen as AlcanceRegla)} />
          )}
          <Button label={guardando ? "Guardando..." : "Guardar"} color="green" size="sm" state={listo ? "standard" : "disabled"} onClick={() => listo && enviar("PUT", alcance)} />
        </>
      }
    >
      <div style={{ marginBottom: "var(--ds-space-4)" }}>
        <div>{m.descripcion || m.codigo}</div>
        <div className="mnt-costos__detalle">{[fechaBc(m.fecha), colones(m.costoTotal), m.documento].filter(Boolean).join(" · ")}</div>
      </div>
      <FormSelect
        label="Clase"
        value={clase}
        onChange={(e) => setClase(e.target.value)}
        placeholder="Elegí una clase"
        options={CLASES_COSTO.filter((c) => esClaseAsignable(c.id)).map((c) => ({ value: c.id, label: `${c.nombre} (${c.detalle})` }))}
      />
      <fieldset style={{ border: 0, padding: 0, margin: "var(--ds-space-4) 0 0" }}>
        <legend style={{ fontWeight: "var(--ds-font-weight-semibold)", marginBottom: "var(--ds-space-2)" }}>Aplicar a</legend>
        {alcances.map((a) => (
          <label key={a.value} className="mnt-costos__opcion">
            <input type="radio" name="alcance-clase" checked={alcance === a.value} onChange={() => setAlcance(a.value)} />
            <span>{a.label}</span>
          </label>
        ))}
      </fieldset>
    </Modal>
  );
}

export function CostosBcEquipo({ equipoId, editable }: { equipoId: string; editable: boolean }) {
  const [h, setH] = useState<HistorialBcClasificado | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vuelta, setVuelta] = useState(0);
  const [periodo, setPeriodo] = useState("todo");
  const [clase, setClase] = useState<ClaseCosto | "todas">("todas");
  const [clasificando, setClasificando] = useState<MovimientoClasificado | null>(null);
  const [descargando, setDescargando] = useState(false);

  useEffect(() => {
    let vivo = true;
    // apiGet le antepone /api/mantenimiento/ (ver conBase): va /api/equipos/…, no la ruta completa.
    apiGet<HistorialBcClasificado>(`/api/equipos/${equipoId}/historial-bc`)
      .then((d) => {
        if (!vivo) return;
        setH(d);
        setError(null);
      })
      .catch((e: Error) => vivo && setError(e.message));
    return () => {
      vivo = false;
    };
  }, [equipoId, vuelta]);

  const anios = useMemo(() => [...new Set((h?.movimientos ?? []).flatMap((m) => (m.fecha ? [m.fecha.slice(0, 4)] : [])))].sort().reverse(), [h]);
  const delPeriodo = useMemo(() => (h?.movimientos ?? []).filter((m) => periodo === "todo" || m.fecha?.startsWith(periodo)), [h, periodo]);
  const totales = useMemo(() => totalesPorClase(delPeriodo), [delPeriodo]);
  const filas = useMemo(() => (clase === "todas" ? delPeriodo : delPeriodo.filter((m) => m.clase === clase)), [delPeriodo, clase]);
  const meses = useMemo(() => costoPorMes(filas), [filas]);

  const maquina = h?.maquinaBc;
  const titulo = maquina ? `Costos en Business Central · ${maquina.no}` : "Costos en Business Central";

  if (!h) {
    return (
      <Seccion titulo={titulo} id="repuestos-bc">
        {error ? (
          <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-3)", flexWrap: "wrap" }}>
            <span style={{ color: "var(--ds-color-red-200)" }}>{error}</span>
            <Button label="Reintentar" color="white" size="sm" onClick={() => { setError(null); setVuelta((v) => v + 1); }} />
          </div>
        ) : (
          <div style={{ color: "var(--ds-color-gray-400)" }}>Consultando Business Central...</div>
        )}
      </Seccion>
    );
  }

  if (!maquina) {
    return (
      <Seccion titulo={titulo} id="repuestos-bc">
        <div style={{ color: "var(--ds-color-gray-400)" }}>
          Este equipo todavía no está ligado a su máquina de Business Central. Ligalo en Equipos → ⋯ → Editar datos del equipo → Máquina en Business Central.
        </div>
      </Seccion>
    );
  }

  if (!h.movimientos.length) {
    return (
      <Seccion titulo={titulo} id="repuestos-bc">
        <div style={{ color: "var(--ds-color-gray-400)" }}>BC no tiene costos cargados a esta máquina.</div>
      </Seccion>
    );
  }

  const costo = Object.fromEntries(totales.map((t) => [t.clase, t.costo])) as Record<ClaseCosto, number>;
  const total = totales.reduce((s, t) => s + t.costo, 0);
  const mayorClase = Math.max(1, ...totales.map((t) => t.costo));
  const mayorMes = Math.max(1, ...meses.map((m) => m.costo));
  const operacion = costo.operador + costo.combustible;

  const columnas: ColumnaTabla<MovimientoClasificado>[] = [
    { key: "fecha", header: "Fecha", render: (m) => fechaBc(m.fecha), sortValue: (m) => m.fecha ?? "" },
    {
      key: "articulo",
      header: "Detalle",
      movil: "titulo",
      sortValue: (m) => m.descripcion,
      render: (m) => (
        <div>
          <div>{m.descripcion || m.codigo}</div>
          <div className="mnt-costos__detalle">{[TIPO_BC[m.tipo] ?? m.tipo, m.codigo, m.variante, m.categoria].filter(Boolean).join(" · ")}</div>
        </div>
      )
    },
    {
      key: "clase",
      header: "Clase",
      sortValue: (m) => nombreClase(m.clase),
      render: (m) => (
        <button
          type="button"
          className="mnt-costos__etiqueta"
          disabled={!editable}
          onClick={() => setClasificando(m)}
          aria-label={editable ? `Cambiar la clase de ${m.descripcion || m.codigo}: ${nombreClase(m.clase)}` : undefined}
        >
          <span aria-hidden className="mnt-costos__muestra" style={{ background: COLOR[m.clase] }} />
          {nombreClase(m.clase)}
        </button>
      )
    },
    { key: "cantidad", header: "Cantidad", align: "right", sortValue: (m) => m.cantidad, render: (m) => (m.cantidad ? `${m.cantidad.toLocaleString("es-CR")} ${m.unidad}`.trim() : "—") },
    { key: "costoTotal", header: "Costo", align: "right", sortValue: (m) => m.costoTotal, render: (m) => colones(m.costoTotal) },
    { key: "documento", header: "Documento", render: (m) => m.documento || "—" },
    { key: "proveedor", header: "Proveedor", render: (m) => m.proveedor || "—" }
  ];

  return (
    <Seccion titulo={titulo} subtitulo={`Todo lo que BC tiene cargado a ${maquina.nombre ?? maquina.no}, por clase de costo.`} id="repuestos-bc">
      <div className="mnt-costos__cabeza mnt-costos__bloque">
        <FilterChips options={[{ value: "todo", label: "Todo" }, ...anios.map((a) => ({ value: a, label: a }))]} value={periodo} onChange={setPeriodo} />
        <Button
          label={descargando ? "Generando..." : "Descargar Excel"}
          color="white"
          size="sm"
          state={descargando ? "disabled" : "standard"}
          onClick={() => {
            if (descargando) return;
            setDescargando(true);
            descargarCostosBc(h)
              .then(() => setError(null))
              .catch((e: Error) => setError(`No se pudo generar el Excel: ${e.message}`))
              .finally(() => setDescargando(false));
          }}
        />
      </div>
      {error && <div className="mnt-costos__bloque" style={{ color: "var(--ds-color-red-200)" }}>{error}</div>}
      {!h.categoriasLeidas && <div className="mnt-costos__bloque" style={{ color: "var(--ds-color-red-200)" }}>{SIN_CATEGORIAS}</div>}

      <div className="mnt-costos__tarjetas mnt-costos__bloque">
        <Tarjeta total rotulo="Costo total" monto={total} detalle={`${delPeriodo.length.toLocaleString("es-CR")} ${delPeriodo.length === 1 ? "movimiento" : "movimientos"}`} />
        <Tarjeta rotulo="Posesión" monto={costo.posesion} detalle={`${porcentaje(costo.posesion, total)} del total`} />
        <Tarjeta rotulo="Operación" monto={operacion} detalle="operador + combustible" />
        <Tarjeta rotulo="Mantenimiento" monto={costo.mantenimiento} detalle={`${porcentaje(costo.mantenimiento, total)} del total`} />
      </div>

      <div className="mnt-costos__paneles mnt-costos__bloque">
        <div role="group" aria-label="Filtrar por clase de costo">
          {totales.map((t) => (
            <button
              key={t.clase}
              type="button"
              className="mnt-costos__clase"
              aria-pressed={clase === t.clase}
              onClick={() => setClase(clase === t.clase ? "todas" : t.clase)}
            >
              <span aria-hidden className="mnt-costos__muestra" style={{ background: COLOR[t.clase] }} />
              <span>
                {nombreClase(t.clase)} <span className="mnt-costos__detalle">({t.movimientos.toLocaleString("es-CR")})</span>
              </span>
              <span aria-hidden className="mnt-costos__pista">
                <span style={{ width: `${Math.max(0, (t.costo / mayorClase) * 100)}%`, background: COLOR[t.clase] }} />
              </span>
              <span className="mnt-costos__numero">{colones(t.costo)}</span>
              <span className="mnt-costos__numero mnt-costos__detalle">{porcentaje(t.costo, total)}</span>
            </button>
          ))}
        </div>
        <div>
          <div style={{ fontWeight: "var(--ds-font-weight-semibold)" }}>Costo por mes{clase === "todas" ? "" : ` · ${nombreClase(clase)}`}</div>
          {meses.length ? (
            <div className="mnt-costos__meses" role="img" aria-label={meses.map((m) => `${nombreMes(m.mes)} ${m.mes.slice(0, 4)}: ${colones(m.costo)}`).join("; ")}>
              {meses.map((m) => (
                <div key={m.mes} className="mnt-costos__mes" title={`${nombreMes(m.mes)} ${m.mes.slice(0, 4)}: ${colones(m.costo)}`}>
                  <div className="mnt-costos__barra" style={{ height: m.costo > 0 ? Math.max(2, (m.costo / mayorMes) * 120) : 0 }} />
                  <div className="mnt-costos__mes-nombre">{nombreMes(m.mes)}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="mnt-costos__detalle">Sin costos para mostrar.</div>
          )}
        </div>
      </div>

      {clase !== "todas" && (
        <div className="mnt-costos__cabeza mnt-costos__bloque">
          <span>Mostrando solo {nombreClase(clase)}: {colones(costo[clase])}</span>
          <Button label="Ver todas las clases" color="white" size="sm" onClick={() => setClase("todas")} />
        </div>
      )}
      <Table columns={columnas} rows={filas} getRowKey={(m) => String(m.entryNo)} emptyMessage="No hay costos de esa clase en el período." />

      {clasificando && (
        <ClasificarModal
          m={clasificando}
          onCerrar={() => setClasificando(null)}
          onGuardado={() => {
            setClasificando(null);
            setVuelta((v) => v + 1);
          }}
        />
      )}
    </Seccion>
  );
}
