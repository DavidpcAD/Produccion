import { NextResponse } from 'next/server';
import { sesionMovil } from '@/lib/movil/sesion';
import { operadorMant } from '@/lib/movil/maquinaria';
import { crearOt, errorDeTaller, esId, PRIORIDADES_OT, rolMant, TIPOS_OT } from '@/lib/movil/taller';

// POST → Mantenimiento abre una OT nueva desde la app. Queda abierta y sin
// dueño: la empieza el mecánico que la tome.
export async function POST(req: Request) {
  const auth = await sesionMovil(req, 'mantenimiento');
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => null);
  const equipoId = body?.equipoId;
  const titulo = typeof body?.titulo === 'string' ? body.titulo.trim().slice(0, 200) : '';
  const descripcion = typeof body?.descripcion === 'string' ? body.descripcion.trim().slice(0, 4000) : '';
  const tipo = TIPOS_OT.includes(body?.tipo) ? body.tipo : 'correctivo';
  const prioridad = PRIORIDADES_OT.includes(body?.prioridad) ? body.prioridad : 'media';
  if (!esId(equipoId)) return NextResponse.json({ error: 'Esa máquina no existe.' }, { status: 404 });
  if (!titulo) return NextResponse.json({ error: 'Poné qué hay que hacer.' }, { status: 400 });
  try {
    const yo = await operadorMant(auth.sesion, rolMant(auth.sesion));
    return NextResponse.json(await crearOt({ equipoId, yo, titulo, descripcion, tipo, prioridad }));
  } catch (err) {
    const e = errorDeTaller('/api/movil/taller/ots', err, 'No se pudo crear la OT.');
    return NextResponse.json(e.body, { status: e.status });
  }
}
