# Payments V4 — base de pruebas, no procesador activo

Dos circuitos independientes: **platform** (suscripciones y servicios de Growth Code)
y **merchant** (pedidos y servicios de cada negocio). No custodia, comisión,
facturación fiscal, pago real, cambio de licencia ni conexión con Mercado Pago.
Los registros de prueba se mantienen en tablas `payment_test_*` intransferibles a
un eventual libro real. No implementar producción reutilizando estos RPC.

## Persistencia, roles y contratos

- RPC autenticados, `security definer` con search_path vacío, RLS cerrada y sin
  acceso directo al libro. Platform admin solo puede operar su circuito, admin
  activo del comercio solo su empresa y circuito; support y otros roles no tienen
  acceso. Una persona con ambos roles debe elegir circuito explícitamente.
- `gc_payment_test_connect(tenant,connected,version)`: conexión ficticia,
  control de versión y auditoría; no almacena tokens. Desconectada no admite
  nuevas operaciones; la conciliación de las existentes continúa.
- `gc_payment_test_create(tenant,circuit,kind,reference,concept,amount_minor,billing_month,deal)`:
  suscripción toma monto ARS del contrato (borrador o activo) y fija revisión de
  licencia y plan; mes primer día; demás campos nulos. No duplicar período.
  Para servicios/pedidos el operador incluye referencia, concepto e importe en
  centavos positivos; sin mes. Un deal opcional debe ser de la misma empresa y
  CRM habilitado; no modifica la oportunidad ni representa cotización aceptada.
  Referencia repetida exacta retorna el mismo registro; cambio de datos devuelve
  conflicto. El bloqueo de workspace serializa creación y cambios de licencia.
- `gc_payment_test_simulate(tenant,circuit,id,version,status)`: pendiente ->
  aprobado/rechazado, aprobado -> devuelto; actualiza y audita atómicamente.
  Es una acción explícita de laboratorio, no un webhook de proveedor.
- `gc_payment_test_list(tenant,circuit)`: hasta 100 operaciones recientes, sin
  datos de otro circuito, sin credenciales; no es reporte contable.
- No hay activación/suspensión de licencias por simulación. No convierte USD:
  el contrato en USD no se usa para crear mensualidad ARS automáticamente.

## Contratos de API y camino hacia sandbox externo

`core/payments.mjs` genera *offline* ejemplos de preferencias Checkout Pro
(POST /checkout/preferences), suscripción pendiente (POST /preapproval, sin plan
compartido para conservar el precio del contrato), desafío PKCE y validación
de firmas de fixtures. No hace HTTP ni recibe credenciales; no es un adaptador
conectado. La coincidencia de un pago exige modo de prueba, referencia interna,
importe, moneda, receptor esperado y estado aprobado, pero no es conciliación
real ni deduplicación de eventos externos. La periodicidad de demo es mensual
manual; el proveedor recurrente necesitará un ID de preapproval independiente
de los pagos de cada ciclo y conciliación de cada período.

Fuentes oficiales:
- https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/overview
- https://www.mercadopago.com.ar/developers/es/docs/subscriptions/overview
- https://www.mercadopago.com.ar/developers/es/docs/security/oauth
- https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/payment-notifications
- https://www.mercadopago.com.ar/developers/es/docs/checkout-pro-preferences/integration-test/introduction

Para próxima iteración: dos aplicaciones Mercado Pago (facturación propia y
comercios) y cuentas de prueba compradora/vendedora argentinas. Confirmar que
el proveedor permite el flujo directo sin comisión. Guardar secretos solamente
en entorno autorizado de servidor, no en git ni chat. OAuth: consentir como
admin, estado un solo uso ligado a tenant/sesión, PKCE y caducidad, intercambio
y renovación server-side, cifrado de tokens y revocación; no implementar
conexión real hasta validar habilitación. Nunca confiar en redirect de checkout.
Webhook: verificar firma desde query/header conforme documentación de la
aplicación, consultar recurso con token del receptor correcto, verificar
identidad/importe/moneda/referencia, transacción atómica de eventos idempotentes,
reintentos, conciliación y devoluciones/contracargos. No activar licencia sin
pago aprobado y política de gracia acordada. Añadir pruebas sandbox reales
con credenciales de prueba y garantizar que ningún checkout real se habilite.

## UX y pruebas

`preview/payments.html` es una demo responsive independiente, sintética,
sin persistencia entre recargas; alterna los dos perfiles a efectos de
demostración. No es una pantalla autenticada ni está conectada a las nuevas
RPC. No afecta la demo pública. Los nombres y precios no son definitivos.
El smoke test comprueba creación/replay, estado, separación de circuitos y
empresas, bloqueo desconectado, restablecimiento y ancho móvil. Los tests Node
validan contratos offline. La suite SQL usa fixtures con rollback; CI arranca
Supabase local descartable y repite suites previas. Ver resultados concretos
en GitHub Actions; ninguna prueba llama a Mercado Pago externo.

Rollback: revertir la rama sin fusionar o descartar la base de pruebas. No
ejecutar migraciones en Supabase de producción ni activar cobros reales.
