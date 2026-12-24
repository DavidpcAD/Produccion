// Reglas de clase de costo (ver lib/mantenimiento/clases-costo.ts). Cuerpo:
//   { alcance, clase, movimiento: { entryNo, tipo, codigo, categoria } }
// PUT    guarda la clase para ese movimiento, su código o su categoría.
// DELETE quita la regla de ese alcance y vuelve a la clasificación automática
//        (sin `clase`).
import { NextResponse } from "next/server";
import { requerirUsuario } from "@/lib/mantenimiento/auth";
import { esClaseAsignable, type AlcanceRegla, type ReglaClase } from "@/lib/mantenimiento/clases-costo";
import { guardarRegla, quitarRegla } from "@/lib/mantenimiento/clases-costo-db";

type Destino = Omit<ReglaClase, "clase">;

// Del más específico al más general.
const ALCANCES: AlcanceRegla[] = ["movimiento", "codigo", "categoria"];

function leerDestinos(body: unknown): { alcance: AlcanceRegla; destinos: Partial<Record<AlcanceRegla, Destino>>; clase: unknown } | null {
  const b = (body ?? {}) as { alcance?: unknown; clase?: unknown; movimiento?: Record<string, unknown> };
  const m = b.movimiento ?? {};
  const alcance = ALCANCES.find((a) => a === b.alcance);
  if (!alcance) return null;
  const texto = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const tipo = texto(m.tipo);
  const codigo = texto(m.codigo).toUpperCase();
  const categoria = texto(m.categoria).toUpperCase();
  if (tipo.length > 30 || codigo.length > 50 || categoria.length > 50) return null;
  const destinos: Partial<Record<AlcanceRegla, Destino>> = {};
  if (Number.isSafeInteger(m.entryNo) && Number(m.entryNo) > 0) destinos.movimiento = { alcance: "movimiento", tipo: "", clave: String(m.entryNo) };
  if (tipo && codigo) destinos.codigo = { alcance: "codigo", tipo, clave: codigo };
  if (categoria) destinos.categoria = { alcance: "categoria", tipo: "", clave: categoria };
  return destinos[alcance] ? { alcance, destinos, clase: b.clase } : null;
}

async function atender(peticion: Request, hacer: (d: NonNullable<ReturnType<typeof leerDestinos>>, usuario: string) => Promise<NextResponse>) {
  const auth = await requerirUsuario();
  if (auth.error) return auth.error;
  if (auth.usuario.rol === "operador") return NextResponse.json({ error: "No tenés permiso para clasificar costos." }, { status: 403 });
  const datos = leerDestinos(await peticion.json().catch(() => null));
  if (!datos) return NextResponse.json({ error: "Faltan datos del movimiento por clasificar." }, { status: 400 });
  try {
    return await hacer(datos, auth.usuario.nombre);
  } catch (err) {
    console.error("/api/mantenimiento/costos-bc/clases", err);
    return NextResponse.json({ error: "No se pudo guardar la clasificación. Probá de nuevo." }, { status: 500 });
  }
}

export async function PUT(peticion: Request) {
  return atender(peticion, async ({ alcance, destinos, clase }, usuario) => {
    if (!esClaseAsignable(clase)) return NextResponse.json({ error: "Elegí una clase." }, { status: 400 });
    const quitar = ALCANCES.slice(0, ALCANCES.indexOf(alcance)).flatMap((a) => destinos[a] ?? []);
    await guardarRegla({ ...destinos[alcance]!, clase }, quitar, usuario);
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(peticion: Request) {
  return atender(peticion, async ({ alcance, destinos }) => {
    const d = destinos[alcance]!;
    await quitarRegla(d.alcance, d.tipo, d.clave);
    return NextResponse.json({ ok: true });
  });
}
