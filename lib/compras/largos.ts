// ── LARGOS QUE AGUANTA LA BASE (15 dic 2026) ─────────────────────────────────────
// Un texto más largo que su parámetro NVarChar(n) no lo recorta nadie: SQL Server
// rechaza la llamada entera con el error 8016 ("Data type 0xE7 has an invalid data
// length or metadata length"). Como es un error de la base, `mensajeParaCliente` lo
// cambia por "No se pudo consultar la base de datos. Probá de nuevo", y la persona
// reintenta sin saber que lo que sobra es texto. Caso real: un subcontrato contra una
// actividad de BC con código de 20 letras, cuando acá entraban 15.
//
// Acá viven los topes de dbo.PedidoCompra / dbo.PedidoCompraDet. La pantalla los usa
// para el contador y para no dejar enviar; el servidor, para decir QUÉ campo se pasó y
// por cuánto, antes de abrir la transacción. No se recorta: perder el final de una
// nota sin avisar es peor que pedir que la acorten.
//
// `.length` de JS cuenta unidades UTF-16, que es lo mismo que cuenta nvarchar(n).

/** PedidoCompra.notaCreador: el comentario general de la solicitud. */
export const LARGO_COMENTARIO = 500;
/** PedidoCompraDet.descripcion: en un subcontrato, el alcance que se escribe a mano. */
export const LARGO_ALCANCE = 250;
/** El código de la actividad: "Job Task No." es Code[20] en BC. Era 15 hasta el 16 dic
 *  2026, y la actividad "MANTENIMIENTO GENERA" de PD-AD-LOC (20) no se podía guardar. */
export const LARGO_TAREA = 20;

const miles = new Intl.NumberFormat("es-CR");
/** "620 caracteres y el máximo es 500: sobran 120" */
const cuanto = (largo: number, max: number) =>
  `${miles.format(largo)} caracteres y el máximo es ${max}: sobra${largo - max === 1 ? "" : "n"} ${miles.format(largo - max)}`;

type Solicitud = {
  notas?: string | null; obra?: string | null; obraNombre?: string | null; maquinaNo?: string | null;
  lineas?: {
    descripcion?: string | null; itemNo?: string | null; variantCode?: string | null; unidad?: string | null;
    almacen?: string | null; obra?: string | null; taskNo?: string | null; taskDescr?: string | null;
  }[];
};

/** Tira un Error con el mensaje para la persona si algún texto no entra en su columna.
 *  El comentario de la LÍNEA no está: el repo ya lo recorta a 255 y la pantalla no
 *  deja escribir más. */
export function exigirLargos(s: Solicitud): void {
  const revisar = (valor: string | null | undefined, max: number, campo: string, consejo: string) => {
    const largo = (valor ?? "").length;
    if (largo > max) throw new Error(`${campo} tiene ${cuanto(largo, max)}. ${consejo}`);
  };
  const acortar = "Acortalo y guardá de nuevo.";
  // Estos no los escribe nadie: vienen de los selectores (o sea, de BC). Si uno se
  // pasa, quien pide no lo puede arreglar, pero soporte sabe de una qué campo mirar.
  const soporte = "Avisá a soporte.";

  revisar(s.notas, LARGO_COMENTARIO, "El comentario", acortar);
  revisar(s.obra, 50, "El código de la obra", soporte);
  revisar(s.obraNombre, 150, "El nombre de la obra", soporte);
  revisar(s.maquinaNo, 20, "El N.º de la máquina", soporte);
  for (const l of s.lineas ?? []) {
    const cual = l.itemNo ? ` de la línea ${l.itemNo}` : " de una línea";
    revisar(l.descripcion, LARGO_ALCANCE, `La descripción${cual}`, "Acortala y guardá de nuevo.");
    revisar(l.itemNo, 50, "El N.º de un artículo", soporte);
    revisar(l.variantCode, 20, `La variante${cual}`, soporte);
    revisar(l.unidad, 20, `La unidad${cual}`, soporte);
    revisar(l.almacen, 20, `El almacén${cual}`, soporte);
    revisar(l.obra, 50, `La obra${cual}`, soporte);
    revisar(l.taskNo, LARGO_TAREA, `El código de la actividad${cual}`, soporte);
    revisar(l.taskDescr, 150, `El nombre de la actividad${cual}`, soporte);
  }
}
