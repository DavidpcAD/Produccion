/* ============================================================================
   Mantenimiento — N.º de MÁQUINA de Business Central por equipo.

   Agrega mant.Equipos.maquinaBcNo (NVARCHAR(20)): el N.º de la máquina en la
   tabla GomEqp Machine de Goom Parque Maquinaria (MAQ00023…). Los equipos de
   Mantenimiento tienen códigos propios (BOMBA-01, BUS-01) y hasta ahora no había
   cómo saber cuál es cuál en BC. Con esto la app trae de BC el historial de
   repuestos y costos de la máquina (movimientos de proyecto con N.º de máquina,
   AdelanteAPI 1.2.41.0).

   Una máquina de BC es de UN solo equipo: índice único filtrado (varios equipos
   pueden quedar sin máquina).

   Solo agrega una columna NULL y su índice; idempotente.
   ============================================================================ */
SET NOCOUNT ON;
GO

IF COL_LENGTH('mant.Equipos', 'maquinaBcNo') IS NULL
ALTER TABLE mant.Equipos ADD maquinaBcNo NVARCHAR(20) NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_Equipos_maquinaBcNo' AND object_id = OBJECT_ID('mant.Equipos'))
CREATE UNIQUE INDEX UX_Equipos_maquinaBcNo ON mant.Equipos (maquinaBcNo) WHERE maquinaBcNo IS NOT NULL;
GO
