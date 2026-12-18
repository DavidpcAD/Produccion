"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useParams, useRouter } from "next/navigation";
import { useAppStore } from "@/lib/mantenimiento/store";
import { Table, Pill, type ColumnaTabla } from "@/components/mantenimiento/local/Table";
import { EstadoCarga } from "@/components/mantenimiento/local/EstadoCarga";
import { Button } from "@/components/mantenimiento/ds/Button/Button";
import { ManualesBox } from "@/components/mantenimiento/local/ManualesBox";
import { ChecklistDiarioBox } from "@/components/mantenimiento/local/ChecklistDiarioBox";
import { OperariosEquipo } from "@/components/mantenimiento/local/OperariosEquipo";
import { FichaEncabezado, FichaTecnica, FallasEquipo } from "@/components/mantenimiento/local/FichaEquipo";
import { esFalla, useTiposFalla } from "@/lib/mantenimiento/fallas";
import { useToast } from "@/components/mantenimiento/local/Toast";
import { horasRestantesSimple, kilometrosRestantesSimple, toneRestante, diasHastaProximoMantenimiento, toneFechaProxima, type TonoPill } from "@/lib/mantenimiento/planUtils";
import { puede } from "@/lib/mantenimiento/permisos";
import { apiGet, apiPost, apiPatch, apiDelete, aplanarDocs } from "@/lib/mantenimiento/api";
import type { ChecklistDiarioItem, EspecificacionEquipo, InspeccionDiaria, MovimientoRepuesto, OrdenTrabajo, Repuesto } from "@/lib/mantenimiento/types";
import type { HistorialBcEquipo } from "@/lib/movil/historial-bc";
import type { BcMovimientoMaquina } from "@/lib/compras/bc";
import { FilterChips } from "@/components/mantenimiento/local/FilterChips";


function Seccion({ titulo, subtitulo, children, id }: { titulo: string; subtitulo?: string; children: ReactNode; id?: string }) {
  return (
    <div
      id={id}
      style={{ background: "var(--ds-surface)", borderRadius: "var(--ds-radius-lg)", boxShadow: "var(--ds-shadow-01)", padding: "var(--ds-space-5)", scrollMarginTop: 90 }}
    >
      <div style={{ fontWeight: "var(--ds-font-weight-semibold)" }}>{titulo}</div>
      {subtitulo && <div style={{ color: "var(--ds-color-gray-400)", fontSize: "var(--ds-font-size-body-sm)", marginBottom: "var(--ds-space-3)" }}>{subtitulo}</div>}
      {!subtitulo && <div style={{ marginBottom: "var(--ds-space-3)" }} />}
      {children}
    </div>
  );
}

// Tono del indicador de vida útil: no hay un intervalo esperado por
// repuesto todavía (habría que sumarlo al esquema), así que por ahora esto
// solo avisa cuando ya pasaron más horas desde el cambio que el intervalo
// preventivo estándar del propio equipo — una referencia razonable mientras
// no exista algo más fino.
function toneVidaUtil(horasUso: number | null, intervaloReferencia: number): TonoPill {
  if (horasUso == null || !intervaloReferencia) return "gray";
  if (horasUso >= intervaloReferencia) return "red";
  if (horasUso >= intervaloReferencia * 0.75) return "yellow";
  return "green";
}

const colones = (n: number) => `₡${Math.round(n).toLocaleString("es-CR")}`;
const fechaBc = (iso: string | null) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("es-CR", { day: "numeric", month: "short", year: "numeric" }) : "—";
const TIPO_BC: Record<string, string> = { Item: "Repuesto", Resource: "Recurso", "G/L Account": "Cuenta" };

async function loadXLSX(): Promise<typeof import("xlsx")> {
  const m = await import("xlsx");
  return ((m as unknown as { default?: typeof import("xlsx") }).default ?? m) as typeof import("xlsx");
}

