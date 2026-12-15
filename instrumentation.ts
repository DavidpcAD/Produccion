export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.APPLICATIONINSIGHTS_CONNECTION_STRING) {
    const { useAzureMonitor } = await import('@azure/monitor-opentelemetry');
    useAzureMonitor();
  }

  // Auto-aplicar migraciones pendientes SOLO en producción (en dev se aplican a
  // mano contra SBX). La app ya tiene acceso a la base, así que no hace falta
  // secret ni abrir el firewall a CI. Envuelto en try/catch: una migración que
  // falle NO debe tumbar el arranque de todo el app. Ver lib/migraciones.ts.
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NODE_ENV === 'production') {
    try {
      const { aplicarMigracionesPendientes } = await import('@/lib/migraciones');
      await aplicarMigracionesPendientes();
    } catch (err) {
      console.error('[migraciones] error al aplicar pendientes (se ignora para no tumbar el arranque):', err);
    }

    // Casas de las obras Postventa (PV-*) de BC → catálogo de H4, cada 30 minutos.
    // Solo en producción: en local el proceso apunta a SBX y al Sandbox de BC.
    // Ver lib/partidas/postventa-h4-auto.ts.
    try {
      const { iniciarPostventaH4Auto } = await import('@/lib/partidas/postventa-h4-auto');
      iniciarPostventaH4Auto();
    } catch (err) {
      console.error('[postventa-h4] no arrancó (se ignora para no tumbar el arranque):', err);
    }
  }
}
