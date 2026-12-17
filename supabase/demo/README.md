# MALLEO FOOD - demo local

Este directorio contiene fixtures inventados para una base Supabase **local y descartable**. No son datos del Lodge, no contienen cuentas ni pedidos, no forman parte de las migraciones y no deben cargarse en un proyecto remoto.

## Recorrido de preparacion

1. Instala Supabase CLI y Docker Desktop. Desde la raiz del proyecto ejecuta `supabase start` y luego `supabase db reset --local` para aplicar las migraciones unicamente a la base local.
2. Confirma en la salida de `supabase status` que usas el stack local. Crea un usuario administrador en Auth local y ejecuta el bootstrap privado de la arquitectura una sola vez como propietario de la base.
3. Ejecuta `supabase/demo/seed.sql` contra la base local. Carga productos ficticios para Cocina y Enfermeria, ubicaciones y saldos iniciales con movimientos de apertura auditados. Si encuentra los SKUs DEMO existentes, se niega a cambiar datos.
4. Inicia la interfaz con `python -m http.server 8000`. Copia `config.js.example` a `config.js` y usa solo la URL y clave publicable que muestra el `supabase status` local.
5. Invita un usuario ficticio desde Administracion usando Auth local/Inbucket y asignale sector Cocina y permisos individuales `orders.create`, `orders.deliver`, `orders.prepare`, `orders.cancel_before_preparation`, `orders.cancel_after_preparation`, `inventory.read`, `inventory.adjust`, `inventory.read_movements` y `reports.read` segun el recorrido. Anade `malleo_ai.read` para probar MALLEO IA. Para gestionar catalogo/ubicaciones y compartir productos, asigna `catalog.manage` (requiere MFA). Los permisos se asignan en la UI; la RLS/RPC los validan en servidor.

## Prueba manual del flujo

- Crea desde la interfaz un pedido DEMO de 7 kg de cafe en Cocina. No debe descontar el saldo inicial de 4.5 kg.
- Marca el pedido en preparacion y registra una entrega de 7 kg desde Deposito Cocina DEMO. El servidor registra y descuenta solo los 4.5 kg disponibles; los 2.5 kg quedan pendientes y no aparece saldo negativo.
- Ajusta el inventario con un motivo DEMO, vuelve al pedido y entrega el remanente. Verifica el historial de entregas y movimientos.
- Crea otro pedido y cancela antes de prepararlo como su creador autorizado. Para probar despues de iniciar preparacion, usa un usuario que tenga `orders.cancel_after_preparation` en el sector.
- Desde Administracion invita usuarios ficticios, asigna sectores/permisos, comparte el producto DEMO con un sector y crea una ubicacion marcada DEMO.
- MALLEO IA queda sin transferencia externa hasta configurar deliberadamente una key en el secreto local, verificar que se trate de datos ficticios y cambiar `MALLEO_AI_EXTERNAL_DATA_APPROVED=true` en el entorno local.

## Secreto Gemini local

Google Gemini no es necesario para probar pedidos/inventario. Si vas a probar el chat, crea tu propia API key en Google AI Studio y guardala **solo** en `supabase/functions/.env` como `GEMINI_API_KEY=...`; ese archivo esta excluido por `.gitignore`. Configura alli tambien `MALLEO_AI_PROVIDER=gemini`, `MALLEO_AI_MODEL=gemini-3.8-flash`, `MALLEO_AI_EXTERNAL_DATA_APPROVED=true` y `APP_ALLOWED_ORIGINS=http://localhost:8000`. Reinicia/ejecuta las Edge Functions locales con `supabase functions serve`.

No coloques la API key en `config.js`, `app.mjs`, HTML, una variable `VITE_*`, commits o servicios del Lodge. Nunca enlaces este flujo a produccion.
