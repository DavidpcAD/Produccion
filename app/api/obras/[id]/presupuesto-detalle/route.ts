import { NextRequest, NextResponse } from 'next/server';
import { mensajeParaCliente } from '@/lib/errores';
import { getDb, sql } from '@/lib/db';
import { getSession } from '@/lib/auth';
import { presupuestoPorPartida } from '@/lib/obras/presupuesto-partidas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Detalle del presupuesto de la obra (versión vigente) desglosado por partida y
 * por grupo. Cuál fuente gana (BC en vivo, compañía anterior o réplica BI) lo decide
 * presupuestoPorPartida — la misma que usa Presupuesto vs real.
 * Filtra costo directo a nivel Posting (mismo criterio que calcularObraAvance).
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session || session.nivelAdmin < 2) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }
  const { id } = await params;

  // N° de obra (works_no) desde dbo.Obra.
  const db = await getDb();
  const or = await db.request().input('id', sql.BigInt, id)
    .query<{ numeroObra: string }>('SELECT numeroObra FROM dbo.Obra WHERE idObra = @id');
  const worksNo = or.recordset[0]?.numeroObra?.trim();
  if (!worksNo) return NextResponse.json({ error: 'Obra no encontrada' }, { status: 404 });

  try {
    const p = await presupuestoPorPartida(worksNo);
    return NextResponse.json({ ...p, worksNo });
  } catch (e: unknown) {
    return NextResponse.json({ cargado: false, error: mensajeParaCliente(e) }, { status: 200 });
  }
}
