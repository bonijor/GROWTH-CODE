# Mercado Pago Sandbox V4: Orders, Billing, OAuth y Webhooks

Aplicaciones registradas en el portal: Growth Code Billing (Suscripciones) y
Growth Code Connect (Checkout Pro, API Orders). Ambas en pestaña Prueba.
La API Preferences de la base anterior se mantiene exclusivamente como fixture
histórico; el nuevo backend Connect usa Orders. No copiar credenciales al
repositorio, chat o logs; no registrar cuentas personales como vendedores de QA.

## Alcance implementado
- Backend opt-in separado `node v4/server/mp-sandbox-start.mjs`, loopback,
  Supabase local, sin integración con el proceso de producción. Solo escenarios
  sintéticos, comprador de prueba y vendedores explícitamente permitidos.
- Orders usa POST /v1/orders, manual, captura asíncrona, total decimal exacto,
  referencia e idempotencia UUID, sin comisión ni datos de tarjeta. Retorna URL
  del proveedor tras verificar id ORDTST, aplicación, vendedor, importe y moneda.
- Billing usa POST /preapproval status pending, precio contractual ARS, sin
  tarjeta, un acuerdo por empresa en este laboratorio. No confundir acuerdo
  autorizado con pago acreditado. No modifica la licencia, los cupos, el CRM,
  ni la tabla simulada. Pagos recurrentes se guardan por ID de proveedor en
  registro separado; todavía no se asignan a cada factura/periodo.
- OAuth: sesión permanente Supabase comprobada por servidor, admin del tenant
  comprobado por SQL, estado aleatorio con hash y expiración, un solo uso
  vinculado a usuario/empresa; PKCE S256, intercambio test_token=true,
  live_mode=false obligatorio, allowlist de vendedores, tokens cifrados AES-GCM
  con AAD, sin exposición al navegador. Renovación con bloqueo de fila;
  disconnect es local, no revoca consentimiento ante Mercado Pago. Estado
  y credenciales no se almacenan en tablas públicas.
- Webhooks: POST separado por aplicación, firma HMAC y timestamp, rechazo de
  eventos que no declaran modo prueba, consulta al proveedor con el token del
  receptor, validación de referencia/importe/moneda/aplicación, deduplicación
  transaccional de entregas y actualización cronológica. Suscripción y pago
  se guardan separados; un cobro sin vínculo verificable no se acredita.
- Un intento reservado antes de llamar al proveedor. Si falla la respuesta o
  el proceso cae tras un POST, no se crea otro ni se reintenta automáticamente;
  reconciliación manual de estado incierto antes de desbloquear. Es deliberado
  para evitar duplicar suscripciones; se requiere futura herramienta de rescate.
- SQL: rol dedicado nologin, RLS cerrada, funciones privadas y referencia
  compuesta intent/tenant/circuit. El login de servidor se aprovisiona
  separadamente con permiso de asumir solo ese rol. Nunca utilizar login
  postgres en un servicio real. Las tablas `payment_test_*` permanecen
  simulación; `mp_sandbox_*` guardan evidencia independiente.

## Configuración y límites
Las variables requeridas se enumeran en el script de inicio. Guardarlas en
secret manager de un entorno descartable, nunca en el repo. La conexión
de Auth/DB solo acepta localhost. No activar entorno productivo. La aplicación
Billing requiere evidencia de credencial sandbox: el script admite token
legacy TEST-; los nuevos APP_USR no prueban por sí mismos el modo de prueba.
La provisión segura de esos tokens queda pendiente; **no** sustituir por
credenciales productivas. Connect requiere OAuth con vendedores de prueba y
callback HTTPS estático finalizado, PKCE habilitado y secretos de webhook por
aplicación. No configurar URLs ficticias en el portal. Hace falta un entorno de
staging descartable y aprobado para callback y webhooks, con HTTPS, limitación
de tasa, colas, monitoreo y política de rotación/revocación; todavía no existe.
UI sigue desconectada; los endpoints HTTP son backend de laboratorio. La
validación estricta de IDs/atributos/respuesta debe contrastarse con respuestas
reales de sandbox antes de considerarlo una integración operativa.

## Fuentes
- https://www.mercadopago.com.ar/developers/es/docs/checkout-pro-orders/create-order
- https://www.mercadopago.com.ar/developers/es/reference/online-payments/checkout-pro/create-order/post
- https://www.mercadopago.com.ar/developers/es/docs/security/oauth/creation
- https://www.mercadopago.com.ar/developers/es/reference/authentication/oauth/_oauth_token/post
- https://www.mercadopago.com.ar/developers/es/docs/checkout-pro-orders/resources/notifications/webhooks
- https://www.mercadopago.com.ar/developers/es/docs/subscriptions/subscription-notifications
- https://www.mercadopago.com.ar/developers/es/reference/online-payments/subscriptions/get-preapproval/get

