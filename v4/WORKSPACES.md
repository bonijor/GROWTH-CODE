# Growth Code — configuración multiempresa

## Alcance de esta iteración
Growth Code opera dos contextos separados. La consola central administra
configuración de clientes, mientras cada empresa conserva su propio entorno
CRM y sus miembros. La administración de plataforma no hereda permisos de
un cliente, ni puede consultar sus oportunidades, contactos o mensajes por
el mero hecho de operar la consola.

### Modelo y API
La migración `20270101000100_workspaces.sql` crea:
- Personal de plataforma privado: `platform_admin` (alta y edición) y
  `platform_support` (consulta de configuración). Asignación por operador
  de infraestructura de confianza; nunca por el cliente ni por metadatos.
- Configuración por empresa: nombre comercial (en tenants), rubro,
  color, cupo previsto, módulos habilitados y versión.
- Historial privado de configuración antes/después, actor y fecha,
  escrito en la misma transacción que cada alta/edición.
- RPC `gc_platform_workspaces()` y `gc_platform_save_workspace(...)`
  con Auth real, rechazo de identidad anónima/inactiva, autorización de
  plataforma y control de versión. No reciben identidad ni rol del cuerpo.
- Consulta RLS de `gc_workspace_settings` únicamente para miembros
  activos del cliente. El personal central sin membresía no recibe acceso
  a la vista del cliente. No se conceden permisos nuevos a `gc_api`.

Los RPC deben usarse con sesión autenticada del usuario, nunca con un
service-role en navegador. Las empresas nuevas no reciben automáticamente
una membresía; el flujo de invitaciones y provisión del primer propietario
requiere una siguiente iteración. El catálogo central solo lista espacios
con configuración; migrar clientes preexistentes exige un backfill explícito.

### Diseño propuesto
Plantillas para comercio, servicios, oficios, profesionales y otros.
Los módulos son independientes: CRM, tareas, cotizaciones, agenda, bandeja,
marketing y reportes. El prototipo `preview/workspaces.html` permite crear
y personalizar empresas sintéticas, comparar la vista por perfil y modificar
facultades de presentación dentro de límites predefinidos. Usa localStorage
con clave separada; no se vincula a la demo pública ni a los RPC.

La política real sigue siendo la de los cuatro roles existentes. No hay
enforcement aún de módulos, cupos, branding ni permisos personalizados en
las rutas del CRM. La configuración visual de facultades no se persiste
en Supabase todavía. Los reportes y tareas son ejemplos, no métricas ni
acciones reales. Deben implementarse capacidades en servidor por empresa,
invitaciones con control de cupos transaccional y reportes con alcance explícito.
Se deberá revisar un control de soporte temporal con consentimiento antes
de permitir acceso a datos de clientes. No se dispone ahora de esa capacidad.

### Pruebas y rollback
La rama ejecuta la batería completa anterior más pruebas SQL de plataforma,
RPC con Auth real y un smoke test de navegador. No aplicar la migración
a producción. Descartar el entorno Supabase de CI revierte toda prueba.
La reversión de código se realiza en la rama aislada; la demo de raíz no cambia.
