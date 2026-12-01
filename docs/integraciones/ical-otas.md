# Sincronizar Booking.com, Airbnb y Expedia por iCal

No hay que registrarse en ningún servicio externo: todo funciona dentro de Gestión de Hotel.

## Cómo funciona

- **De la app hacia los sitios.** Cada habitación tiene un enlace secreto `.ics`. Lo pegas en el anuncio de esa habitación en cada sitio. El sitio lo lee cada cierto tiempo y cierra las noches ocupadas: walk-ins, reservas por teléfono y reservas que llegaron de otros sitios. El enlace no muestra nombres ni datos de huéspedes, solo "No disponible".
- **De los sitios hacia la app.** Cada sitio te da un enlace iCal del anuncio. Lo pegas en la app y la app lo revisa cada 10 minutos. Cada reserva nueva aparece como **"Reserva Booking.com (iCal)"** en estado *reservada*, y recepción y administración reciben un aviso.
  - Si el sitio cambia las fechas, la app mueve la reserva.
  - Si el sitio la cancela, la app la cancela, siempre que todavía no tenga pagos ni check-in. Si ya los tiene, la app no la cancela y solo avisa.
- **iCal no trae nombre, teléfono ni precio.** Cuando llegue la reserva (por el correo del sitio o por la extranet), abre la reserva importada y completa los datos y el valor. **No crees una reserva nueva**, porque quedaría duplicada.
- **Posibles sobreventas.** Si un sitio ocupa fechas que en la app ya están vendidas a otra reserva, la app avisa con "Posible sobreventa" y lo muestra en rojo en Integraciones.

### Riesgo que queda

Cada sitio lee el enlace de la app a su propio ritmo, que puede ir de minutos a algunas horas según el sitio. Mientras tanto, una habitación vendida en recepción puede seguir apareciendo libre en el sitio. Para ventas del mismo día, conviene cerrar la fecha a mano en la extranet o esperar a que el sitio actualice.

## Paso 1. En Gestión de Hotel

1. Entra como administrador y abre **Integraciones**.
2. En **Sincronizar disponibilidad por iCal**, abre la habitación y pulsa **Crear enlaces de esta habitación**.
3. Verás un enlace para cada sitio ("Para pegar en Booking.com", "Para pegar en Airbnb", etc.). Usa en cada sitio **su propio enlace**: así la app no le devuelve sus propias reservas.

## Paso 2. Booking.com (extranet: admin.booking.com)

**Requisitos de Booking para usar iCal** ([fuente](https://partner.booking.com/zh-tw/user/5491)):
- Máximo 20 tipos de habitación y **una sola unidad por tipo de habitación**. Si tienes "Doble estándar × 5", Booking no muestra la opción. Cada habitación tendría que ser su propio tipo.
- Un solo plan de tarifa activo.
- Ningún channel manager ni PMS conectado por XML.
- El calendario de la extranet en la vista de 30 días ("Your Calendar Settings").

**Pasos.** Los nombres pueden variar un poco según el idioma de la extranet.
1. Ve a **Tarifas y disponibilidad → Sincronizar calendarios** (en inglés, *Rates & Availability → Sync calendars*).
2. Elige el tipo de habitación que corresponde a la habitación de la app.
3. **Importar:** pega el enlace "Para pegar en Booking.com" de la app y ponle de nombre *Gestión de Hotel*.
4. **Exportar:** copia el enlace iCal que te da Booking y pégalo en la app, en **Enlace iCal de Booking.com** de esa habitación. Pulsa **Guardar**.

## Paso 3. Airbnb

Según la [ayuda de Airbnb](https://www.airbnb.com/help/article/99):
1. Ve a **Calendario**, elige el anuncio y abre **Disponibilidad**.
2. En **Conectar calendarios**, pulsa **Conectar con otro sitio web**.
3. Copia el **enlace del calendario de Airbnb** y pégalo en la app, en **Enlace iCal de Airbnb**. Pulsa **Guardar**.
4. En el mismo lugar, pega el enlace "Para pegar en Airbnb" de la app en la dirección del calendario, ponle *Gestión de Hotel* y pulsa **Añadir calendario**.
5. Para forzar una lectura, usa **Actualizar** en el calendario importado. Airbnb limita cuántas veces se puede hacer.

## Paso 4. Expedia

Para hoteles, la sincronización iCal de Expedia normalmente no viene activada. Hay que pedirla al ejecutivo de cuenta (Market Manager) o al soporte de Partner Central ([fuente](https://support.uplisting.io/en/article/expedia-1ghudfv/)). Pídeles:
- Activar la sincronización de calendario iCal para cada habitación o tipo de habitación.
- Dónde pegar un enlace iCal de importación. Ahí va el enlace "Para pegar en Expedia" de la app.
- El enlace iCal de exportación. Ese va en la app, en **Enlace iCal de Expedia**.

Si la propiedad está en Vrbo (del grupo Expedia), el camino es **Import & Export → Import a Calendar / Export Calendar** ([fuente](https://host.expediagroup.com/content/dam/unified/partner/documents/one-pagers/iCal_onepager_en-us.pdf)).

## Cómo probar sin riesgo

1. Conecta una sola habitación en un solo sitio.
2. En la app, crea una reserva de prueba para esa habitación en una fecha futura. Espera a que el sitio actualice y comprueba que esa fecha aparece cerrada en el sitio.
3. En el sitio, cierra a mano una fecha futura. En la app pulsa **Sincronizar ahora** y comprueba que aparece la reserva importada.
4. Vuelve a abrir esa fecha en el sitio y sincroniza: la reserva importada debe quedar cancelada.

## Puesta en marcha técnica (una sola vez por proyecto Supabase)

- Aplicar la migración `supabase/migrations/20261201230000_ota_ical_sync.sql`.
- Desplegar las funciones `ota-ical-feed` y `ota-ical-sync`. Las dos tienen `verify_jwt = false` en `supabase/config.toml`: la primera usa el token secreto de la habitación y la segunda valida en el código el `CRON_SECRET` o la sesión de un administrador.
- La migración programa `ota-ical-sync` cada 10 minutos con pg_cron, si existen los secretos de vault `bank_email_project_url` y `bank_email_cron_secret`, los mismos que usa `bank-outlook-sync`. Si no existen, la migración lo avisa con un NOTICE y el botón **Sincronizar ahora** sigue funcionando.
