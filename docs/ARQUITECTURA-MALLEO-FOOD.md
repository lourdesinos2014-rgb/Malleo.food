# Arquitectura de MALLEO FOOD

**Estado local:** PWA conectada mediante Supabase JS a Auth, PostgREST, RPC y Edge Functions. No se ha configurado un proyecto Supabase, no hay credenciales y no se ejecutaron migraciones ni despliegues. La UI solo muestra datos recibidos del backend; no hay modo de datos de demostración activo.

## Componentes y archivos

- `index.html`, `app.mjs`, `styles.css`, `manifest.webmanifest`, `sw.js`: PWA responsive accesible desde móvil, tableta y PC. El service worker cachea el shell estático del mismo origen; nunca cachea peticiones a REST, Auth ni Functions.
- `config.js.example`: plantilla para la URL y la clave publicable de Supabase. La aplicación se detiene y explica la configuración cuando `config.js` no existe o conserva los valores de ejemplo. `config.js` está excluido por `.gitignore`.
- `supabase/migrations/20261216000100_core_schema.sql` a `20261216000300_rpc_functions.sql`: esquema, RLS y operaciones originales auditadas.
- `supabase/migrations/20261216000400_admin_resources.sql`: permiso sectorial `catalog.manage`, lectura administrativa de registros de catálogo inactivos, RPC de alta/edición auditada de productos y ubicaciones, registro correlacionado de invitaciones Auth y activación/desactivación de perfiles.
- `supabase/migrations/20261216000500_shared_catalog.sql`: catálogo maestro común (`catalog_items`) y ejemplares sectoriales (`products`) con asignación explícita, sin cambiar los ids sectoriales usados en pedidos e inventario. Compartir, habilitar y deshabilitar un producto por sector exige `catalog.manage`, MFA, sector activo y asignaciones explícitas; editar atributos maestros sincroniza los ejemplares y exige alcance sobre todos los sectores donde se comparte o `users.manage`.
- `supabase/functions/admin-users/index.ts`: valida JWT, perfil activo, `users.manage`, AAL2 y `permissions.manage` cuando corresponde. Usa `service_role` exclusivamente para Auth Admin API; el perfil y los permisos se crean mediante RPC con el JWT del administrador. Ante error, intenta eliminar la cuenta Auth y deja evento correlacionable. Si la compensación falla, la cuenta puede requerir intervención manual.
- `supabase/functions/malleo-ai/index.ts`: requiere JWT, perfil activo y `malleo_ai.read`; consulta datos mediante el mismo JWT para que RLS aplique sectores. El contexto excluye huésped, ubicación de servicio y notas. No tiene herramientas ni mutaciones. Envía pregunta y contexto a Gemini solo si `MALLEO_AI_EXTERNAL_DATA_APPROVED=true`; usa `store:false` y no conserva turnos en la aplicación. La evaluación legal/contractual de transferencia externa sigue siendo requisito previo.
- `legacy-demo/`: copias exactas de los cinco archivos de la interfaz original, preservadas antes de reemplazar la pantalla activa.

## Seguridad y comportamiento

