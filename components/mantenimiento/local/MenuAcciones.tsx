"use client";

// Menú "⋯" para las acciones secundarias de una fila. Se dibuja en un portal con
// position:fixed porque la tabla tiene overflow:hidden y un desplegable normal
// quedaría recortado. Se cierra con Escape, clic afuera, scroll o resize, y el
// foco vuelve al botón.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/mantenimiento/ds/Button/Button";
import "./MenuAcciones.css";

export interface AccionMenu {
  label: string;
  onClick: () => void;
}

export function MenuAcciones({ acciones, ariaLabel = "Más acciones" }: { acciones: AccionMenu[]; ariaLabel?: string }) {
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const ancla = useRef<HTMLSpanElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const cerrar = useCallback((devolverFoco: boolean) => {
    setPos(null);
    if (devolverFoco) ancla.current?.querySelector("button")?.focus();
  }, []);

  function abrir() {
    const r = ancla.current?.getBoundingClientRect();
    if (!r) return;
    setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
  }

  useEffect(() => {
    if (!pos) return;
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const fuera = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !ancla.current?.contains(t)) cerrar(false);
    };
    const tecla = (e: KeyboardEvent) => {
      if (e.key === "Escape") cerrar(true);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    const soltar = () => cerrar(false);
    document.addEventListener("mousedown", fuera);
    document.addEventListener("keydown", tecla);
    window.addEventListener("scroll", soltar, true);
    window.addEventListener("resize", soltar);
    return () => {
      document.removeEventListener("mousedown", fuera);
      document.removeEventListener("keydown", tecla);
      window.removeEventListener("scroll", soltar, true);
      window.removeEventListener("resize", soltar);
    };
  }, [pos, cerrar]);

  return (
    <>
      <span ref={ancla} style={{ display: "inline-flex" }}>
        <Button ariaLabel={ariaLabel} layout="icon" size="sm" color="white" icon="options" onClick={() => (pos ? cerrar(false) : abrir())} />
      </span>
      {pos &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            aria-label={ariaLabel}
            style={{
              position: "fixed",
              top: pos.top,
              right: pos.right,
              zIndex: 1000,
              minWidth: 200,
              background: "var(--ds-color-white)",
              borderRadius: "var(--ds-radius-md)",
              boxShadow: "var(--ds-shadow-02)",
              padding: "var(--ds-space-1)",
              display: "flex",
              flexDirection: "column",
            }}
          >
            {acciones.map((a) => (
              <button
                key={a.label}
                type="button"
                role="menuitem"
                className="mnt-menu-accion"
                onClick={() => {
                  cerrar(false);
                  a.onClick();
                }}
              >
                {a.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
