// Mantenimiento usa el catálogo único de íconos de la app (components/ds/Icon/Icon.tsx).
// Este archivo solo lo reexporta, para que los imports del módulo sigan igual.
// Un ícono nuevo o corregido va allá, no acá.
export { Icon } from "@/components/ds/Icon/Icon";
export type { IconName, IconSize, IconProps } from "@/components/ds/Icon/Icon";
