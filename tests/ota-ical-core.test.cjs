const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');

const icalPromise = import(pathToFileURL(resolve(__dirname, '../supabase/functions/_shared/ota-ical/ical.ts')).href);
const descargaPromise = import(pathToFileURL(resolve(__dirname, '../supabase/functions/_shared/ota-ical/descarga.ts')).href);
const panelPromise = import(pathToFileURL(resolve(__dirname, '../js/modules/integraciones/otaIcalPanel.js')).href);

const BOOKING = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//admin.booking.com//EN',
  'BEGIN:VEVENT',
  'UID:84b1c5b3a7d4@booking.com',
  'DTSTART;VALUE=DATE:20261210',
  'DTEND;VALUE=DATE:20261212',
  'SUMMARY:CLOSED - Not available',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:cancelada@booking.com',
  'STATUS:CANCELLED',
  'DTSTART;VALUE=DATE:20261220',
  'DTEND;VALUE=DATE:20261222',
  'END:VEVENT',
  'END:VCALENDAR',
  ''
].join('\r\n');

const AIRBNB = [
  'BEGIN:VCALENDAR',
  'PRODID;X-RICAL-TZSOURCE=TZINFO:-//Airbnb Inc//Hosting Calendar 0.8.8//EN',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'DTEND;VALUE=DATE:20270105',
  'DTSTART;VALUE=DATE:20270102',
  'UID:1418fb94e984-0f8b6a4fd2b6c4d1b2a1@airbnb.com',
  'DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMABCDE\\nPhone',
  '  Number (Last 4 Digits): 1234',
  'SUMMARY:Reserved',
  'BEGIN:VALARM',
  'TRIGGER:-PT15M',
  'DTSTART:20990101T000000Z',
  'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;TZID=America/Bogota:20270110T150000',
  'DTEND;TZID=America/Bogota:20270111T120000',
  'UID:hora-local@ejemplo',
  'SUMMARY:Bloqueo con hora',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART:20270115T200000Z',
  'DURATION:PT3H',
  'SUMMARY:Sin UID',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20270120',
  'SUMMARY:Un dia',
  'UID:un-dia',
  'TRANSP:OPAQUE',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20270125',
  'DTEND;VALUE=DATE:20270126',
  'UID:libre',
  'TRANSP:TRANSPARENT',
  'END:VEVENT',
  'END:VCALENDAR'
].join('\n');

test('parsea Booking: fechas de dia completo y descarta cancelados', async () => {
  const { parsearIcal } = await icalPromise;
  assert.deepEqual(parsearIcal(BOOKING), [{
    uid: '84b1c5b3a7d4@booking.com',
    inicio: { tipo: 'fecha', valor: '2026-12-10' },
    fin: { tipo: 'fecha', valor: '2026-12-12' },
    resumen: 'CLOSED - Not available'
  }]);
});

test('parsea Airbnb: lineas plegadas, bloques anidados, TZID, DURATION, sin DTEND y transparentes', async () => {
  const { parsearIcal } = await icalPromise;
  const eventos = parsearIcal(AIRBNB);
  assert.equal(eventos.length, 4);
  assert.deepEqual(eventos[0], {
    uid: '1418fb94e984-0f8b6a4fd2b6c4d1b2a1@airbnb.com',
    inicio: { tipo: 'fecha', valor: '2027-01-02' },
    fin: { tipo: 'fecha', valor: '2027-01-05' },
    resumen: 'Reserved'
  });
  // Bogota es UTC-5 sin horario de verano.
  assert.deepEqual(eventos[1].inicio, { tipo: 'utc', valor: '2027-01-10T20:00:00Z' });
  assert.deepEqual(eventos[1].fin, { tipo: 'utc', valor: '2027-01-11T17:00:00Z' });
  assert.equal(eventos[2].uid, 'sin-uid:2027-01-15T20:00:00Z:2027-01-15T23:00:00Z');
  assert.deepEqual(eventos[2].fin, { tipo: 'utc', valor: '2027-01-15T23:00:00Z' });
  assert.deepEqual(eventos[3].fin, { tipo: 'fecha', valor: '2027-01-21' });
});

test('rechaza contenido que no es iCal', async () => {
  const { parsearIcal } = await icalPromise;
  assert.throws(() => parsearIcal('<html>login</html>'), /no_es_ical/);
});

