import { NextResponse } from 'next/server';
import { PERFILES_TALLER, sesionMovil } from '@/lib/movil/sesion';
import { historialBcDeEquipo } from '@/lib/movil/historial-bc';
import { errorDeTaller, esId } from '@/lib/movil/taller';

// GET → historial de la máquina en Business Central: repuestos y costos cargados a
// su N.º de máquina (movimientos de proyecto). Si el equipo no está ligado a una
// máquina de BC devuelve maquinaBc: null y la lista vacía.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await sesionMovil(req, PERFILES_TALLER);
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!esId(id)) return NextResponse.json({ error: 'Esa máquina no existe.' }, { status: 404 });
  try {
    const historial = await historialBcDeEquipo(id);
    if (!historial) return NextResponse.json({ error: 'Esa máquina no existe.' }, { status: 404 });
    return NextResponse.json(historial, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    const e = errorDeTaller('/api/movil/taller/equipos/[id]/historial-bc', err, 'No se pudo cargar el historial de Business Central.');
    return NextResponse.json(e.body, { status: e.status });
  }
}
