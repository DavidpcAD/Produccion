// GET /api/mantenimiento/costos-bc — Excel con los costos que Business Central
// tiene cargados a cada equipo ligado: hoja "Resumen" y una hoja por equipo.
// Botón "Descargar costos BC" de Mantenimiento → Equipos. Solo consulta.
import { NextResponse } from "next/server";
import { requerirUsuario } from "@/lib/mantenimiento/auth";
import { excelCostosBc } from "@/lib/mantenimiento/costos-bc-excel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

export async function GET() {
  const auth = await requerirUsuario();
  if (auth.error) return auth.error;
  // Un operador solo ve los equipos que tiene autorizados: el general no es para él.
  if (auth.usuario.rol === "operador") {
    return NextResponse.json({ error: "No tenés permiso para descargar los costos de todos los equipos." }, { status: 403 });
  }
  try {
    const { archivo, equipos, conError } = await excelCostosBc();
    const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Costa_Rica" });
    return new NextResponse(new Uint8Array(archivo), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="costos-bc-equipos_${hoy}.xlsx"`,
        "Cache-Control": "no-store",
        "X-Equipos": String(equipos),
        "X-Equipos-Con-Error": String(conError),
      },
    });
  } catch (err) {
    console.error("/api/mantenimiento/costos-bc", err);
    return NextResponse.json({ error: "No se pudo generar el Excel de costos. Probá de nuevo." }, { status: 500 });
  }
}
