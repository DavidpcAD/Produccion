"use client";

import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useAppStore } from "@/lib/mantenimiento/store";
import { useToast } from "@/components/mantenimiento/local/Toast";
import { Table, Pill, marcarFilaParaVolver, type ColumnaTabla } from "@/components/mantenimiento/local/Table";
import { Drawer } from "@/components/mantenimiento/local/Drawer";
import { FilterChips } from "@/components/mantenimiento/local/FilterChips";
import { EstadoCarga } from "@/components/mantenimiento/local/EstadoCarga";
import { IconoMaquina } from "@/components/mantenimiento/local/IconoMaquina";
import { MenuAcciones } from "@/components/mantenimiento/local/MenuAcciones";
import { Button } from "@/components/mantenimiento/ds/Button/Button";
import { Icon, type IconName } from "@/components/mantenimiento/ds/Icon/Icon";
import { FormField } from "@/components/mantenimiento/ds/Form/Form";
import { FormFieldSugerencias, FormSelect, FormTextarea } from "@/components/mantenimiento/local/FormExtras";
import { Modal } from "@/components/mantenimiento/local/Modal";
import { ResumenChecklist } from "@/components/mantenimiento/local/ResumenChecklist";
import { SearchBar } from "@/components/mantenimiento/ds/SearchBar/SearchBar";
import { ESTADOS_EQUIPO } from "@/lib/mantenimiento/mockData";
import { horasRestantesSimple, kilometrosRestantesSimple, toneRestante, diasHastaProximoMantenimiento, toneFechaProxima } from "@/lib/mantenimiento/planUtils";
import { puede, puedeEditarCampoEquipo, estadoCampo } from "@/lib/mantenimiento/permisos";
import type { Equipo, EstadoEquipo } from "@/lib/mantenimiento/types";

const ESTADO_TONO: Record<EstadoEquipo, "green" | "yellow" | "red"> = { operativo: "green", mantenimiento: "yellow", fuera_servicio: "red" };
const ESTADO_LABEL: Record<EstadoEquipo, string> = { operativo: "Operativo", mantenimiento: "Mantenimiento", fuera_servicio: "Fuera de servicio" };

interface FormularioEquipo {
  codigo: string;
  nombre: string;
  tipo: string;
  marca: string;
  modelo: string;
  anio: string;
  numeroSerie: string;
  horometroActual: string | number;
  estado: EstadoEquipo;
  ubicacion: string;
  intervaloHorasPreventivo: string | number;
  intervaloKilometrajePreventivo: string | number;
  notas: string;
  placa: string;
  revisionTecnica: string;
  fechaIngreso: string;
  kilometraje: string | number;
  combustible: string;
  filtroAceite: string;
  filtroDiesel: string;
  filtroAireAcondicionado: string;
  llantasDelanteras: string;
  llantasTraseras: string;
  cilindraje: string;
  ultimaFechaMantenimiento: string;
  proximaFechaMantenimiento: string;
  /** N.º de la máquina en BC (MAQ00023); "" = sin ligar. */
  maquinaBcNo: string;
  stockActual?: number;
}

const EQUIPO_VACIO: FormularioEquipo = {
  codigo: "",
  nombre: "",
  tipo: "",
  marca: "",
  modelo: "",
  anio: "",
  numeroSerie: "",
  horometroActual: 0,
  estado: "operativo",
  ubicacion: "",
  intervaloHorasPreventivo: 0,
  intervaloKilometrajePreventivo: "",
  notas: "",
  placa: "",
  revisionTecnica: "",
  fechaIngreso: "",
  kilometraje: "",
  combustible: "",
  filtroAceite: "",
  filtroDiesel: "",
  filtroAireAcondicionado: "",
  llantasDelanteras: "",
  llantasTraseras: "",
  cilindraje: "",
  ultimaFechaMantenimiento: "",
  proximaFechaMantenimiento: "",
  maquinaBcNo: ""
};

