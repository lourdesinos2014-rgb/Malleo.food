# Arquitectura de MALLEO FOOD

**Estado:** propuesta de base para la primera versión PWA. Las migraciones locales preparan el modelo y las operaciones transaccionales de Supabase/PostgreSQL; no están desplegadas ni validadas contra una instancia PostgreSQL en este entorno.

## Alcance y componentes

- **Cliente:** la aplicación objetivo será una PWA que consume Supabase por HTTPS. La PWA y su integración Supabase todavía no están implementadas en la app actual. El cliente no recibe secretos de servicio ni decide permisos.
- **Identidad:** Supabase Auth emite la identidad. `public.profiles` mantiene el perfil operativo asociado a `auth.users`.
- **Datos:** PostgreSQL 16 administrado por Supabase. RLS protege cada tabla y las funciones RPC realizan las escrituras de negocio dentro de una transacción.
- **Archivos y despliegue:** no se incorpora almacenamiento de archivos ni backend propio en esta fase. Configuración, secretos y despliegue quedan fuera de estas migraciones.
- **MALLEO IA:** todavía no implementado. Cuando se añada, será estrictamente de lectura, aplicará los sectores explícitos del usuario y no persistirá prompts, respuestas ni historial; la sesión y el contexto se descartarán al cerrarla. Su backend debe usar el JWT del usuario o una capa equivalente de autorización; una clave `service_role` sin aislamiento sectorial no es aceptable.

## Sectores y acceso

Sectores iniciales: Cocina, Limpieza, Mantenimiento, Lavandería, Administración y Enfermería. Un trabajador tiene un sector principal en `profiles.primary_sector_id` y puede tener sectores adicionales en `user_sector_assignments`. Para operaciones, el acceso requiere una asignación explícita a ese sector y que el sector esté activo. Desactivar un sector detiene nuevas operaciones; los registros históricos siguen siendo consultables por los miembros asignados y los lectores globales autorizados.

`user_permissions` otorga permisos individuales por clave. Los permisos se consultan en el backend y RLS, nunca se confían a la interfaz. Un trabajador puede leer los pedidos de los sectores que tiene asignados. Los responsables sectoriales operan únicamente sobre esos sectores. `orders.read_all`, con MFA/AAL2, amplía solo la lectura de pedidos y sus eventos relacionados; no concede alcance de escritura ni acceso global al inventario.

Solo un administrador autorizado puede administrar asignaciones y permisos. La RPC `admin_provision_profile` registra de forma auditada el perfil de una cuenta creada previamente por el backend con Supabase Auth Admin API, usando un `request_id` correlacionable con el evento del backend. La creación de credenciales sigue siendo externa y no atómica con PostgreSQL; el backend debe registrar el intento/resultado y compensar una cuenta Auth huérfana si el perfil falla. La clave `service_role` puede omitir RLS: permanece exclusivamente en backend confiable, nunca en la PWA. Las migraciones revocan sus escrituras directas en las tablas MALLEO; el flujo normal usa RPC autenticadas con el JWT del usuario. La administración requiere JWT con nivel `aal2` (MFA). Para el primer administrador, crear Auth, enrolar MFA y luego ejecutar un bootstrap controlado por propietario de base que inserte perfil/permisos y un evento `audit_log` de bootstrap en una transacción; ese procedimiento excepcional aún necesita un runbook operativo.

## Pedidos y entregas

`create_order` registra automáticamente encabezado, líneas, evento y auditoría en una única transacción. Una clave de idempotencia por usuario evita duplicados por reintentos. Los JSON de líneas admiten solo los campos definidos, hasta 100 líneas y 32 KiB, textos acotados y cantidades exactas de hasta tres decimales. Las líneas conservan cantidades y precios de ese momento. Crear pedidos no descuenta inventario.

`record_delivery` acepta cantidades parciales por línea y ubicación. Bloquea el pedido y las líneas, rechaza cantidades que superen el pendiente y descuenta solo productos inventariables efectivamente entregados. Las claves foráneas compuestas aseguran que la línea entregada pertenezca al pedido y que la ubicación sea del mismo sector. Cada entrega y movimiento queda asociado de forma única; repetir la misma clave y payload normalizado devuelve la entrega original incluso si el pedido ya se completó o canceló, sin volver a descontar; reutilizarla con otro payload falla. La operación condicional y los bloqueos impiden stock negativo bajo concurrencia. El pedido queda `partially_delivered` hasta completar todas sus líneas; el remanente sigue pendiente.

`cancel_order` registra actor, instante UTC y motivo de hasta 500 caracteres. Una cancelación puede cerrar el remanente de un pedido parcialmente entregado; no revierte ni modifica entregas reales ni repone stock. Los registros de cancelación son únicos por pedido. Para cancelar un pedido nuevo, el sector debe seguir activo; una repetición idéntica de una cancelación ya registrada solo devuelve el resultado previo.

`adjust_inventory` modifica existencias para recepciones, conteos o correcciones con motivo obligatorio, control de permiso y sector activo, bloqueo de fila, idempotencia y movimiento de ledger. Rechaza precisión mayor a tres decimales y no permite stock negativo.

## Inventario por ubicación

Los productos y ubicaciones pertenecen a un sector. `inventory_balances` lleva una fila por combinación ubicación/producto y cantidad no negativa. Claves foráneas compuestas impiden combinar sectores distintos. `inventory_movements` es el ledger append-only de entregas y ajustes; el saldo se actualiza en la misma transacción que el movimiento.

