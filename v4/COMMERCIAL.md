# Growth Code Admin — Gestión comercial

## Alcance
Esta iteración añade un catálogo de planes versionados, licencias
por espacio de trabajo y métricas de ingresos mensuales contratados.
No contiene precios comerciales aprobados: la demo usa ejemplos
sintéticos, no realiza cobros, no emite facturas ni consulta bancos.

### Reglas
- Solo el personal activo con rol `platform_admin` puede publicar,
  asignar o consultar datos comerciales. Los miembros del cliente y
  `platform_support` no reciben esos permisos.
- Cada publicación crea una revisión inmutable. Un contrato referencia
  una revisión específica; publicar otra no altera el contrato.
- Importes en unidades menores enteras (centavos), ARS o USD.
  Precio negociado opcional: si no se informa, se usa el precio del plan.
  Costo estimado opcional: desconocido no significa cero.
- Estados comerciales: borrador, activo, pausado, cancelado. Activar
  configura el cupo y los módulos del plan en la misma transacción y
  registra auditoría. Si el cupo es inferior a los miembros activos,
  todo el cambio se rechaza. Mientras está activa, la licencia impide
  que se sobrescriban sus módulos o cupo por otra ruta de configuración.
- Pausar/cancelar excluye el contrato del MRR, pero no suspende acceso
  automáticamente. Esa política de cobro/suspensión queda pendiente.
- MRR = suma de precios mensuales de contratos activos por moneda;
  no es cobro efectivo, revenue reconocido, ni ingreso contable.
  Margen estimado = MRR menos costo estimado mensual, solo si todos
  los contratos activos de la moneda tienen estimación. No incluye
  impuestos, comisiones, costos generales u otros gastos no declarados.
- El tablero retorna empresas, ocupación agregada, plan, versión,
  estado y datos comerciales. Nunca retorna miembros, contactos,
  oportunidades o información operativa de clientes.

### RPC
- `gc_publish_commercial_plan(...)`: versión 0 para alta, revisión
  actual para publicar siguiente. Devuelve HTTP 409 si quedó obsoleta.
- `gc_set_workspace_license(...)`: versión de licencia 0 para alta,
  y versión de workspace actual. Requiere revisión de plan explícita.
- `gc_platform_commercial_overview()`: resumen consistente en una
  sola sentencia; totales por moneda, en centavos como texto decimal
  exacto para evitar pérdida de precisión en agregados.

### Interfaz y alcance pendiente
`preview/commercial.html` es una demo local independiente, con datos
y almacenamiento sintéticos, accesible también desde la consola de
empresas. Permite probar plan, revisión, asignación, estados, cupos,
precio, costo, MRR y margen. No está conectada a los RPC ni sincroniza
los espacios creados en la otra demo local. Los reportes de negocio
de los clientes siguen en su futura capa de permisos personalizados.

Siguientes iteraciones: conectar al backend con autenticación real,
definir precios y reglas de suscripción, listar perfiles/cupos reales,
servicio de facturación y pagos con aprobación expresa, dashboard de
cliente configurable, indicadores de churn y rentabilidad histórica.

Pruebas: Node y sintaxis locales; Supabase Auth, RLS, RPC, rechazo de
downgrade y rollback, separación de monedas, auditoría y navegador en
CI descartable. Rollback: revertir esta rama y descartar el entorno
de pruebas. No aplicar a producción ni ejecutar cobros.