const OPCIONES_COMBUSTIBLE = ["Diesel", "Gasolina", "Eléctrico", "N/A"];

/** Máquina del parque de Business Central (GET /api/mantenimiento/maquinas-bc). */
type MaquinaBc = { no: string; nombre: string; placa?: string; bloqueada: boolean };

// Sugerencias para "Tipo": cada una calza con un dibujo de IconoMaquina (formaDe
// busca por palabra clave). Se suman los tipos que ya existen en la base para
// que se escriban siempre igual; igual se puede escribir otro.
const TIPOS_BASE = [
  "Excavadora",
  "Retroexcavadora",
  "Camión",
  "Telehandler",
  "Grúa",
  "Bomba de concreto",
  "Buseta",
  "Pick up",
  "Automóvil",
  "Compactadora",
  "Montacargas",
  "Hormigonera",
  "Tractor",
  "Cuadraciclo",
];

type Pestana = "general" | "mantenimiento" | "ficha" | "notas";
const PESTANAS: { id: Pestana; label: string; icon: IconName }[] = [
  { id: "general", label: "General", icon: "info" },
  { id: "mantenimiento", label: "Uso y mantenimiento", icon: "calculator" },
  { id: "ficha", label: "Ficha técnica", icon: "filter" },
  { id: "notas", label: "Notas", icon: "edit" },
];

/** Pestañas del popup de equipo: píldoras con ícono, la activa en negro. En el
 *  celular la fila se desliza de lado. Flechas ← → cambian de pestaña. */
function PestanasEquipo({ activa, onChange, idBase }: { activa: Pestana; onChange: (p: Pestana) => void; idBase: string }) {
  return (
    <div
      role="tablist"
      aria-label="Secciones del equipo"
      style={{ display: "flex", gap: "var(--ds-space-2)", overflowX: "auto", paddingBottom: 2 }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const i = PESTANAS.findIndex((p) => p.id === activa);
        const sig = PESTANAS[(i + (e.key === "ArrowRight" ? 1 : -1) + PESTANAS.length) % PESTANAS.length];
        onChange(sig.id);
        document.getElementById(`${idBase}-tab-${sig.id}`)?.focus();
      }}
    >
      {PESTANAS.map((p) => {
        const sel = p.id === activa;
        return (
          <button
            key={p.id}
            id={`${idBase}-tab-${p.id}`}
            type="button"
            role="tab"
            aria-selected={sel}
            aria-controls={`${idBase}-panel`}
            tabIndex={sel ? 0 : -1}
            onClick={() => onChange(p.id)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "var(--ds-space-2)",
              height: 40,
              padding: "0 16px",
              border: "none",
              borderRadius: 999,
              whiteSpace: "nowrap",
              cursor: "pointer",
              fontFamily: "inherit",
              fontSize: "var(--ds-font-size-body)",
              fontWeight: "var(--ds-font-weight-semibold)",
              background: sel ? "var(--ds-color-black)" : "var(--ds-color-gray-100)",
              color: sel ? "var(--ds-color-white)" : "var(--ds-color-black)",
              transition: "background 120ms ease, color 120ms ease",
            }}
          >
            <Icon name={p.icon} size="sm" color={sel ? "var(--ds-color-white)" : "var(--ds-color-black)"} />
            {p.label}
          </button>
        );
      })}
    </div>
  );
}

/** Campos del popup en grilla: 4 columnas en computadora, menos a medida que
 *  se angosta, 1 en el celular. */
function SeccionForm({ unaColumna, children }: { unaColumna?: boolean; children: ReactNode }) {
  return (
    <div
      className="mnt-form-grid"
      style={{
        display: "grid",
        gridTemplateColumns: unaColumna ? "1fr" : "repeat(auto-fill, minmax(min(100%, 220px), 1fr))",
        gap: "var(--ds-space-4)",
        alignItems: "start",
      }}
    >
      {children}
    </div>
  );
}