- Sectores iniciales: Cocina, Limpieza, Mantenimiento, Lavandería, Administración y Enfermería. Lecturas históricas y operaciones están aisladas por RLS; las operaciones nuevas requieren sector activo y asignación explícita.
- Cada permiso sigue siendo individual. La visibilidad de botones no sustituye las comprobaciones servidoras de RPC/RLS/Edge Function.
- Un producto compartido conserva una fila por sector para que pedidos, inventario y disponibilidad sigan aislados; sus datos maestros se comparten y sincronizan, mientras que `products.active` limita su disponibilidad en cada sector.
- Crear un pedido llama `create_order` y no toca saldos. El formulario mantiene una clave de idempotencia mientras sigue abierto, incluso si una respuesta de red se pierde y se reintenta. El servidor valida payload, permiso y cantidades.
- Entregar llama `record_delivery`; admite cantidades parciales y ubicación por línea. El servidor bloquea el pedido/sus líneas, verifica remanentes y stock, escribe ledger y saldo dentro de la transacción y evita repetir un descuento con igual clave/payload.
- Cancelar llama `cancel_order`; registra motivo, actor y evento. Solo cierra remanentes y no edita entregas anteriores.
- Ajustar inventario llama `adjust_inventory`; conserva una clave de petición durante reintentos del mismo formulario, requiere motivo y no permite saldos negativos.
- Las operaciones administrativas que exponen las migraciones requieren AAL2 y quedan auditadas. La administración de catálogo comprueba además `catalog.manage` y pertenencia explícita al sector.
- El lector de auditoría requiere el permiso individual `audit.read` y AAL2; los eventos se consultan desde `audit_log` con RLS.
- Desactivar un perfil marca `profiles.active=false`; RLS y RPC rechazan sus operaciones inmediatamente. El JWT de Auth puede seguir válido hasta expirar/refrescarse; la función de sesión no ejecuta un `ban` de Auth ni invalida globalmente tokens.
- Supabase JS conserva la sesión Auth en el almacenamiento local del navegador (`persistSession=true`) para permitir recargas. El service worker no cachea tokens ni respuestas privadas; en dispositivos compartidos se debe cerrar sesión y configurar encabezados CSP/HTTPS en el hosting.
- La clave `service_role` puede omitir RLS. Debe residir solo en el backend confiable. La función Auth usa la clave únicamente para crear, invitar o compensar cuentas de Auth; no se hacen escrituras normales de datos con ella. El propietario/superusuario de PostgreSQL aún puede cambiar permisos/triggers, por lo que la auditoría exige exportación externa inmutable/WORM.
- La conversación de MALLEO IA vive solo en memoria de la pestaña y se borra al cerrar sesión. El proveedor externo es un tercero: `store:false` solicita el modo stateless del proveedor, pero no reemplaza la revisión de sus términos, retención, ubicación ni privacidad. La opción de transferencia permanece apagada por defecto.

## Configurar Supabase local

1. Instalar Supabase CLI y Docker Desktop, crear un proyecto local de desarrollo y verificar que la versión de PostgreSQL sea 16.
2. Aplicar las cinco migraciones en orden; probarlas primero en una base descartable. Las migraciones actuales no se ejecutan desde la aplicación.
3. Crear Auth settings: SMTP operativo para invitaciones/recuperación, TOTP habilitado, redirect URLs correctas y políticas de contraseña adecuadas.
4. Inicializar la primera cuenta administradora mediante la funcion privada de un solo uso `private.bootstrap_first_admin`; el procedimiento se detalla al final de este documento.
5. Configurar los secretos de Edge Functions a partir de `supabase/functions/env.example`. Mantener `SUPABASE_SERVICE_ROLE_KEY` y `GEMINI_API_KEY` exclusivamente como secretos del entorno de Functions. El modelo se puede cambiar; cuotas, acceso gratuito y disponibilidad dependen del proyecto/proveedor y deben verificarse antes de habilitarlo.
6. Revisar y fijar los orígenes `APP_ALLOWED_ORIGINS`; aplicar límites de invocación/rate limit en el gateway de Functions; configurar el proveedor con la política aprobada.
7. Revisar condiciones actuales de Gemini y aprobar expresamente los tipos de datos autorizados antes de cambiar `MALLEO_AI_EXTERNAL_DATA_APPROVED` a `true`. La aplicación quita datos personales directos del contexto, pero aún transmite información operativa de pedidos, productos y existencias.
8. Copiar `config.js.example` a `config.js`, completar URL/anon key, permitir `http://localhost:8000` en Auth y ejecutar `python -m http.server 8000`.

El acceso inicial puede crearse por invitación desde la pantalla Admin; el administrador invitante requiere perfil activo, `users.manage` y AAL2. Para asignar permisos iniciales debe tener también `permissions.manage`. Los permisos y perfiles se escriben mediante RPC auditadas.

## Estado de implementación y límites

Implementado en el cliente/backend local: login, logout, recuperación/actualización de clave, carga de perfil/sectores/permisos; panel de pedidos; formulario de pedido con varias líneas; entregas parciales; cancelación del remanente; inventario, lectura de movimientos y ajustes; consulta de productos; administración de invitaciones, asignaciones, sector principal/estado, permisos, perfil activo, catálogo y ubicaciones; reportes agregados básicos; lectura de auditoría; interfaz chat MALLEO IA; shell PWA.