## Pruebas y rollback
Node: contratos, fixture de transporte, sesión HTTP, PKCE, replay, cifrado,
verificación de Orders, firmas y pago recurrente; 69 tests locales totales.
CI: Supabase local, pruebas SQL de permisos/rollback y prueba de store con
proveedor simulado (DB real, no API Mercado Pago). Smoke tests de UI anteriores.
Nunca se envían requests al proveedor desde CI ni se efectúa un pago real.
La creación de cuentas nuevas de QA fue rechazada por el portal; existen
cuentas de comprador/vendedor de prueba pero no se han usado sus credenciales.
Rollback: revertir commit en rama aislada y descartar stack local. Ningún
cambio a main, producción, credenciales productivas ni demo pública.

### Preparación de cuentas QA (iteración 3)
El portal de Mercado Pago genera el correo de cada comprador de prueba, y su
edición solo permite cambiar la etiqueta y sumar saldo ficticio. No cambiar
el correo de la cuenta principal. Usar exactamente el correo QA generado en
`GC_MP_TEST_BUYER_EMAIL`, sin incluirlo en Git. El vendedor de prueba existente
se reserva para Connect; no reutilizarlo como Billing sin verificar el
collector y aplicación correspondientes. La segunda cuenta de comercio
sigue pendiente. Ejecutar `node --env-file=/ruta/privada/mp-qa.env v4/core/mp-qa-preflight.mjs`
para comprobar configuración sin red ni credenciales. Un resultado favorable
no implica que estén habilitados los cobros o que el proveedor haya autenticado.
CI concede SET del rol sandbox únicamente a postgres del stack descartable,
no a usuarios de Supabase ni mediante migración; el stack se elimina al final.

### Iteración 4: cinco cobros sintéticos reproducibles
`node --test v4/core/mp-qa-scenarios.test.mjs` ejecuta cinco casos sin red.
La misma matriz usa el store de Supabase local en CI
(`v4/supabase/tests/mp-sandbox-integration.mjs`). Se inyecta un proveedor
ficticio a través del adaptador HTTP real; no usa credenciales ni servicios
externos. El receptor de Billing es independiente del vendedor A y B.

| Escenario QA | ARS | Circuito | Resultado esperado |
| --- | ---: | --- | --- |
| Producto | 100 | Comercio A | approved |
| Servicio | 250 | Comercio B | approved |
| Pack mensual | 500 | Billing | authorized; pago recurrente aprobado separado |
| Rechazo | 150 | Comercio B | failed / rejected_by_issuer |
| Doble solicitud | 100 | Comercio A | approved; un POST y una entrega |

Cada caso exige importe exacto y destinatario correcto; rechaza webhooks
cruzados y repeticiones. La licencia y el ledger de simulación no pasan
a activos/pagados por esta prueba. Los $500 no constituyen un plan comercial
definitivo. Verificación externa con cuentas y credenciales reales de
sandbox sigue pendiente; no confundir fixture con transacción Mercado Pago.
Fuente de estados: https://www.mercadopago.com.ar/developers/es/docs/checkout-pro-orders/payment-management/status/order-status


### Iteración 5: verificación portal y bloqueo de arranque
Billing se verificó en la pestaña Prueba tras reautenticación QR. El vendedor
que figura en su panel coincide con el vendedor de prueba previamente
reservado de forma provisional para Connect. No se asume que sean receptores
independientes. La identificación verificada de Billing se conserva fuera
de Git y se retira la asignación provisional Connect; falta verificar dos
vendedores independientes. No se ha copiado ni revelado el token privado.
El servicio de laboratorio ahora aplica el preflight de separación antes
de inicializar transporte: dos o más comercios distintos, exactamente un
receptor Billing, aplicaciones distintas, correo ficticio y sin solapamiento.
La prueba real requiere una base aislada, hosting HTTPS apto para uso
comercial, secretos alojados en un gestor y callback/webhook revisados.
No se habilita APP_USR por prefijo ni se introducen credenciales de producción.
El portal documenta que el flujo de suscripciones puede requerir las
credenciales de una cuenta de vendedor genuinamente ficticia; jamás utilizar
credenciales de producción de la cuenta titular.