// Excel con TODOS los costos que BC tiene cargados a la máquina (no solo
// repuestos): hoja "Costos" con cada movimiento y hoja "Resumen" por tipo.
async function descargarCostosBc(h: HistorialBcEquipo) {
  const XLSX = await loadXLSX();
  const maq = h.maquinaBc!;
  const filas = [...h.movimientos].sort((a, b) => (a.fecha ?? "").localeCompare(b.fecha ?? "") || a.entryNo - b.entryNo);
  const detalle: (string | number | Date | null)[][] = [
    ["Fecha", "Tipo", "Código", "Variante", "Descripción", "Cantidad", "Unidad", "Costo unitario", "Costo total", "Documento", "Proyecto", "Tarea", "Almacén", "Proveedor", "Mov. BC"]
  ];
  for (const m of filas) {
    detalle.push([
      m.fecha ? new Date(`${m.fecha.slice(0, 10)}T12:00:00`) : null,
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
  detalle.push([null, "Total", null, null, null, null, null, null, total]);
  const hojaDetalle = XLSX.utils.aoa_to_sheet(detalle, { cellDates: true, dateNF: "dd/mm/yyyy" });
  hojaDetalle["!cols"] = [12, 10, 14, 10, 44, 10, 8, 14, 14, 16, 14, 12, 10, 30, 10].map((wch) => ({ wch }));
  hojaDetalle["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: filas.length, c: 14 } }) };

  const porTipo = new Map<string, { n: number; costo: number }>();
  for (const m of filas) {
    const t = TIPO_BC[m.tipo] ?? m.tipo;
    const acc = porTipo.get(t) ?? { n: 0, costo: 0 };
    acc.n += 1;
    acc.costo += m.costoTotal;
    porTipo.set(t, acc);
  }
  const resumen: (string | number)[][] = [
    ["Equipo", `${h.equipo.codigo} · ${h.equipo.nombre}`],
    ["Máquina en BC", `${maq.no}${maq.nombre ? ` · ${maq.nombre}` : ""}`],
    ["Consultado", new Date(h.actualizado).toLocaleString("es-CR")],
    [],
    ["Tipo", "Movimientos", "Costo total"],
    ...[...porTipo.entries()].map(([t, v]) => [t, v.n, v.costo]),
    ["Total", filas.length, total]
  ];
  const hojaResumen = XLSX.utils.aoa_to_sheet(resumen);
  hojaResumen["!cols"] = [{ wch: 16 }, { wch: 48 }, { wch: 16 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, hojaDetalle, "Costos");
  XLSX.utils.book_append_sheet(wb, hojaResumen, "Resumen");
  const hoy = new Date().toLocaleDateString("en-CA");
  XLSX.writeFile(wb, `costos-bc_${h.equipo.codigo || maq.no}_${maq.no}_${hoy}.xlsx`);
}

// Lo que Business Central tiene cargado al N.º de máquina del equipo (movimientos
// de proyecto, AdelanteAPI 1.2.41.0). Con su propio pedido: BC puede tardar o
// fallar y el resto de la ficha no tiene que esperarlo.
function RepuestosBcEquipo({ equipoId }: { equipoId: string }) {
  const [h, setH] = useState<HistorialBcEquipo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vuelta, setVuelta] = useState(0);
  const [filtro, setFiltro] = useState("repuestos");
  const [descargando, setDescargando] = useState(false);

  useEffect(() => {
    let vivo = true;
    // apiGet le antepone /api/mantenimiento/ (ver conBase): va /api/equipos/…, no la ruta completa.
    apiGet<HistorialBcEquipo>(`/api/equipos/${equipoId}/historial-bc`)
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

  const columnas: ColumnaTabla<BcMovimientoMaquina>[] = [
    { key: "fecha", header: "Fecha", render: (m) => fechaBc(m.fecha), sortValue: (m) => m.fecha ?? "" },
    {
      key: "articulo",
      header: "Artículo",
      movil: "titulo",
      sortValue: (m) => m.descripcion,
      render: (m) => (
        <div>
          <div>{m.descripcion || m.codigo}</div>
          <div style={{ color: "var(--ds-color-gray-400)", fontSize: "var(--ds-font-size-body-sm)" }}>
            {[m.tipo !== "Item" ? TIPO_BC[m.tipo] ?? m.tipo : null, m.codigo, m.variante].filter(Boolean).join(" · ")}
          </div>
        </div>
      )
    },
    { key: "cantidad", header: "Cantidad", align: "right", sortValue: (m) => m.cantidad, render: (m) => (m.cantidad ? `${m.cantidad.toLocaleString("es-CR")} ${m.unidad}`.trim() : "—") },
    { key: "costo", header: "Costo", align: "right", sortValue: (m) => m.costoTotal, render: (m) => colones(m.costoTotal) },
    { key: "documento", header: "Documento", render: (m) => m.documento || "—" },
    { key: "proveedor", header: "Proveedor", render: (m) => m.proveedor || "—" }
  ];

  const maquina = h?.maquinaBc;
  const titulo = maquina ? `Repuestos en Business Central · ${maquina.no}` : "Repuestos en Business Central";
  const subtitulo = maquina
    ? `Lo que BC tiene cargado a ${maquina.nombre ?? maquina.no}: compras con la máquina y repuestos consumidos del almacén.`
    : undefined;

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

  const repuestos = h.movimientos.filter((m) => m.tipo === "Item");
  const filas = filtro === "repuestos" ? repuestos : h.movimientos;
  return (
    <Seccion titulo={titulo} subtitulo={subtitulo} id="repuestos-bc">
      <div style={{ display: "flex", gap: "var(--ds-space-3)", flexWrap: "wrap", marginBottom: "var(--ds-space-3)" }}>
        <Pill tone="gray">{`${h.resumen.repuestos.toLocaleString("es-CR")} ${h.resumen.repuestos === 1 ? "repuesto" : "repuestos"}`}</Pill>
        <Pill tone="gray">{`${colones(h.resumen.costoRepuestos)} en repuestos`}</Pill>
        <Pill tone="gray">{`${colones(h.resumen.costoTotal)} costo total`}</Pill>
        {h.movimientos.length > 0 && (
          <div style={{ marginLeft: "auto" }}>
            <Button
              label={descargando ? "Generando..." : "Descargar Excel"}
              color="white"
              size="sm"
              state={descargando ? "disabled" : "standard"}
              onClick={() => {
                if (descargando) return;
                setDescargando(true);
                descargarCostosBc(h)
                  .catch((e: Error) => setError(`No se pudo generar el Excel: ${e.message}`))
                  .finally(() => setDescargando(false));
              }}
            />
          </div>
        )}
      </div>
      {error && <div style={{ color: "var(--ds-color-red-200)", marginBottom: "var(--ds-space-3)" }}>{error}</div>}
      {h.movimientos.length > repuestos.length && (
        <div style={{ marginBottom: "var(--ds-space-3)" }}>
          <FilterChips
            options={[
              { value: "repuestos", label: `Repuestos (${repuestos.length})` },
              { value: "todo", label: `Todos los costos (${h.movimientos.length})` }
            ]}
            value={filtro}
            onChange={setFiltro}
          />
        </div>
      )}
      <Table
        columns={columnas}
        rows={filas}
        getRowKey={(m) => String(m.entryNo)}
        emptyMessage={filtro === "repuestos" ? "BC no tiene repuestos cargados a esta máquina." : "BC no tiene costos cargados a esta máquina."}
      />
    </Seccion>
  );
}

interface LineaHistorial extends MovimientoRepuesto {
  ot: OrdenTrabajo;
  repuesto?: Repuesto;
  horometro: number | null;
}
interface LineaResumen extends LineaHistorial {
  horasUso: number | null;
}

export default function EquipoDetallePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { equipos, ots, repuestos, movimientos, guardarEquipo, subirArchivo, cargando, errorCarga, usuario } = useAppStore();
  const toast = useToast();
  const { tipos: tiposFalla } = useTiposFalla();
  const puedeSubirManual = puede(usuario?.rol, "equipos.subirManual");
  const puedeEditarChecklist = puede(usuario?.rol, "equipos.editar");

  const equipo = equipos.find((e) => e.id === params.id);

  const [checklistItems, setChecklistItems] = useState<ChecklistDiarioItem[]>([]);
  const [inspecciones, setInspecciones] = useState<InspeccionDiaria[]>([]);

  useEffect(() => {
    if (!equipo) return;
    apiGet(`/api/checklistDiario?equipoId=${equipo.id}`)
      .then((r) => setChecklistItems(aplanarDocs<ChecklistDiarioItem>(r)))
      .catch((err) => toast.error((err as Error).message));
    apiGet(`/api/inspeccionesDiarias?equipoId=${equipo.id}`)
      .then((r) => setInspecciones(aplanarDocs<InspeccionDiaria>(r)))
      .catch((err) => toast.error((err as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [equipo?.id]);

  async function agregarActividad(titulo: string, detalle: string) {
    if (!equipo) return;
    try {
      await apiPost("/api/checklistDiario", { equipoId: equipo.id, titulo, detalle });
      const r = await apiGet(`/api/checklistDiario?equipoId=${equipo.id}`);
      setChecklistItems(aplanarDocs<ChecklistDiarioItem>(r));
      toast.exito("Actividad agregada.");
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  async function editarActividad(id: string, titulo: string, detalle: string) {
    try {
      await apiPatch(`/api/checklistDiario/${id}`, { titulo, detalle });
      setChecklistItems((actual) => actual.map((i) => (i.id === id ? { ...i, titulo, detalle } : i)));
      toast.exito("Actividad actualizada.");
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  async function quitarActividad(id: string) {
    try {
      await apiDelete(`/api/checklistDiario/${id}`);
      setChecklistItems((actual) => actual.filter((i) => i.id !== id));
      toast.exito("Actividad eliminada.");
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  // Sube o baja una actividad y renumera "orden" 0..n-1 en todas: al quitar
  // actividades o al agregarlas (orden = cantidad actual) pueden quedar
  // números repetidos, y así el orden queda parejo de nuevo.
  async function moverActividad(id: string, direccion: -1 | 1) {
    if (!equipo) return;
    const desde = checklistItems.findIndex((i) => i.id === id);
    const hasta = desde + direccion;
    if (desde < 0 || hasta < 0 || hasta >= checklistItems.length) return;
    const nuevo = [...checklistItems];
    [nuevo[desde], nuevo[hasta]] = [nuevo[hasta], nuevo[desde]];
    const renumerado = nuevo.map((item, orden) => ({ ...item, orden }));
    const cambiados = renumerado.filter((item) => checklistItems.find((i) => i.id === item.id)?.orden !== item.orden);
    setChecklistItems(renumerado);
    try {
      await Promise.all(cambiados.map((item) => apiPatch(`/api/checklistDiario/${item.id}`, { orden: item.orden })));
    } catch (err) {
      toast.error((err as Error).message);
      const r = await apiGet(`/api/checklistDiario?equipoId=${equipo.id}`).catch(() => null);
      if (r) setChecklistItems(aplanarDocs<ChecklistDiarioItem>(r));
    }
  }
  const horasRestantes = equipo ? horasRestantesSimple(equipo) : null;
  const kmRestantes = equipo ? kilometrosRestantesSimple(equipo) : null;
  const diasProxima = equipo ? diasHastaProximoMantenimiento(equipo) : null;

  async function agregarManual(archivo: File, tipo: "manual" | "ficha") {
    if (!equipo) return;
    try {
      const subida = await subirArchivo(archivo);
      const entrada = { archivoId: subida.id, nombre: archivo.name, contentType: subida.contentType, sizeBytes: subida.sizeBytes, subidoEn: new Date().toISOString(), tipo };
      await guardarEquipo({ manuales: [...(equipo.manuales || []), entrada] }, equipo.id);
      toast.exito(tipo === "ficha" ? "Ficha técnica subida." : "Manual subido.");
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  async function quitarManual(archivoId: string) {
    if (!equipo) return;
    try {
      await guardarEquipo({ manuales: (equipo.manuales || []).filter((m) => m.archivoId !== archivoId) }, equipo.id);
      toast.exito("Documento quitado.");
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  async function guardarEspecificaciones(especificaciones: EspecificacionEquipo[]) {
    if (!equipo) return;
    try {
      await guardarEquipo({ especificaciones }, equipo.id);
      toast.exito("Especificaciones guardadas.");
    } catch (err) {
      toast.error((err as Error).message);
      throw err;
    }
  }

  const repertorio = useMemo(() => (equipo ? repuestos.filter((r) => r.equipoId === equipo.id) : []), [equipo, repuestos]);

  // Historial de fallas (ver lib/mantenimiento/fallas.ts para qué cuenta).
  const fallasEquipo = useMemo(() => (equipo ? ots.filter((ot) => ot.equipoId === equipo.id && esFalla(ot)) : []), [equipo, ots]);
  const fallasDelAnio = useMemo(() => {
    const limite = new Date();
    limite.setFullYear(limite.getFullYear() - 1);
    return fallasEquipo.filter((ot) => new Date(ot.fechaApertura) >= limite);
  }, [fallasEquipo]);

  const historial = useMemo<LineaHistorial[]>(() => {
    if (!equipo) return [];
    return movimientos
      .filter((m) => m.tipo === "salida" && m.otId)
      .map((m): LineaHistorial | null => {
        const ot = ots.find((o) => o.id === m.otId);
        return ot && ot.equipoId === equipo.id
          ? { ...m, ot, repuesto: repuestos.find((r) => r.id === m.repuestoId), horometro: ot.horometroCierre ?? null }
          : null;
      })
      .filter((l): l is LineaHistorial => l !== null)
      .sort((a, b) => new Date(b.fecha).getTime() - new Date(a.fecha).getTime());
  }, [equipo, movimientos, ots, repuestos]);

  const resumenPorRepuesto = useMemo<LineaResumen[]>(() => {
    const porRepuesto = new Map<string, LineaHistorial>();
    for (const linea of historial) {
      const clave = linea.repuestoId;
      const existente = porRepuesto.get(clave);
      if (!existente || new Date(linea.fecha) > new Date(existente.fecha)) {
        porRepuesto.set(clave, linea);
      }
    }
    return [...porRepuesto.values()]
      .map((linea): LineaResumen => {
        const horasUso = equipo && linea.horometro != null ? equipo.horometroActual - linea.horometro : null;
        return { ...linea, horasUso };
      })
      .sort((a, b) => (b.horasUso ?? -1) - (a.horasUso ?? -1));
  }, [historial, equipo]);

  if (!equipo) {
    return (
      <div>
        <EstadoCarga cargando={cargando} error={errorCarga} />
        {!cargando && (
          <>
            <p>No se encontró ese equipo.</p>
            <Button label="Volver" color="white" onClick={() => router.push("/mantenimiento/equipos")} />
          </>
        )}
      </div>
    );
  }

  const columnasResumen: ColumnaTabla<LineaResumen>[] = [
    { key: "repuesto", header: "Repuesto", render: (l) => l.repuesto?.nombre ?? "—" },
    { key: "fecha", header: "Último cambio", render: (l) => new Date(l.fecha).toLocaleDateString("es-CR") },
    { key: "ot", header: "OT", render: (l) => l.ot?.numero ?? "—" },
    { key: "horometro", header: "Horómetro del cambio", render: (l) => (l.horometro != null ? `${l.horometro.toLocaleString("es-CR")} h` : "—") },
    {
      key: "horasUso",
      header: "En uso desde el cambio",
      render: (l) => {
        if (l.horasUso == null) return "—";
        const tono = toneVidaUtil(l.horasUso, equipo.intervaloHorasPreventivo);
        return <Pill tone={tono}>{l.horasUso.toLocaleString("es-CR")} h</Pill>;
      }
    }
  ];

  const columnasRepertorio: ColumnaTabla<Repuesto>[] = [
    { key: "codigo", header: "Código" },
    { key: "nombre", header: "Nombre" },
    { key: "categoria", header: "Categoría" },
    { key: "stockActual", header: "Stock", render: (r) => `${r.stockActual} / mín. ${r.stockMinimo} ${r.unidad ?? ""}` },
    { key: "estado", header: "Estado", render: (r) => <Pill tone={r.stockActual <= r.stockMinimo ? "red" : "green"}>{r.stockActual <= r.stockMinimo ? "Bajo mínimo" : "OK"}</Pill> }
  ];

  const columnasHistorial: ColumnaTabla<LineaHistorial>[] = [
    { key: "fecha", header: "Fecha", render: (m) => new Date(m.fecha).toLocaleString("es-CR") },
    { key: "repuesto", header: "Repuesto", render: (m) => m.repuesto?.nombre ?? "—" },
    { key: "cantidad", header: "Cantidad" },
    { key: "ot", header: "OT de origen", render: (m) => m.ot?.numero ?? "—" },
    { key: "horometro", header: "Horómetro", render: (m) => (m.horometro != null ? `${m.horometro.toLocaleString("es-CR")} h` : "—") },
    { key: "responsable", header: "Responsable", render: (m) => m.responsable || m.ot?.responsable || "—" }
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-5)", maxWidth: 900 }}>
      <EstadoCarga cargando={false} error={errorCarga} />
      <FichaEncabezado
        equipo={equipo}
        fallas12Meses={fallasDelAnio.length}
        sinClasificar={fallasEquipo.filter((ot) => !ot.tipoFallaId).length}
        onVolver={() => router.push("/mantenimiento/equipos")}
        proximoMantenimiento={
          horasRestantes == null && kmRestantes == null && diasProxima == null ? (
            <span style={{ color: "var(--ds-color-gray-400)" }}>Sin intervalo cargado</span>
          ) : (
            <>
              {horasRestantes != null && <Pill tone={toneRestante(horasRestantes, equipo.intervaloHorasPreventivo)}>{horasRestantes.toFixed(0)} h</Pill>}
              {kmRestantes != null && <Pill tone={toneRestante(kmRestantes, equipo.intervaloKilometrajePreventivo ?? 0)}>{kmRestantes.toFixed(0)} km</Pill>}
              {diasProxima != null && (
                <Pill tone={toneFechaProxima(diasProxima)}>
                  {diasProxima <= 0 ? `Vencido (${equipo.proximaFechaMantenimiento})` : `${equipo.proximaFechaMantenimiento} (${diasProxima}d)`}
                </Pill>
              )}
            </>
          )
        }
      />

      <FichaTecnica equipo={equipo} editable={puedeEditarChecklist} onGuardarEspecificaciones={guardarEspecificaciones} />

      <Seccion id="documentos" titulo="Documentos" subtitulo="Fichas técnicas y manuales del equipo.">
        <ManualesBox manuales={equipo.manuales || []} onAdd={agregarManual} onRemove={quitarManual} soloLectura={!puedeSubirManual} />
      </Seccion>

      <FallasEquipo equipoId={equipo.id} fallas={fallasEquipo} tipos={tiposFalla} />

      <Seccion id="operarios" titulo="Operarios" subtitulo="Quién ve este equipo en la app de maquinaria para hacer el checklist, pedir material y reportar averías.">
        <OperariosEquipo equipoId={equipo.id} soloLectura={!puedeEditarChecklist} />
      </Seccion>

      <Seccion id="checklist" titulo="Checklist diario" subtitulo="Lo que el operador completa antes de usar el equipo, desde Inspección diaria.">
        <ChecklistDiarioBox
          items={checklistItems}
          onAdd={agregarActividad}
          onEditar={editarActividad}
          onQuitar={quitarActividad}
          onMover={moverActividad}
          soloLectura={!puedeEditarChecklist}
        />
      </Seccion>

      <Seccion titulo="Historial de inspecciones diarias" subtitulo="Horómetro, checklist y fotos que fue reportando cada operador, por fecha.">
        {inspecciones.length === 0 ? (
          <div style={{ color: "var(--ds-color-gray-400)" }}>Todavía no hay inspecciones registradas para este equipo.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-3)" }}>
            {inspecciones.map((insp) => {
              const hechos = insp.checklist.filter((c) => c.hecho).length;
              return (
                <div key={insp.id} style={{ padding: "var(--ds-space-3)", background: "var(--ds-color-gray-100)", borderRadius: "var(--ds-radius-md)" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--ds-space-3)", alignItems: "center" }}>
                    <strong>{insp.fecha ? new Date(insp.fecha).toLocaleString("es-CR") : "—"}</strong>
                    <span>{insp.usuarioNombre || "—"}</span>
                    {insp.horometro != null && <span>{insp.horometro.toLocaleString("es-CR")} h</span>}
                    <Pill tone={hechos === insp.checklist.length ? "green" : "yellow"}>
                      {hechos}/{insp.checklist.length} completados
                    </Pill>
                  </div>
                  {insp.fotos.length > 0 && (
                    <div style={{ display: "flex", gap: "var(--ds-space-2)", marginTop: "var(--ds-space-2)" }}>
                      {insp.fotos.map((fotoId) => (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          key={fotoId}
                          src={`/api/mantenimiento/blob/${fotoId}`}
                          alt="Estado del equipo"
                          style={{ width: 72, height: 72, objectFit: "cover", borderRadius: "var(--ds-radius-md)" }}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Seccion>


      <Seccion titulo="Repuestos de este equipo">
        <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "var(--ds-space-3)" }}>
          <Button label="Administrar en Repuestos" color="white" size="sm" onClick={() => router.push(`/mantenimiento/repuestos?equipo=${equipo.id}`)} />
        </div>
        <Table columns={columnasRepertorio} rows={repertorio} getRowKey={(r) => r.id} emptyMessage="Este equipo todavía no tiene repuestos asignados." />
      </Seccion>

      <RepuestosBcEquipo equipoId={equipo.id} />

      <Seccion
        titulo="Vida útil por repuesto"
        subtitulo="Horas de uso del equipo desde el último cambio de cada repuesto. En rojo: ya superó el intervalo preventivo estándar del equipo; en amarillo: va por más de 3/4 de ese intervalo — es una referencia mientras no haya un intervalo propio por repuesto."
      >
        <Table
          columns={columnasResumen}
          rows={resumenPorRepuesto}
          getRowKey={(l) => l.repuestoId}
          emptyMessage="Todavía no hay repuestos registrados para este equipo — quedan registrados automáticamente al finalizar una OT que use repuestos."
        />
      </Seccion>

      <Seccion titulo="Historial completo de repuestos cambiados">
        <Table columns={columnasHistorial} rows={historial} getRowKey={(m) => m.id} emptyMessage="Sin movimientos de repuestos todavía." />
      </Seccion>
    </div>
  );
}
