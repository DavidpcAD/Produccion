import { NextRequest, NextResponse } from 'next/server';
import { mensajeParaCliente } from '@/lib/errores';
import { getDb, sql } from '@/lib/db';
import { getSession } from '@/lib/auth';
import { bcConstructionConfigured } from '@/lib/bc-construction';
import { valorGanadoObra } from '@/lib/obras/valor-ganado-bc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Presupuesto vs real de la obra con valor ganado (BAC, AC, avance, EV, CV, CPI,
// ETC, EAC, VAC) por partida, grupo y total. Ver lib/obras/valor-ganado.ts.
// Mismo permiso que el detalle del presupuesto.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session || session.nivelAdmin < 2) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }
  const { id } = await params;

  const db = await getDb();
  const r = await db.request().input('id', sql.BigInt, id)
    .query<{ numeroObra: string; nombreMostrado: string | null }>(
      'SELECT numeroObra, nombreMostrado FROM dbo.Obra WHERE idObra = @id');
  const obra = r.recordset[0];
  const worksNo = obra?.numeroObra?.trim();
  if (!worksNo) return NextResponse.json({ error: 'Obra no encontrada' }, { status: 404 });
  if (!bcConstructionConfigured()) {
    return NextResponse.json({ error: 'Business Central no está configurado.' }, { status: 503 });
  }

  try {
    const vg = await valorGanadoObra(worksNo);
    return NextResponse.json({ worksNo, nombre: obra.nombreMostrado, ...vg });
  } catch (e: unknown) {
    return NextResponse.json(
      { error: `No se pudo leer Business Central: ${mensajeParaCliente(e)}` },
      { status: 502 },
    );
  }
}
