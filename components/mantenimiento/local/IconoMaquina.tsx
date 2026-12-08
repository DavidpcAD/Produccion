// Dibujo de la máquina según su tipo (mant.Equipos.tipo), el mismo que muestra la
// app móvil de maquinaria (maquinaria-mobile/src/components/IconoMaquina.tsx).
// Siluetas simples en una caja de 120×80 para reconocer la máquina de un vistazo.
// El tipo es texto libre en la base, así que se busca por palabra clave (también
// en el nombre); lo que no calza cae en el camión. Si se agrega una forma acá,
// agregarla también en la app para que las dos se vean igual.

export type FormaMaquina =
  | "excavadora"
  | "camion"
  | "grua"
  | "bus"
  | "pickup"
  | "compactadora"
  | "montacargas"
  | "mezcladora"
  | "tractor"
  | "cuadra";

export function formaDe(tipo: string | null | undefined, nombre = ""): FormaMaquina {
  const t = `${tipo ?? ""} ${nombre}`.toLowerCase();
  if (/excavadora|retro|back ?hoe/.test(t)) return "excavadora";
  if (/telehandler|telesc|brazo|bomba|grúa|grua|bombeo/.test(t)) return "grua";
  if (/buseta|bus\b|hiace/.test(t)) return "bus";
  if (/pick ?up|autom[oó]vil|carro/.test(t)) return "pickup";
  if (/compactadora/.test(t)) return "compactadora";
  if (/montacarga/.test(t)) return "montacargas";
  if (/hormigonera|planta|silo|concreto|mezcla/.test(t)) return "mezcladora";
  if (/tractor/.test(t)) return "tractor";
  if (/cuadraciclo|triciclo/.test(t)) return "cuadra";
  return "camion";
}

function Ruedas({ xs, y, r, hueco }: { xs: number[]; y: number; r: number; hueco: string }) {
  return (
    <>
      {xs.map((x) => (
        <g key={x}>
          <circle cx={x} cy={y} r={r} />
          <circle cx={x} cy={y} r={r * 0.4} fill={hueco} />
        </g>
      ))}
    </>
  );
}

export function IconoMaquina({
  tipo,
  nombre,
  ancho = 120,
  color = "currentColor",
  fondo = "var(--ds-color-white, #fff)",
  titulo,
}: {
  tipo: string | null | undefined;
  nombre?: string;
  ancho?: number;
  color?: string;
  /** Color de los huecos (ventanas, rines): el del fondo donde va el dibujo. */
  fondo?: string;
  /** Texto para lectores de pantalla; sin él, el dibujo es decorativo. */
  titulo?: string;
}) {
  const forma = formaDe(tipo, nombre);
  return (
    <svg
      width={ancho}
      height={(ancho * 80) / 120}
      viewBox="0 0 120 80"
      role={titulo ? "img" : undefined}
      aria-hidden={titulo ? undefined : true}
      aria-label={titulo}
      style={{ display: "block", flexShrink: 0 }}
    >
      <g fill={color}>{dibujo(forma, fondo, color)}</g>
    </svg>
  );
}

