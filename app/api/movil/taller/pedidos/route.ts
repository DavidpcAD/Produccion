import { NextResponse } from 'next/server';
import { sesionMovil } from '@/lib/movil/sesion';
import { errorDeTaller, pedidosMaterial } from '@/lib/movil/taller';

// GET → los pedidos de material de los operarios (SM-xxxx), los más nuevos primero.
export async function GET(req: Request) {
  const auth = await sesionMovil(req, 'mantenimiento');
  if (auth.error) return auth.error;
  try {
    return NextResponse.json({ pedidos: await pedidosMaterial() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    const e = errorDeTaller('/api/movil/taller/pedidos', err, 'No se pudieron cargar los pedidos.');
    return NextResponse.json(e.body, { status: e.status });
  }
}
