import { NextResponse } from "next/server";
import { requerirUsuario } from "@/lib/mantenimiento/auth";
import { repuestosBcMaq } from "@/lib/movil/repuestos-bc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/mantenimiento/repuestos/bc → repuestos del almacén MAQ de Business
// Central para la pantalla Repuestos de la web. Solo consulta: todavía no se
// relacionan con los equipos. Misma fuente (y caché de 60 s) que la app móvil.
export async function GET() {
  const auth = await requerirUsuario();
  if (auth.error) return auth.error;
  try {
    return NextResponse.json(await repuestosBcMaq(), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("/api/mantenimiento/repuestos/bc", err);
    return NextResponse.json({ error: "No se pudieron cargar los repuestos de Business Central. Probá de nuevo." }, { status: 500 });
  }
}
