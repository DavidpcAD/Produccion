"use client";

// Repuestos: lo que hay en el almacén MAQ de Business Central. Por ahora es solo
// una lista de consulta: todavía no hay relación entre los artículos de BC y los
// equipos, así que no se elige máquina ni se crean repuestos o movimientos acá.
// (mant.Repuestos sigue existiendo: lo usan la ficha del equipo y terminar una OT.)
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet } from "@/lib/mantenimiento/api";
import { Table, Pill, type ColumnaTabla } from "@/components/mantenimiento/local/Table";
import { FilterChips } from "@/components/mantenimiento/local/FilterChips";
import { EstadoCarga } from "@/components/mantenimiento/local/EstadoCarga";
import { Button } from "@/components/mantenimiento/ds/Button/Button";
import { SearchBar } from "@/components/mantenimiento/ds/SearchBar/SearchBar";
import type { RepuestoBc, RepuestosBc } from "@/lib/movil/repuestos-bc";

const sinTildes = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Sin stock, o en el mínimo cuando BC tiene punto de pedido (0 = sin mínimo). */
const stockBajo = (r: RepuestoBc) => r.stockActual <= 0 || (r.stockMinimo > 0 && r.stockActual <= r.stockMinimo);

const numero = (n: number) => n.toLocaleString("es-CR", { maximumFractionDigits: 2 });

export default function RepuestosPage() {
  const [datos, setDatos] = useState<RepuestosBc | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState("");
  const [filtro, setFiltro] = useState("todos");

  // `vuelta` cambia con "Actualizar"; arranca con cargando=true y el estado se
  // toca recién cuando llega la respuesta (nada de setState síncrono en el effect).
  const [vuelta, setVuelta] = useState(0);
  useEffect(() => {
    let vigente = true;
    apiGet<RepuestosBc>("/api/repuestos/bc")
      .then((d) => {
        if (!vigente) return;
        setDatos(d);
        setError(null);
      })
      .catch((err: Error) => vigente && setError(err.message))
      .finally(() => vigente && setCargando(false));
    return () => {
      vigente = false;
    };
  }, [vuelta]);
  const cargar = useCallback(() => {
    setCargando(true);
    setVuelta((v) => v + 1);
  }, []);

  const repuestos = useMemo(() => datos?.repuestos ?? [], [datos]);
  const bajos = useMemo(() => repuestos.filter(stockBajo).length, [repuestos]);

  const filas = useMemo(() => {
    const b = sinTildes(busqueda.trim());
    return repuestos.filter(
      (r) =>
        (filtro === "todos" || stockBajo(r)) &&
        (!b || sinTildes([r.codigo, r.nombre, r.variante, r.categoria].filter(Boolean).join(" ")).includes(b)),
    );
  }, [repuestos, busqueda, filtro]);

  const columnas: ColumnaTabla<RepuestoBc>[] = [
    {
      key: "codigo",
      header: "Código",
      movil: "titulo",
      render: (r) => (r.variante ? `${r.codigo} · ${r.variante}` : r.codigo),
    },
    { key: "nombre", header: "Nombre", movil: "titulo" },
    { key: "categoria", header: "Categoría", render: (r) => r.categoria ?? "—" },
    {
      key: "stockActual",
      header: "Stock",
      align: "right",
      render: (r) => (
        <span style={{ color: stockBajo(r) ? "var(--ds-color-red-200)" : undefined }}>
          {numero(r.stockActual)} {r.unidad ?? ""}
          {r.stockMinimo > 0 && <span style={{ color: "var(--ds-color-gray-400)" }}> · mín. {numero(r.stockMinimo)}</span>}
        </span>
      ),
    },
    {
      key: "estado",
      header: "Estado",
      sortValue: (r) => (r.stockActual <= 0 ? 0 : stockBajo(r) ? 1 : 2),
      render: (r) =>
        r.stockActual <= 0 ? <Pill tone="red">Sin stock</Pill> : stockBajo(r) ? <Pill tone="red">Bajo mínimo</Pill> : <Pill tone="green">OK</Pill>,
    },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-5)" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--ds-space-3)" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-1)" }}>
          <h1 style={{ fontSize: "var(--ds-font-size-heading)", margin: 0 }}>Repuestos</h1>
          <span style={{ color: "var(--ds-color-gray-400)" }}>Almacén {datos?.almacen ?? "MAQ"} · Business Central</span>
        </div>
        <Button label="Actualizar" color="white" onClick={cargar} state={cargando ? "disabled" : "standard"} />
      </div>

      <EstadoCarga cargando={cargando && !datos} error={error} />

      {datos && (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-4)", flexWrap: "wrap" }}>
            <div style={{ width: 300 }}>
              <SearchBar
                layout="label"
                placeholder="Buscar por código, nombre o categoría"
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                onClose={busqueda ? () => setBusqueda("") : undefined}
              />
            </div>
            <FilterChips
              value={filtro}
              onChange={setFiltro}
              options={[
                { value: "todos", label: `Todos (${repuestos.length})` },
                { value: "bajo", label: `Sin stock o bajo (${bajos})` },
              ]}
            />
          </div>

          <Table
            tablaKey="repuestos-bc"
            columns={columnas}
            rows={filas}
            getRowKey={(r) => r.id}
            emptyMessage={
              busqueda.trim()
                ? `Ningún repuesto coincide con “${busqueda}”.`
                : filtro === "bajo"
                  ? "Todos los repuestos tienen stock."
                  : `No hay repuestos en el almacén ${datos.almacen}.`
            }
          />
        </>
      )}
    </div>
  );
}
