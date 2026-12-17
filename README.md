# MALLEO FOOD

Aplicación web operativa para pedidos e inventario por sectores de Malleo Lodge. La interfaz activa es una PWA sin datos ficticios; conserva la demo original en `legacy-demo/`.

## Ejecutar localmente

1. Copiá `config.js.example` como `config.js` y completá `supabaseUrl` y `supabaseAnonKey` con la URL y la clave publicable/anon de un proyecto **de desarrollo**.
2. Aplicá las migraciones `supabase/migrations/*.sql` a un proyecto Supabase local descartable, en orden. No las ejecutes contra producción sin revisión y respaldo.
3. Desde la raíz del proyecto, iniciá un servidor estático:

   ```powershell
   python -m http.server 8000
   ```

4. Abrí `http://localhost:8000`. Para probar Auth, agregá esa URL a los redirect URLs permitidos del proyecto Supabase.

La clave `anon`/publicable es pública por diseño y queda limitada por RLS. La clave `service_role` y la clave de IA solo se configuran como secretos de Edge Functions; nunca se agregan a `config.js`.

## Módulos

- Auth: inicio/cierre, recuperación y actualización de contraseña, perfil, sectores explícitos y verificación TOTP para operaciones administrativas AAL2.
- Pedidos: creacion por RPC, consulta RLS, preparacion, entregas parciales limitadas al saldo real y permisos de cancelacion separados antes y despues de preparar.
- Inventario: saldos por ubicacion, movimientos, ajustes y compensaciones vinculadas e idempotentes mediante RPC.
- Administración: invitación de usuarios desde Edge Function, permisos/asignaciones individuales, activación de perfiles/sectores, productos, ubicaciones y auditoría.
- Reportes operativos agregados para `reports.read`.
- MALLEO IA: chat de sesión efímera, contexto de lectura servido con JWT/RLS y proveedor Gemini desacoplado tras Edge Function. La transferencia está apagada por defecto hasta revisar privacidad y condiciones del proveedor.
- PWA: manifest y caché del shell estático. Pedidos, existencias, credenciales y conversaciones no se guardan en el caché offline.

Ver [arquitectura, configuración de Edge Functions y pendientes](docs/ARQUITECTURA-MALLEO-FOOD.md).
