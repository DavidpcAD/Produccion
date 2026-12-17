/* ============================================================================
   Compras — el código de la actividad (taskNo) pasa de 15 a 20 caracteres.

   "Job Task No." es Code[20] en Business Central y acá se guardaba en
   nvarchar(15). Con un código más largo la solicitud no se podía guardar NUNCA:
   SQL Server rechaza el parámetro (error 8016) y la pantalla decía "No se pudo
   consultar la base de datos".

   Caso real (15 dic 2026): subcontrato contra PD-AD-LOC, actividad
   "MANTENIMIENTO GENERA" (20 caracteres; el nombre quedó escrito en el campo del
   código). Todo lo guardado hasta hoy tenía 8 o menos, por eso no había salido.

   Solo ensancha: no cambia ningún dato, no hay índices sobre la columna y las
   vistas vw_* de compras no la exponen. El mismo cambio va en el código de las DOS
   apps que escriben acá (Produccion y OrdenesCompra): con el parámetro en 15 sigue
   fallando aunque la columna sea de 20, y al revés también.

   Idempotente. En PRO se aplica sola al arrancar (lib/migraciones.ts);
   en SBX: node scripts/aplicar-sql.mjs migrations/2026-12-16_tarea_bc_20_caracteres.sql --confirm
   DESHACER (solo si no hay códigos de más de 15): los mismos ALTER con nvarchar(15).
   ============================================================================ */
-- COL_LENGTH va en bytes: nvarchar(20) = 40.
IF COL_LENGTH('dbo.PedidoCompra', 'taskNo') BETWEEN 1 AND 39
  ALTER TABLE dbo.PedidoCompra ALTER COLUMN taskNo NVARCHAR(20) NULL;
GO
IF COL_LENGTH('dbo.PedidoCompraDet', 'taskNo') BETWEEN 1 AND 39
  ALTER TABLE dbo.PedidoCompraDet ALTER COLUMN taskNo NVARCHAR(20) NULL;
GO
IF COL_LENGTH('dbo.OrdenCompraDet', 'taskNo') BETWEEN 1 AND 39
  ALTER TABLE dbo.OrdenCompraDet ALTER COLUMN taskNo NVARCHAR(20) NULL;
GO
IF COL_LENGTH('dbo.RecepcionCompraDet', 'taskNo') BETWEEN 1 AND 39
  ALTER TABLE dbo.RecepcionCompraDet ALTER COLUMN taskNo NVARCHAR(20) NULL;
GO
