import { NextResponse } from 'next/server';
import { PERFILES_TALLER, sesionMovil } from '@/lib/movil/sesion';
import { repuestosBcMaq } from '@/lib/movil/repuestos-bc';
import { errorDeTaller } from '@/lib/movil/taller';

// GET → repuestos del almacén MAQ de Business Central (consulta; todavía sin
// relación con las máquinas ni descuento al terminar una OT).
export async function GET(req: Request) {
  const auth = await sesionMovil(req, PERFILES_TALLER);
  if (auth.error) return auth.error;
  try {
    return NextResponse.json(await repuestosBcMaq(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    const e = errorDeTaller('/api/movil/taller/repuestos/bc', err, 'No se pudieron cargar los repuestos de Business Central.');
    return NextResponse.json(e.body, { status: e.status });
  }
}