test('construye un feed valido, sin datos de huespedes y uniendo rangos solapados', async () => {
  const { construirIcal, parsearIcal } = await icalPromise;
  const ics = construirIcal({
    hotel: 'Hotel OK, "Centro"',
    habitacion: '101',
    ahora: new Date('2026-12-01T12:00:00Z'),
    eventos: [
      { uid: 'b', desde: '2026-12-11', hasta: '2026-12-13' },
      { uid: 'a', desde: '2026-12-10', hasta: '2026-12-12' },
      { uid: 'c', desde: '2026-12-13', hasta: '2026-12-14' },
      { uid: 'x', desde: '2026-12-15', hasta: '2026-12-15' }
    ]
  });
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /X-WR-CALNAME:Hotel OK\\, "Centro" - 101\r\n/);
  assert.ok(ics.split('\r\n').every((linea) => Buffer.byteLength(linea) <= 75));
  const eventos = parsearIcal(ics);
  assert.deepEqual(eventos.map((e) => [e.uid, e.inicio.valor, e.fin.valor, e.resumen]), [
    ['a@gestiondehotel.com', '2026-12-10', '2026-12-13', 'No disponible'],
    ['c@gestiondehotel.com', '2026-12-13', '2026-12-14', 'No disponible']
  ]);
});

test('valida enlaces de importacion', async () => {
  const { validarUrlIcal } = await icalPromise;
  assert.equal(validarUrlIcal('webcal://www.airbnb.com/calendar/ical/1.ics?s=abc').protocol, 'https:');
  for (const malo of [
    'http://admin.booking.com/x.ics',
    'https://localhost/x.ics',
    'https://127.0.0.1/x.ics',
    'https://169.254.169.254/latest',
    'https://[::1]/x.ics',
    'https://intranet/x.ics',
    'https://user:pass@booking.com/x.ics',
    'https://booking.com:8443/x.ics',
    'ftp://booking.com/x.ics',
    'no es url'
  ]) {
    assert.throws(() => validarUrlIcal(malo), Error, malo);
  }
});

function respuesta(status, cuerpo = '', headers = {}) {
  return new Response(cuerpo, { status, headers });
}

test('descarga: sigue redirecciones seguras y bloquea las internas', async () => {
  const { descargarIcal } = await descargaPromise;
  const visitas = [];
  const ok = await descargarIcal('https://ical.booking.com/v1/export?t=1', {
    fetchImpl: async (url) => {
      visitas.push(url);
      return visitas.length === 1
        ? respuesta(302, '', { location: 'https://cdn.booking.com/cal.ics' })
        : respuesta(200, BOOKING);
    }
  });
  assert.match(ok, /BEGIN:VCALENDAR/);
  assert.deepEqual(visitas, ['https://ical.booking.com/v1/export?t=1', 'https://cdn.booking.com/cal.ics']);

  await assert.rejects(
    descargarIcal('https://ical.booking.com/x', {
      fetchImpl: async () => respuesta(302, '', { location: 'http://169.254.169.254/latest/meta-data' })
    }),
    (error) => error.codigo === 'ical_redireccion_no_permitida'
  );
  await assert.rejects(
    descargarIcal('https://ical.booking.com/x', { fetchImpl: async () => respuesta(200, '<html></html>') }),
    (error) => error.codigo === 'no_es_ical'
  );
  await assert.rejects(
    descargarIcal('https://ical.booking.com/x', { fetchImpl: async () => respuesta(404) }),
    (error) => error.codigo === 'ical_no_encontrado'
  );
  await assert.rejects(
    descargarIcal('https://ical.booking.com/x', { maxBytes: 50, fetchImpl: async () => respuesta(200, BOOKING) }),
    (error) => error.codigo === 'ical_demasiado_grande'
  );
  await assert.rejects(
    descargarIcal('https://localhost/x', { fetchImpl: async () => respuesta(200, BOOKING) }),
    (error) => error.codigo === 'url_host_no_permitido'
  );
});

test('panel: escapa nombres y enlaces, y arma la URL del feed por canal', async () => {
  const { construirUrlFeed, renderHabitacionIcal, mensajeError } = await panelPromise;
  const token = 'a'.repeat(64);
  assert.equal(
    construirUrlFeed('https://vyzscuzgjdhrhzctmsuv.supabase.co/', token, 'booking'),
    `https://vyzscuzgjdhrhzctmsuv.supabase.co/functions/v1/ota-ical-feed/${token}/booking.ics`
  );
  assert.equal(construirUrlFeed('https://x.supabase.co', 'malo'), '');
  const html = renderHabitacionIcal(
    { id: '00000000-0000-4000-8000-000000000001', nombre: '<img src=x onerror=alert(1)>' },
    {
      token,
      baseUrl: 'https://x.supabase.co',
      calendarios: [{
        id: '00000000-0000-4000-8000-000000000002', canal: 'airbnb',
        url: 'https://www.airbnb.com/calendar/ical/1.ics?s="><script>',
        ultimo_estado: 'error', ultimo_error: 'no_es_ical', eventos_vigentes: 0
      }]
    }
  );
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('"><script>'));
  assert.match(html, /Conectada con Airbnb/);
  assert.match(html, new RegExp(`ota-ical-feed/${token}/booking\\.ics`));
  assert.equal(mensajeError('ical_http_503'), 'El sitio respondio con error 503. Se reintentara solo.');
});