function dibujo(f: FormaMaquina, h: string, c: string) {
  switch (f) {
    case "excavadora":
      return (
        <>
          <rect x={10} y={58} width={62} height={16} rx={8} />
          <rect x={16} y={34} width={34} height={22} rx={4} />
          <rect x={21} y={38} width={13} height={10} rx={2} fill={h} />
          <path d="M48 40 L56 34 L92 16 L96 22 L62 44 Z" />
          <path d="M90 18 L97 16 L103 46 L96 47 Z" />
          <path d="M94 46 L112 46 L109 62 Q100 66 94 58 Z" />
          <Ruedas xs={[18, 41, 64]} y={66} r={4} hueco={h} />
        </>
      );
    case "grua":
      return (
        <>
          <rect x={6} y={44} width={72} height={16} rx={3} />
          <path d="M78 30 L96 30 L104 44 L104 60 L78 60 Z" />
          <rect x={83} y={34} width={10} height={9} rx={1} fill={h} />
          <path d="M20 42 L26 36 L104 8 L107 13 L30 44 Z" />
          <rect x={103} y={10} width={3} height={22} />
          <Ruedas xs={[20, 40, 90]} y={64} r={8} hueco={h} />
        </>
      );
    case "bus":
      return (
        <>
          <path d="M6 22 Q6 16 12 16 L104 16 Q114 16 114 28 L114 60 L6 60 Z" />
          {[14, 34, 54, 74].map((x) => (
            <rect key={x} x={x} y={24} width={14} height={12} rx={2} fill={h} />
          ))}
          <rect x={94} y={24} width={14} height={16} rx={2} fill={h} />
          <Ruedas xs={[26, 92]} y={62} r={9} hueco={h} />
        </>
      );
    case "pickup":
      return (
        <>
          <path d="M6 44 L52 44 L52 28 Q52 22 58 22 L80 22 L94 40 L112 44 L114 58 L6 58 Z" />
          <path d="M60 28 L78 28 L88 40 L60 40 Z" fill={h} />
          <Ruedas xs={[28, 92]} y={60} r={9} hueco={h} />
        </>
      );
    case "compactadora":
      return (
        <>
          <circle cx={88} cy={54} r={20} />
          <rect x={82} y={48} width={12} height={12} rx={6} fill={h} />
          <rect x={10} y={36} width={74} height={14} rx={3} />
          <rect x={58} y={14} width={22} height={4} rx={1} />
          <rect x={62} y={18} width={3} height={18} />
          <rect x={74} y={18} width={3} height={18} />
          <Ruedas xs={[26]} y={60} r={14} hueco={h} />
        </>
      );
    case "montacargas":
      return (
        <>
          <rect x={22} y={36} width={52} height={20} rx={4} />
          <path d="M34 36 L34 14 L62 14 L68 36 Z" />
          <path d="M38 18 L60 18 L64 34 L38 34 Z" fill={h} />
          <rect x={80} y={8} width={5} height={54} />
          <rect x={85} y={56} width={28} height={5} />
          <rect x={74} y={44} width={8} height={6} />
          <Ruedas xs={[36, 66]} y={62} r={10} hueco={h} />
        </>
      );
    case "mezcladora":
      return (
        <>
          <path d="M6 50 L60 50 L60 58 L6 58 Z" />
          <path d="M8 48 L20 20 Q46 8 66 26 L58 48 Z" />
          <path d="M20 24 L54 38" stroke={h} strokeWidth={3} />
          <path d="M66 28 L92 28 L102 44 L112 46 L112 58 L62 58 Z" />
          <rect x={72} y={32} width={14} height={11} rx={2} fill={h} />
          <Ruedas xs={[22, 46, 96]} y={62} r={8} hueco={h} />
        </>
      );
    case "tractor":
      return (
        <>
          <path d="M22 34 L60 34 L60 14 L84 14 L86 34 L104 38 L106 54 L22 54 Z" />
          <rect x={65} y={18} width={15} height={14} rx={2} fill={h} />
          <rect x={30} y={22} width={4} height={12} />
          <circle cx={82} cy={56} r={18} />
          <circle cx={82} cy={56} r={7} fill={h} />
          <Ruedas xs={[30]} y={62} r={10} hueco={h} />
        </>
      );
    case "cuadra":
      return (
        <>
          <path d="M24 40 L42 30 L72 30 L96 40 L96 50 L24 50 Z" />
          <rect x={44} y={22} width={22} height={8} rx={4} />
          <path d="M78 30 L84 18 L94 18" stroke={c} strokeWidth={4} fill="none" />
          <Ruedas xs={[30, 90]} y={56} r={14} hueco={h} />
        </>
      );
    case "camion":
    default:
      return (
        <>
          <rect x={6} y={18} width={70} height={38} rx={3} />
          <path d="M78 28 L98 28 L110 42 L112 56 L78 56 Z" />
          <path d="M84 32 L96 32 L104 42 L84 42 Z" fill={h} />
          <Ruedas xs={[24, 46, 96]} y={60} r={9} hueco={h} />
        </>
      );
  }
}
