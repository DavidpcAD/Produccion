// Máquinas del parque de Business Central (GomEqp Machine, MAQ00023…) para ligar
// un equipo de Mantenimiento con la suya (Equipos → General → Máquina en BC).
import { NextResponse } from "next/server";
import { requerirRol } from "@/lib/mantenimiento/auth";
import { bcMaquinasParque } from "@/lib/compras/bc";
import { mensajeParaCliente } from "@/lib/errores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requerirRol(["admin", "tecnico"]);
  if (auth.error) return auth.error;
  try {
    return NextResponse.json({ maquinas: await bcMaquinasParque() });
  } catch (e) {
    return NextResponse.json({ error: "No se pudieron cargar las máquinas de Business Central: " + mensajeParaCliente(e) }, { status: 500 });
  }
}
