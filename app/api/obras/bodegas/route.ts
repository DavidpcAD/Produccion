import { NextResponse } from 'next/server';
import { getDb, sql } from '@/lib/db';
import { getSession } from '@/lib/auth';
import { mensajeParaCliente } from '@/lib/errores';
import { bcAlmacenes, ccPorAlmacenDeEnv } from '@/lib/compras/bc';
import { leerClasesAlmacen } from '@/lib/compras/almacen-clase';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Bodegas para la pantalla de Obras: los almacenes FÍSICOS de Business Central que
// NO son obras.
//
// POR QUÉ: /obras sale de dbo.Obra, que es la copia de los PROYECTOS (Jobs) de BC.
// ALM-GRAL, ALM-BAR, ALM-FAB, ALM-CAST… existen en BC solo como ALMACÉN (Location),
// no como proyecto, así que nunca entraban a esa lista. ALM-SSO sí salía porque
// además es proyecto.
//
// NO se meten en dbo.Obra a propósito: esa tabla alimenta los selectores de obra
// (Cuadrillas, Presupuesto, CD del Nuevo pedido) y BC rechaza un pedido CD contra
// algo que no es proyecto. Acá solo se listan para verlas.
//
// "Físico" = marcado Real en dbo.AlmacenClase (Business Central → Almacenes), la
// misma marca que decide qué almacenes ofrece el pedido con ALM o Stock.
export async function GET() {
  const session = await getSession();
  if (!session || session.nivelAdmin < 2) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }
  try {
    const clases = await leerClasesAlmacen();
    const reales = [...clases].filter(([, m]) => m.clase === 'real').map(([codigo]) => codigo);
    if (reales.length === 0) return NextResponse.json({ bodegas: [] });

    // Los que ya son obra salen en la lista como obra (con su clase "Almacén
    // físico"); no se repiten.
    const db = await getDb();
    const req = db.request();
    reales.forEach((c, i) => req.input(`c${i}`, sql.NVarChar, c));
    const [almacenes, enObra] = await Promise.all([
      bcAlmacenes(),
      req.query<{ numeroObra: string }>(
        `SELECT numeroObra FROM dbo.Obra WHERE UPPER(LTRIM(RTRIM(numeroObra))) IN (${reales.map((_, i) => `@c${i}`).join(',')})`,
      ),
    ]);
    const yaObra = new Set(enObra.recordset.map((r) => String(r.numeroObra).trim().toUpperCase()));
    const realSet = new Set(reales);
    // Centro de costo solo cuando está CONFIGURADO (BC_CC_POR_ALMACEN, p. ej.
    // ALM-GRAL=INV). Sin configurar no se adivina.
    const ccEnv = ccPorAlmacenDeEnv();

    const bodegas = almacenes
      .map((a) => ({ codigo: a.codigo.trim().toUpperCase(), nombre: String(a.nombre ?? '').trim() }))
      .filter((a) => realSet.has(a.codigo) && !yaObra.has(a.codigo))
      .map((a) => ({ codigo: a.codigo, nombre: a.nombre, centroCosto: ccEnv.get(a.codigo) ?? null }))
      .sort((x, y) => x.codigo.localeCompare(y.codigo, undefined, { numeric: true }));

    return NextResponse.json({ bodegas });
  } catch (e) {
    console.error('/api/obras/bodegas GET error:', e);
    return NextResponse.json({ error: mensajeParaCliente(e) }, { status: 500 });
  }
}