Las escrituras directas de tablas quedan revocadas a `anon`, `authenticated` y `service_role`; las escrituras operativas y cambios de permisos pasan por RPC auditadas. `service_role` conserva capacidad de omitir RLS en general, por lo que su clave solo reside en backend confiable y no se usa para las escrituras normales de la aplicación. El propietario/superusuario conserva capacidad de alterar permisos, disparadores o datos. Los triggers también bloquean `TRUNCATE` en entregas, ledger, eventos, cancelaciones y auditoría, pero no ofrecen inmutabilidad absoluta frente a propietarios/superusuarios. Se requiere exportación externa inmutable para preservar evidencia independiente.

## Auditoría, MFA y continuidad

`audit_log` registra actor, acción, entidad, sector, timestamp y detalles minimizados. Triggers bloquean `UPDATE`, `DELETE` y `TRUNCATE`; no hay política de inserción desde el cliente y se revocan escrituras directas de los roles de aplicación. Solo `audit.read`, con JWT `aal2`, permite leerla. Esto protege contra cambios por roles de aplicación, pero no es una garantía absoluta frente al propietario o superusuario, que pueden alterar esquema, permisos, disparadores o snapshots. Se requiere exportación independiente a almacenamiento WORM/externo.

MFA obligatorio para funciones administrativas mediante nivel AAL2. Además, habilitar MFA en Auth y bloquear accesos administrativos que no tengan `aal2` desde cualquier backend adicional.

Los backups deben cifrarse en tránsito y reposo, restringirse por privilegio, conservarse según política y someterse a pruebas de restauración periódicas en un entorno aislado. Las migraciones no crean ni verifican backups.

## Tablas principales

| Área | Tablas | Propósito |
| --- | --- | --- |
| Identidad | `sectors`, `profiles`, `user_sector_assignments`, `permission_catalog`, `user_permissions` | Sectores y autorizaciones individuales |
| Catálogo | `products`, `locations` | Productos/insumos y depósitos operativos |
| Pedidos | `orders`, `order_items`, `order_events`, `order_cancellations` | Registro, estado, eventos y bajas |
| Entregas | `deliveries`, `delivery_items` | Entregas completas o parciales idempotentes |
| Inventario | `inventory_balances`, `inventory_movements` | Saldos por ubicación y ledger append-only |
| Seguridad | `audit_log` | Rastro administrativo append-only |

## Funciones RPC

- `create_order(sector, huésped, ubicación de servicio, líneas, clave)`: inserta pedido y evento.
- `record_delivery(pedido, líneas con ubicación y cantidad, clave)`: materializa una entrega parcial o total y descuenta inventario elegible una sola vez.
- `cancel_order(pedido, motivo)`: cierra el remanente y guarda responsable/instante/motivo.
- `adjust_inventory(ubicación, producto, delta, motivo, clave)`: registra ajuste idempotente sin saldo negativo.
- `admin_provision_profile`, `admin_set_primary_sector`, `admin_assign_sector`, `admin_set_user_permission`, `admin_set_sector_active`: cambios de acceso/sector con permiso administrativo, AAL2 y auditoría.

## Pendientes antes de producción

1. Validar las tres migraciones contra PostgreSQL 16/Supabase local y probar rollback en una base descartable.
2. Ejecutar pruebas de integración concurrentes: idempotencia, dos entregas simultáneas, última unidad de stock, cancelación tras entrega parcial y aislamiento RLS por sector.
3. Completar el ciclo externo de Auth Admin API: creación de credenciales, invitación, recuperación y baja de Auth; correlacionar cada evento con `admin_provision_profile` mediante `request_id` y preparar el administrador inicial según el bootstrap documentado. El perfil de aplicación sí se provisiona mediante RPC auditada, pero falta una RPC auditada para desactivar/reactivar perfiles e invalidar sesiones.
4. Revisar las claves de permisos y la matriz sector/operación con responsables reales; configurar MFA obligatorio en el proyecto Supabase.
5. Añadir PWA (manifest, service worker, estrategia offline y política para datos en caché). No cachear datos sensibles ni tokens; vaciar memoria/local storage de MALLEO IA al cerrar sesión.
6. Definir privacidad/retención, minimización de `audit_log`, monitoreo, alertas, rotación de secretos, rate limits y respuesta ante incidentes.
7. Configurar backups cifrados y demostrar restauración con evidencia y RPO/RTO aprobados.
8. Añadir operaciones auditadas de administración de productos y ubicaciones. Hoy se pueden leer por RLS y ajustar saldos de productos/ubicaciones existentes, pero no hay RPC de alta, edición o retiro; no se deben crear mediante escrituras directas de service role.
9. Crear vistas/endpoints de reportes y aplicar `reports.read`; el permiso está catalogado pero actualmente no habilita un recurso.
10. Implementar MALLEO IA de solo lectura, limitada por sector y sin persistencia de conversaciones; `malleo_ai.read` está catalogado pero todavía no se usa.
11. Decidir tratamiento contable de precios/moneda y correcciones de movimientos. Las entregas históricas no se editan; una corrección debe ser un nuevo movimiento autorizado y auditado.
12. La inmutabilidad SQL no protege frente a superusuario/propietario; mantener exportación externa con retención inmutable.

## Validación realizada

Las pruebas estáticas del contrato de migraciones se encuentran en `supabase/tests/test_migration_contract.py`. En este entorno no se encontraron `psql`, `postgres`, Docker ni Podman; por eso no se ejecutaron las migraciones ni pruebas de integración contra PostgreSQL 16. Las pruebas estáticas no validan compilación SQL, ACL efectivos de Supabase, RLS real ni concurrencia. No se ejecutó ni se publicó ninguna migración.
