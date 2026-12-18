import 'server-only';
import { logAudit } from '@/lib/audit';
import { traerTodasLasPostventasAH4 } from './postventa-h4';

/**
 * Corrida de fondo: cada 30 minutos pasa al catálogo de H4 las casas nuevas de las
 * obras Postventa (PV-*) de BC, y las que no tienen ninguna cuadrilla las pasa al
 * frente de las cuadrillas de postventa para que les salgan en el celular. Ver
 * lib/partidas/postventa-h4.ts.
 *
 * La arranca instrumentation.ts, SOLO en producción: en local el proceso apunta a
 * SBX y al Sandbox de BC, que tienen otras casas. Se apaga con
 * POSTVENTA_H4_AUTO=0 en la configuración del App Service.
 *
 * Corre dentro del mismo proceso de la app: si Azure la duerme por falta de uso,
 * espera a que alguien entre. Si hay más de una instancia, cada una corre la suya;
 * no duplica nada (dbo.Partida no admite el mismo código dos veces en un bloque y
 * cada corrida mira lo que ya está antes de escribir).
 */

const CADA_MS = 30 * 60 * 1000;
/** La primera, un rato después de arrancar: que la app termine de levantar y aplicar migraciones. */
const PRIMERA_MS = 3 * 60 * 1000;

const marca = globalThis as typeof globalThis & { __postventaH4Auto?: boolean };
let corriendo = false;

async function corrida() {
  if (corriendo) return;
  corriendo = true;
  try {
    const { resultados, errores } = await traerTodasLasPostventasAH4();
    const conCasas = resultados.filter((r) => r.casasNuevas.length > 0 || r.casasAsignadas.length > 0);
    for (const r of conCasas) {
      if (r.casasNuevas.length > 0) {
        console.log(`[postventa-h4] ${r.pv}: ${r.casasNuevas.length} casa(s) nueva(s) en H4: ${r.casasNuevas.join(', ')}`);
      }
      if (r.casasAsignadas.length > 0) {
        console.log(`[postventa-h4] ${r.pv}: ${r.casasAsignadas.length} casa(s) asignada(s) a ${r.cuadrillasPostventa.join(', ')}: ${r.casasAsignadas.join(', ')}`);
      }
    }
    for (const e of errores) console.error(`[postventa-h4] ${e}`);
    if (conCasas.length > 0) {
      await logAudit({
        idColAccion: null,
        permitirSinActor: true,
        accion: 'SINCRONIZAR_POSTVENTA_H4',
        entidad: 'Partida',
        idEntidad: 0,
        detalleNuevo: {
          origen: 'automatico',
          postventas: conCasas.map((r) => ({
            pv: r.pv,
            casas: r.casasNuevas,
            bloques: r.bloquesNuevos,
            asignadas: r.casasAsignadas,
            cuadrillas: r.cuadrillasPostventa,
          })),
        },
      });
    }
  } catch (err) {
    console.error('[postventa-h4] la corrida falló (se reintenta en la próxima):', err);
  } finally {
    corriendo = false;
  }
}

export function iniciarPostventaH4Auto() {
  if (process.env.POSTVENTA_H4_AUTO === '0') {
    console.log('[postventa-h4] apagado (POSTVENTA_H4_AUTO=0)');
    return;
  }
  if (marca.__postventaH4Auto) return;
  marca.__postventaH4Auto = true;
  setTimeout(() => {
    void corrida();
    setInterval(() => void corrida(), CADA_MS).unref();
  }, PRIMERA_MS).unref();
  console.log('[postventa-h4] casas de las PV → H4 cada 30 min');
}
