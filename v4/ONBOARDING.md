# Growth Code — alta y perfiles (paso 6, iteración 1)

## Implementado en código
- Alta de empresa configurada por plataforma (RPC existente) y primera
  invitación de propietario. Solo un administrador de plataforma activo
  puede emitir el alta inicial; no puede aceptar el alta de propietario
  con una identidad de personal de plataforma. Una vez que hay un admin
  registrado, la plataforma no puede invitar otro; únicamente un admin
  activo del cliente puede emitir invitaciones de su empresa.
- Invitaciones de 48 horas, de un uso, asociadas al email confirmado del
  usuario de Auth. Se devuelve el token una vez y se guarda solo SHA-256.
  Reemitir invalida la anterior pendiente; se revalida al emisor al aceptar.
  No hay envío de email ni pantalla de aceptación conectada aún.
- Tope de membresías activas por empresa configurada: el trigger escribe
  y bloquea la fila de configuración antes de admitir/reactivar. No se
  reduce el cupo por debajo de ocupación. Las invitaciones pendientes no
  reservan cupos. La primera aceptación válida gana la última plaza.
  Los tenants legados sin configuración conservan su política previa.
- Perfiles con restricciones CRM de lectura/escritura por rol (versiones
  y registro de cambios). Administración central o propietario activo
  pueden configurar supervisor, asesor y administrativo; nunca ampliar
  permisos del rol base. No se altera el rol admin, ni propiedad de datos.
  CRM deshabilitado bloquea contactos y oportunidades, incluidas
  solicitudes ARM. La API comprueba las restricciones dentro de la
  transacción y revalida al solicitante al aprobar una operación.
  PostgREST mantiene su aislamiento de propietarios y tenant más
  políticas restrictivas de CRM; evalúa los permisos al inicio de la
  sentencia. La interfaz todavía no realiza llamadas a los RPC.
- Prototipo guiado de tres pasos: identidad/cupo, módulos, facultades.
  Email de propietario solo para previsualizar, no se persiste ni envía.
  Las facultades de tareas, usuarios y reportes siguen siendo simuladas.

## Contratos nuevos
- `gc_issue_workspace_invitation(p_tenant,p_email,p_role)` devuelve id,
  token (secreto, no registrar) y caducidad. No compartir tokens en logs.
- `gc_accept_workspace_invitation(p_token)` devuelve tenant y rol.
  El usuario debe estar autenticado, no anónimo y con email confirmado.
  Devuelve error si no hay plaza, si la invitación expiró/fue usada o si
  el emisor perdió autoridad. No reactiva miembros existentes.
- `gc_set_workspace_profile(p_tenant,p_role,p_read,p_write,p_version)`:
  versión 0 para crear, versión actual para actualizar. HTTP 409 (PT409) si
  versión obsoleta; volver a leer en futura interfaz de configuración.
- `gc_my_crm_permission(p_tenant,p_write)`: devuelve solo la facultad
  del usuario actual; no permite consultar identidad o permisos ajenos.

Las migraciones aplican solo en CI Supabase descartable. No hay acciones
sobre el entorno de producción. Para completar el producto quedan la
pantalla de aceptación y el envío seguro, revocación/recuperación de
propietario, API de listado de perfiles y cupos ocupados para el panel,
conexión de interfaz, permisos de tareas/reportes, dashboards individuales,
planes/licencias/facturación e indicadores de rentabilidad. No se cobra
ni se generan suscripciones reales. Pruebas locales Node y sintaxis;
pruebas Auth/PostgREST, HTTP, concurrencia y navegador se ejecutan en CI.
Rollback: descartar el entorno de pruebas o revertir los commits de
esta rama; no ejecutar migraciones inversas contra datos reales.
