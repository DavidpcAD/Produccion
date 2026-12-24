// Repuestos y costos que Business Central tiene cargados a la máquina del equipo
// (su N.º de máquina de Goom, mant.Equipos.maquinaBcNo). Lo usa la ficha del
// equipo, sección "Costos en Business Central". Cada movimiento va con su clase de
// costo (lib/mantenimiento/clases-costo.ts). Solo consulta.
import { NextResponse } from "next/server";
import { requerirUsuario } from "@/lib/mantenimiento/auth";
import { equiposAutorizadosDe } from "@/lib/mantenimiento/autorizacionEquipos";
import { historialBcClasificado } from "@/lib/mantenimiento/clases-costo-db";
import { ErrorTaller } from "@/lib/movil/taller";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ES_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_peticion: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requerirUsuario();
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!ES_ID.test(id)) return NextResponse.json({ error: "Ese equipo no existe." }, { status: 404 });
  if (auth.usuario.rol === "operador") {
    const permitidos = await equiposAutorizadosDe(auth.usuario.id);
    if (!permitidos.has(id.toUpperCase())) return NextResponse.json({ error: "No tenés autorización para ese equipo." }, { status: 403 });
  }
  try {
    const historial = await historialBcClasificado(id);
    if (!historial) return NextResponse.json({ error: "Ese equipo no existe." }, { status: 404 });
    return NextResponse.json(historial, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof ErrorTaller) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("/api/mantenimiento/equipos/[id]/historial-bc", err);
    return NextResponse.json({ error: "No se pudo cargar el historial de Business Central. Probá de nuevo." }, { status: 500 });
  }
}
