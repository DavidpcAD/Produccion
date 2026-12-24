// NOT-IN-DS: tarjeta con título de las secciones de la ficha del equipo.
import type { ReactNode } from "react";

export function Seccion({ titulo, subtitulo, children, id }: { titulo: string; subtitulo?: string; children: ReactNode; id?: string }) {
  return (
    <div
      id={id}
      style={{ background: "var(--ds-surface)", borderRadius: "var(--ds-radius-lg)", boxShadow: "var(--ds-shadow-01)", padding: "var(--ds-space-5)", scrollMarginTop: 90 }}
    >
      <div style={{ fontWeight: "var(--ds-font-weight-semibold)" }}>{titulo}</div>
      {subtitulo && <div style={{ color: "var(--ds-color-gray-400)", fontSize: "var(--ds-font-size-body-sm)", marginBottom: "var(--ds-space-3)" }}>{subtitulo}</div>}
      {!subtitulo && <div style={{ marginBottom: "var(--ds-space-3)" }} />}
      {children}
    </div>
  );
}