No está habilitado todavía: proveedor IA externo (aprobación/credencial); configuración real de Supabase/Auth/SMTP/MFA; invalidez inmediata de sesión Auth al desactivar perfil; vistas/reportes exportables con filtros temporales; ajustes/reversiones tipadas para errores de inventario más allá de un nuevo ajuste autorizado; configuración general; sincronización offline/escrituras offline; políticas aprobadas de retención, monitorización y backup. La PWA solo opera conectada: offline se muestra el shell, no se almacenan datos para sincronizar después.

## Validaciones y pendientes de producción

- `python -B -m unittest discover -s supabase/tests -v`: pruebas estáticas del contrato SQL y de integración de cliente; no ejecuta PostgreSQL.
- Sintaxis JS puede verificarse con Node.js; los módulos Edge requieren Deno/Supabase CLI.
- Antes de producción: aplicar y revertir las cinco migraciones en PostgreSQL 16 local; ejecutar pruebas RLS con varios usuarios/sectores y AAL1/AAL2; probar simultaneidad en última unidad, entregas repetidas/perdida de respuesta, cancelación parcial, ajustes concurrentes y baja de usuario; probar Functions contra Auth de staging; revisar los orígenes, rate limits, SMTP, privacidad del proveedor IA, exportación WORM y restauración cifrada.
- No hay evidencia de instalación PostgreSQL/Docker/Supabase CLI ni credenciales en esta sesión. No se simula conexión, IA, datos, resultado de migración o resultado de prueba que no se haya ejecutado.


## Flujos transaccionales y bootstrap inicial

- `orders.prepare` registra el inicio de preparaci?n. La primera entrega tambi?n fija `prepared_at` si no se inici? antes por esa RPC. Las operaciones serializan cambios mediante bloqueo de la fila del pedido.
- Antes de preparar, solo quien cre? el pedido y tiene `orders.cancel_before_preparation` puede cancelarlo. Despu?s de preparar, se exige `orders.cancel_after_preparation` y permiso sobre el sector; los administradores globales requieren una sesi?n AAL2. La cancelaci?n guarda responsable, instante y motivo; no modifica entregas anteriores.
- `record_delivery` valida que la cantidad solicitada no supere el remanente. Para productos con inventario, bloquea la fila de saldo, registra como entrega real el m?nimo entre la solicitud y el saldo disponible y descuenta esa misma cantidad. Si una l?nea no tiene saldo, queda pendiente; si ninguna l?nea tiene saldo, la operaci?n falla y no deja una entrega vac?a. La entrega y los movimientos se guardan en una transacci?n.
- `inventory.compensate` invierte un movimiento original mediante un nuevo movimiento vinculado, con motivo, clave idempotente y auditor?a. No edita entregas ni movimientos anteriores. Una restricci?n ?nica impide compensar dos veces el mismo movimiento. La compensaci?n se rechaza si dejar?a saldo negativo.
- Los encargados mantienen alcance por sus sectores asignados. `users.manage` y `orders.read_all` abren alcance global solo con AAL2; cada operaci?n sigue exigiendo su permiso individual. Las RPC verifican permisos y alcance en servidor.
- Public signup is disabled in `supabase/config.toml`. Production Auth must also disable it in the Supabase project. The one-shot bootstrap is private (`private.bootstrap_first_admin(uuid, text)`), executable by database owner role `postgres` only, not by `anon`, `authenticated` or `service_role`. Runbook: create the first Auth user from Dashboard with public signup disabled, verify its UUID, connect to SQL Editor as owner and run `select private.bootstrap_first_admin('<user-uuid>', '<display name>');`. The function only runs before any profile exists, inserts initial admin permissions, writes a bootstrap audit event and consumes its one-use state. The administrator then signs in, enrolls TOTP and verifies AAL2.
- Compensation, bootstrap, preparation tracking and the cancellation permission split live in the five existing migrations, applied in timestamp order `00100` through `00500` on a disposable Supabase database before any shared environment.
