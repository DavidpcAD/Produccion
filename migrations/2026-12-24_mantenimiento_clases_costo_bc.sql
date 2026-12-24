/* ============================================================================
   Mantenimiento — CLASES DE COSTO de los movimientos de Business Central.

   mant.ClasesCostoBc guarda las reglas con que la ficha del equipo clasifica lo
   que BC tiene cargado a la máquina (posesión, operador, combustible,
   mantenimiento, mejoras). Ver lib/mantenimiento/clases-costo.ts.

     alcance = 'movimiento'  clave = N.º de movimiento de proyecto (uno solo)
     alcance = 'codigo'      clave = cuenta, artículo o recurso; tipo = su tipo en BC
     alcance = 'categoria'   clave = categoría del artículo

   Las de código y categoría valen para TODAS las máquinas. Sin filas, la app
   clasifica con sus reglas de fábrica.

   Solo agrega una tabla; idempotente.
   ============================================================================ */
SET NOCOUNT ON;
GO

IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'ClasesCostoBc' AND schema_id = SCHEMA_ID('mant'))
CREATE TABLE mant.ClasesCostoBc (
    alcance        NVARCHAR(12)  NOT NULL,
    tipo           NVARCHAR(30)  NOT NULL CONSTRAINT DF_ClasesCostoBc_tipo DEFAULT N'',
    clave          NVARCHAR(50)  NOT NULL,
    clase          NVARCHAR(20)  NOT NULL,
    actualizadoPor NVARCHAR(150) NULL,
    actualizadoEn  DATETIME2     NOT NULL CONSTRAINT DF_ClasesCostoBc_actualizadoEn DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_ClasesCostoBc PRIMARY KEY (alcance, tipo, clave),
    CONSTRAINT CK_ClasesCostoBc_alcance CHECK (alcance IN (N'movimiento', N'codigo', N'categoria')),
    CONSTRAINT CK_ClasesCostoBc_clase CHECK (clase IN (N'posesion', N'operador', N'combustible', N'mantenimiento', N'mejora'))
);
GO