export default function EquiposPage() {
  const { equipos, guardarEquipo, registrarLectura, cargando, errorCarga, usuario } = useAppStore();
  const toast = useToast();
  const router = useRouter();

  const rol = usuario?.rol;
  const puedeEditar = puede(rol, "equipos.editar");
  const puedeRegistrarLectura = puede(rol, "equipos.registrarLectura");
  const [descargandoCostos, setDescargandoCostos] = useState(false);

  // Excel general: una hoja por equipo ligado a BC con todos sus costos. Lo arma el
  // servidor (una consulta a BC por máquina), así que puede tardar un rato.
  async function descargarCostosBc() {
    if (descargandoCostos) return;
    setDescargandoCostos(true);
    try {
      const r = await fetch("/api/mantenimiento/costos-bc", { cache: "no-store" });
      if (!r.ok) {
        const cuerpo = await r.json().catch(() => null);
        throw new Error(cuerpo?.error || `Error ${r.status} al generar el Excel.`);
      }
      const nombre = /filename="([^"]+)"/.exec(r.headers.get("Content-Disposition") ?? "")?.[1] ?? "costos-bc-equipos.xlsx";
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = nombre;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      const conError = Number(r.headers.get("X-Equipos-Con-Error") ?? 0);
      if (conError > 0) toast.error(`Listo, pero ${conError} ${conError === 1 ? "equipo no se pudo" : "equipos no se pudieron"} leer de BC: está en la hoja Resumen.`);
      else toast.exito("Excel de costos descargado.");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setDescargandoCostos(false);
    }
  }

  const [busqueda, setBusqueda] = useState("");
  const [filtroEstado, setFiltroEstado] = useState("todos");
  const [drawerAbierto, setDrawerAbierto] = useState(false);
  const [drawerLectura, setDrawerLectura] = useState<string | null>(null);
  const [editandoId, setEditandoId] = useState<string | null>(null);
  const [form, setForm] = useState<FormularioEquipo>(EQUIPO_VACIO);
  const [pestana, setPestana] = useState<Pestana>("general");
  const [checklistDe, setChecklistDe] = useState<Equipo | null>(null);
  const idPopup = useId();
  const [lectura, setLectura] = useState({ horometro: "", nota: "" });
  // Máquinas de BC para ligar el equipo: se piden una vez, al abrir la primera edición.
  const [maquinasBc, setMaquinasBc] = useState<MaquinaBc[] | null>(null);
  const [errorMaquinasBc, setErrorMaquinasBc] = useState<string | null>(null);
  const quiereMaquinasBc = drawerAbierto && !!editandoId;
  useEffect(() => {
    if (!quiereMaquinasBc || maquinasBc || errorMaquinasBc) return;
    let vivo = true;
    fetch("/api/mantenimiento/maquinas-bc")
      .then(async (r) => {
        const datos = await r.json().catch(() => null);
        if (!r.ok) throw new Error(datos?.error ?? `Error ${r.status}`);
        return (datos?.maquinas ?? []) as MaquinaBc[];
      })
      .then((ms) => vivo && setMaquinasBc(ms))
      .catch((e: Error) => vivo && setErrorMaquinasBc(e.message));
    return () => {
      vivo = false;
    };
  }, [quiereMaquinasBc, maquinasBc, errorMaquinasBc]);

  const opcionesMaquinaBc = useMemo(() => {
    // Qué equipo tiene cada máquina, para avisar antes de chocar con el índice único.
    const ligadas = new Map<string, string>();
    for (const e of equipos) if (e.maquinaBcNo && e.id !== editandoId) ligadas.set(e.maquinaBcNo, e.codigo);
    const lista = (maquinasBc ?? []).map((m) => {
      const extra = [m.placa, m.bloqueada ? "bloqueada" : "", ligadas.has(m.no) ? `ya es de ${ligadas.get(m.no)}` : ""].filter(Boolean).join(" · ");
      return { value: m.no, label: `${m.no} · ${m.nombre}${extra ? ` (${extra})` : ""}` };
    });
    // La ligada hoy siempre aparece, aunque BC no haya contestado.
    if (form.maquinaBcNo && !lista.some((o) => o.value === form.maquinaBcNo)) lista.unshift({ value: form.maquinaBcNo, label: form.maquinaBcNo });
    return lista;
  }, [maquinasBc, equipos, editandoId, form.maquinaBcNo]);

  const sugerenciasTipo = useMemo(() => {
    const vistos = new Map<string, string>();
    for (const t of [...TIPOS_BASE, ...equipos.map((e) => e.tipo ?? "")]) {
      const limpio = t.trim();
      if (limpio && !vistos.has(limpio.toLowerCase())) vistos.set(limpio.toLowerCase(), limpio);
    }
    return [...vistos.values()].sort((a, b) => a.localeCompare(b, "es"));
  }, [equipos]);

  const filas = useMemo(() => {
    return equipos.filter((eq) => {
      const coincideTexto = `${eq.codigo} ${eq.nombre} ${eq.marca ?? ""} ${eq.tipo ?? ""}`.toLowerCase().includes(busqueda.toLowerCase());
      const coincideEstado = filtroEstado === "todos" || eq.estado === filtroEstado;
      return coincideTexto && coincideEstado;
    });
  }, [equipos, busqueda, filtroEstado]);

  function abrirNuevo() {
    setEditandoId(null);
    setForm(EQUIPO_VACIO);
    setPestana("general");
    setDrawerAbierto(true);
  }

  function abrirEdicion(eq: Equipo) {
    setEditandoId(eq.id);
    setForm({ ...EQUIPO_VACIO, ...eq, anio: eq.anio == null ? "" : String(eq.anio), maquinaBcNo: eq.maquinaBcNo ?? "" } as unknown as FormularioEquipo);
    setPestana("general");
    setDrawerAbierto(true);
  }

  async function guardar() {
    if (!form.codigo || !form.nombre) {
      setPestana("general");
      toast.error("Código y nombre son obligatorios.");
      return;
    }
    try {
      await guardarEquipo(
        {
          ...form,
          anio: form.anio ? Number(form.anio) : null,
          horometroActual: Number(form.horometroActual),
          intervaloHorasPreventivo: Number(form.intervaloHorasPreventivo),
          intervaloKilometrajePreventivo: form.intervaloKilometrajePreventivo === "" ? null : Number(form.intervaloKilometrajePreventivo),
          kilometraje: form.kilometraje === "" ? null : Number(form.kilometraje)
        },
        editandoId
      );
      toast.exito(editandoId ? "Equipo actualizado." : "Equipo creado.");
      setDrawerAbierto(false);
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  async function guardarLectura() {
    const valor = Number(lectura.horometro);
    if (!Number.isFinite(valor) || !drawerLectura) {
      toast.error("Ingresá un horómetro válido.");
      return;
    }
    try {
      await registrarLectura(drawerLectura, valor, lectura.nota);
      toast.exito("Lectura registrada.");
      setDrawerLectura(null);
      setLectura({ horometro: "", nota: "" });
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  // La fila (o tarjeta en el celular) abre la ficha: ahí están checklist, OT,
  // planes y repuestos. Lo de todos los días (horómetro) queda a mano en la fila
  // y lo demás en el menú ⋯.
  function abrirFicha(eq: Equipo, seccion = "") {
    marcarFilaParaVolver("equipos", eq.id);
    router.push(`/mantenimiento/equipos/${eq.id}${seccion}`);
  }

  function abrirLectura(eq: Equipo) {
    setDrawerLectura(eq.id);
    setLectura({ horometro: String(eq.horometroActual), nota: "" });
  }

  const columnas: ColumnaTabla<Equipo>[] = [
    {
      key: "codigo",
      header: "Equipo",
      movil: "titulo",
      sortValue: (eq) => eq.codigo,
      render: (eq) => (
        <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-3)", minWidth: 220 }}>
          <div
            style={{
              background: "var(--ds-color-gray-100)",
              borderRadius: "var(--ds-radius-md)",
              padding: "6px 8px",
              color: "var(--ds-color-black, #000)",
              flexShrink: 0,
            }}
          >
            <IconoMaquina tipo={eq.tipo} nombre={eq.nombre} ancho={52} fondo="var(--ds-color-gray-100)" titulo={eq.tipo || undefined} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
            <span style={{ fontWeight: "var(--ds-font-weight-semibold)" }}>{eq.nombre}</span>
            <span style={{ color: "var(--ds-color-gray-400)", fontSize: "var(--ds-font-size-label)" }}>
              {[eq.codigo, eq.tipo].filter(Boolean).join(" · ")}
            </span>
          </div>
        </div>
      ),
    },
    { key: "placa", header: "Placa", render: (eq) => eq.placa || "—" },
    { key: "horometroActual", header: "Horómetro", render: (eq) => `${eq.horometroActual.toLocaleString("es-CR")} h`, align: "right" },
    { key: "estado", header: "Estado", render: (eq) => <Pill tone={ESTADO_TONO[eq.estado]}>{ESTADO_LABEL[eq.estado]}</Pill>, sortValue: (eq) => eq.estado },
    {
      key: "proximoMantenimiento",
      header: "Próx. mantenimiento",
      sortValue: (eq) => horasRestantesSimple(eq) ?? kilometrosRestantesSimple(eq) ?? diasHastaProximoMantenimiento(eq) ?? Infinity,
      render: (eq) => {
        const horasRestantes = horasRestantesSimple(eq);
        const kmRestantes = kilometrosRestantesSimple(eq);
        const diasProxima = diasHastaProximoMantenimiento(eq);
        if (horasRestantes == null && kmRestantes == null && diasProxima == null) {
          return <span style={{ color: "var(--ds-color-gray-300)" }}>Sin intervalo cargado</span>;
        }
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-1)" }}>
            {horasRestantes != null && (
              <Pill tone={toneRestante(horasRestantes, eq.intervaloHorasPreventivo)}>{horasRestantes.toFixed(0)} h</Pill>
            )}
            {kmRestantes != null && (
              <Pill tone={toneRestante(kmRestantes, eq.intervaloKilometrajePreventivo ?? 0)}>{kmRestantes.toFixed(0)} km</Pill>
            )}
            {diasProxima != null && (
              <Pill tone={toneFechaProxima(diasProxima)}>
                {diasProxima <= 0 ? `Vencido (${eq.proximaFechaMantenimiento})` : `${eq.proximaFechaMantenimiento} (${diasProxima}d)`}
              </Pill>
            )}
          </div>
        );
      }
    },
    {
      key: "kilometraje",
      header: "Kilometraje",
      align: "right",
      // En celular se omite para que la tarjeta sea más corta (está en la ficha).
      movil: "oculto",
      sortValue: (eq) => eq.kilometraje ?? -1,
      render: (eq) => (eq.kilometraje != null ? `${eq.kilometraje.toLocaleString("es-CR")} km` : "—")
    },
    {
      key: "acciones",
      header: "",
      sticky: true,
      render: (eq) => (
        <div
          style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-2)" }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {puedeRegistrarLectura && <Button label="Registrar horómetro" size="sm" color="white" onClick={() => abrirLectura(eq)} />}
          <MenuAcciones
            ariaLabel={`Más acciones de ${eq.nombre}`}
            acciones={[
              { label: "Abrir ficha", onClick: () => abrirFicha(eq) },
              { label: "Resumen del checklist", onClick: () => setChecklistDe(eq) },
              { label: puedeEditar ? "Editar datos del equipo" : "Ver datos del equipo", onClick: () => abrirEdicion(eq) },
            ]}
          />
        </div>
      )
    }
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-5)" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--ds-space-3)" }}>
        <h1 style={{ fontSize: "var(--ds-font-size-heading)", margin: 0 }}>Equipos</h1>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-3)", flexWrap: "wrap" }}>
          {rol && rol !== "operador" && (
            <Button
              label={descargandoCostos ? "Generando Excel..." : "Descargar costos BC"}
              color="white"
              state={descargandoCostos ? "disabled" : "standard"}
              onClick={descargarCostosBc}
            />
          )}
          {puedeEditar && <Button label="Nuevo equipo" color="green" layout="icon-left" icon="plus" onClick={abrirNuevo} />}
        </div>
      </div>

      <EstadoCarga cargando={cargando} error={errorCarga} />

      <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-4)", flexWrap: "wrap" }}>
        <div style={{ width: 300 }}>
          <SearchBar
            layout="label"
            placeholder="Buscar por código, nombre, tipo o marca"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            onClose={busqueda ? () => setBusqueda("") : undefined}
          />
        </div>
        <FilterChips
          value={filtroEstado}
          onChange={setFiltroEstado}
          options={[{ value: "todos", label: "Todos" }, ...ESTADOS_EQUIPO.map((estado) => ({ value: estado, label: ESTADO_LABEL[estado] }))]}
        />
      </div>

      <Table tablaKey="equipos" columns={columnas} rows={filas} getRowKey={(eq) => eq.id} onRowClick={(eq) => abrirFicha(eq)} emptyMessage="No hay equipos que coincidan con el filtro." />

      <Modal
        open={drawerAbierto}
        onClose={() => setDrawerAbierto(false)}
        title={editandoId ? (puedeEditar ? "Editar equipo" : "Ver equipo") : "Nuevo equipo"}
        maxWidth={1080}
        pantallaCompletaMovil
        header={
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-4)", minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-4)", minWidth: 0 }}>
              <div style={{ background: "var(--ds-color-gray-100)", borderRadius: "var(--ds-radius-lg)", padding: "10px 14px", flexShrink: 0 }}>
                <IconoMaquina tipo={form.tipo} nombre={form.nombre} ancho={96} fondo="var(--ds-color-gray-100)" />
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-1)", minWidth: 0 }}>
                <span style={{ fontSize: "var(--ds-font-size-subtitle)", fontWeight: "var(--ds-font-weight-semibold)", overflowWrap: "anywhere" }}>
                  {form.nombre || (editandoId ? "Equipo sin nombre" : "Nuevo equipo")}
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-2)", flexWrap: "wrap", color: "var(--ds-color-gray-400)" }}>
                  {[form.codigo, form.tipo].filter(Boolean).join(" · ") || "Completá código y tipo"}
                  <Pill tone={ESTADO_TONO[form.estado]}>{ESTADO_LABEL[form.estado]}</Pill>
                </div>
                {!puedeEditar && <span style={{ color: "var(--ds-color-gray-400)", fontSize: "var(--ds-font-size-label)" }}>Tu rol solo puede consultar esta ficha.</span>}
              </div>
            </div>
            <PestanasEquipo activa={pestana} onChange={setPestana} idBase={idPopup} />
          </div>
        }
        footer={
          puedeEditar ? (
            <>
              <Button label="Cancelar" color="white" onClick={() => setDrawerAbierto(false)} />
              <Button label="Guardar" color="green" onClick={guardar} />
            </>
          ) : (
            <Button label="Cerrar" color="white" onClick={() => setDrawerAbierto(false)} />
          )
        }
      >
        <fieldset
          id={`${idPopup}-panel`}
          role="tabpanel"
          aria-labelledby={`${idPopup}-tab-${pestana}`}
          disabled={!puedeEditar}
          style={{ border: "none", margin: 0, padding: 0, minHeight: 280 }}
        >
          {pestana === "general" && (
            <SeccionForm>
              <FormField label="Código" value={form.codigo} onChange={(e) => setForm({ ...form, codigo: e.target.value })} />
              <FormField label="Nombre" value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} />
              <FormFieldSugerencias
                label="Tipo"
                value={form.tipo ?? ""}
                onChange={(e) => setForm({ ...form, tipo: e.target.value })}
                sugerencias={sugerenciasTipo}
                placeholder="Elegí o escribí"
                helperText="Define el dibujo de la máquina."
              />
              <FormSelect
                label="Estado"
                value={form.estado}
                onChange={(e) => setForm({ ...form, estado: e.target.value as EstadoEquipo })}
                options={ESTADOS_EQUIPO.map((e) => ({ value: e, label: ESTADO_LABEL[e] }))}
              />
              <FormField label="Marca" value={form.marca ?? ""} onChange={(e) => setForm({ ...form, marca: e.target.value })} />
              <FormField label="Modelo" value={form.modelo ?? ""} onChange={(e) => setForm({ ...form, modelo: e.target.value })} />
              <FormField label="Año" type="number" value={String(form.anio ?? "")} onChange={(e) => setForm({ ...form, anio: e.target.value })} />
              <FormField
                label="N° de serie"
                value={form.numeroSerie ?? ""}
                onChange={(e) => setForm({ ...form, numeroSerie: e.target.value })}
                state={estadoCampo(puedeEditarCampoEquipo(rol, "numeroSerie"))}
                helperText={!puedeEditarCampoEquipo(rol, "numeroSerie") && puedeEditar ? "Solo el administrador puede corregir este dato." : undefined}
              />
              <FormField
                label="Placa"
                value={form.placa ?? ""}
                onChange={(e) => setForm({ ...form, placa: e.target.value })}
                state={estadoCampo(puedeEditarCampoEquipo(rol, "placa"))}
                helperText={!puedeEditarCampoEquipo(rol, "placa") && puedeEditar ? "Solo el administrador puede corregir este dato." : undefined}
              />
              <FormField label="Ubicación" value={form.ubicacion ?? ""} onChange={(e) => setForm({ ...form, ubicacion: e.target.value })} />
              {editandoId && (
                <div>
                  <FormSelect
                    label="Máquina en Business Central"
                    value={form.maquinaBcNo}
                    onChange={(e) => setForm({ ...form, maquinaBcNo: e.target.value })}
                    options={opcionesMaquinaBc}
                    placeholder={maquinasBc || errorMaquinasBc ? "Sin ligar" : "Cargando máquinas de BC…"}
                  />
                  <p className="ds-form-field__helper" style={{ margin: "4px 0 0" }}>
                    {errorMaquinasBc
                      ? errorMaquinasBc
                      : !puedeEditarCampoEquipo(rol, "maquinaBcNo") && puedeEditar
                        ? "Solo el administrador puede ligar la máquina."
                        : "De aquí salen los repuestos y costos de la máquina en BC."}
                  </p>
                </div>
              )}
            </SeccionForm>
          )}

          {pestana === "mantenimiento" && (
            <SeccionForm>
              <FormField label="Horómetro actual" type="number" value={String(form.horometroActual)} onChange={(e) => setForm({ ...form, horometroActual: e.target.value })} />
              <FormField label="Kilometraje" type="number" value={String(form.kilometraje ?? "")} onChange={(e) => setForm({ ...form, kilometraje: e.target.value })} />
              <FormField
                label="Preventivo cada (horas)"
                type="number"
                helperText="Equipos con horómetro."
                value={String(form.intervaloHorasPreventivo)}
                onChange={(e) => setForm({ ...form, intervaloHorasPreventivo: e.target.value })}
              />
              <FormField
                label="Preventivo cada (km)"
                type="number"
                helperText="Vehículos de carretera."
                value={String(form.intervaloKilometrajePreventivo ?? "")}
                onChange={(e) => setForm({ ...form, intervaloKilometrajePreventivo: e.target.value })}
              />
              <FormField label="Último mantenimiento" placeholder="ej. 2026-09-15" value={form.ultimaFechaMantenimiento ?? ""} onChange={(e) => setForm({ ...form, ultimaFechaMantenimiento: e.target.value })} />
              <FormField label="Próximo mantenimiento" placeholder="ej. 2026-12-15" value={form.proximaFechaMantenimiento ?? ""} onChange={(e) => setForm({ ...form, proximaFechaMantenimiento: e.target.value })} />
              <FormField
                label="Revisión técnica"
                placeholder="ej. oct-26"
                value={form.revisionTecnica ?? ""}
                onChange={(e) => setForm({ ...form, revisionTecnica: e.target.value })}
                state={estadoCampo(puedeEditarCampoEquipo(rol, "revisionTecnica"))}
                helperText={!puedeEditarCampoEquipo(rol, "revisionTecnica") && puedeEditar ? "Solo el administrador puede corregir este dato." : undefined}
              />
              <FormField label="Ingreso a la compañía" placeholder="ej. 2023 o jul-2027" value={form.fechaIngreso ?? ""} onChange={(e) => setForm({ ...form, fechaIngreso: e.target.value })} />
            </SeccionForm>
          )}

          {pestana === "ficha" && (
            <SeccionForm>
              <FormSelect
                label="Combustible"
                value={form.combustible ?? ""}
                onChange={(e) => setForm({ ...form, combustible: e.target.value })}
                placeholder="Sin especificar"
                options={OPCIONES_COMBUSTIBLE.map((c) => ({ value: c, label: c }))}
              />
              <FormField label="Cilindraje" placeholder="ej. 2.2L / 4400cc / 112 hp" value={form.cilindraje ?? ""} onChange={(e) => setForm({ ...form, cilindraje: e.target.value })} />
              <FormField label="Filtro de aceite" placeholder="ej. HY379006097A" value={form.filtroAceite ?? ""} onChange={(e) => setForm({ ...form, filtroAceite: e.target.value })} />
              <FormField label="Filtro de diésel" placeholder="ej. HY349004017" value={form.filtroDiesel ?? ""} onChange={(e) => setForm({ ...form, filtroDiesel: e.target.value })} />
              <FormField label="Filtro de aire acondicionado" placeholder="ej. H906244500" value={form.filtroAireAcondicionado ?? ""} onChange={(e) => setForm({ ...form, filtroAireAcondicionado: e.target.value })} />
              <FormField label="Llantas delanteras" placeholder="ej. 385/65R22.5" value={form.llantasDelanteras ?? ""} onChange={(e) => setForm({ ...form, llantasDelanteras: e.target.value })} />
              <FormField label="Llantas traseras" placeholder="ej. 315/80R22.5" value={form.llantasTraseras ?? ""} onChange={(e) => setForm({ ...form, llantasTraseras: e.target.value })} />
            </SeccionForm>
          )}

          {pestana === "notas" && (
            <SeccionForm unaColumna>
              <FormTextarea label="Notas" rows={8} value={form.notas ?? ""} onChange={(e) => setForm({ ...form, notas: e.target.value })} />
            </SeccionForm>
          )}
        </fieldset>
      </Modal>

      <ResumenChecklist
        equipo={checklistDe}
        onClose={() => setChecklistDe(null)}
        onAbrirFicha={(eq) => {
          setChecklistDe(null);
          abrirFicha(eq);
        }}
      />

      <Drawer
        open={!!drawerLectura}
        onClose={() => setDrawerLectura(null)}
        title="Registrar lectura de horómetro"
        footer={<Button label="Guardar lectura" color="green" onClick={guardarLectura} />}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-4)" }}>
          <FormField label="Horómetro" type="number" value={lectura.horometro} onChange={(e) => setLectura({ ...lectura, horometro: e.target.value })} />
          <FormTextarea label="Nota (opcional)" value={lectura.nota} onChange={(e) => setLectura({ ...lectura, nota: e.target.value })} />
        </div>
      </Drawer>
    </div>
  );
}
