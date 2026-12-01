const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { PGlite } = require('@electric-sql/pglite');

const migration = fs.readFileSync(
  path.join(__dirname, '..', 'supabase', 'migrations', '20261201230000_ota_ical_sync.sql'),
  'utf8'
);

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = {
  hotelA: id(1),
  hotelB: id(2),
  adminA: id(10),
  recepA: id(11),
  adminB: id(12),
  room101: id(20),
  room102: id(21),
  roomB: id(22),
  metodo: id(30)
};

// Fechas futuras fijas respecto a "hoy" para que el filtro de pasado no las descarte.
function dia(offset) {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}
const fecha = (offset) => ({ tipo: 'fecha', valor: dia(offset) });
const evento = (uid, desde, hasta, resumen = 'CLOSED - Not available') => ({
  uid, inicio: fecha(desde), fin: fecha(hasta), resumen
});
// Hora de Bogota (UTC-5) a ISO UTC.
const bogota = (offset, hora) => {
  const [h, m] = hora.split(':').map(Number);
  const d = new Date(`${dia(offset)}T00:00:00Z`);
  d.setUTCHours(h + 5, m, 0, 0);
  return d.toISOString();
};

async function crearBase() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid
    $$;
    grant usage on schema auth to authenticated, anon, service_role;
    grant execute on function auth.uid() to authenticated, anon, service_role;
    grant usage on schema public to authenticated, anon, service_role;

    create type public.estado_habitacion_enum as enum (
      'bloqueada', 'libre', 'limpieza', 'mantenimiento', 'ocupada', 'reservada', 'tiempo agotado');
    create type public.estado_reserva_enum as enum (
      'activa', 'cancelada', 'cancelada_mantenimiento', 'check_in', 'check_out', 'completada',
      'confirmada', 'facturada_pagada', 'finalizada', 'finalizada_auto', 'no_show', 'ocupada',
      'pendiente', 'reservada', 'tiempo agotado');
    create type public.rol_usuario_enum as enum ('admin', 'camarera', 'conserje', 'mantenimiento', 'recepcionista', 'superadmin');
    create type public.tipo_notificacion_enum as enum (
      'general_info', 'nueva_reserva_web', 'reserva_actualizada', 'reserva_cancelada', 'sistema_alerta', 'urgencia_operativa');

    create table public.hoteles(
      id uuid primary key, nombre text not null, creado_por uuid,
      checkin_hora varchar(5) default '15:00', checkout_hora varchar(5) default '12:00');
    create table public.configuracion_hotel(
      hotel_id uuid primary key, zona_horaria text not null default 'America/Bogota',
      checkin_hora_config time default '15:00', checkout_hora_config time default '12:00');
    create table public.usuarios(
      id uuid primary key, hotel_id uuid, activo boolean default true, rol text default 'usuario');
    create table public.roles(id uuid primary key default gen_random_uuid(), nombre text not null);
    create table public.usuarios_roles(usuario_id uuid, rol_id uuid, hotel_id uuid);
    create table public.habitaciones(
      id uuid primary key, hotel_id uuid not null, nombre text not null,
      estado public.estado_habitacion_enum default 'libre', activo boolean default true);
    create table public.reservas(
      id uuid primary key default gen_random_uuid(),
      hotel_id uuid not null, habitacion_id uuid not null, cliente_nombre text not null,
      fecha_inicio timestamptz not null, fecha_fin timestamptz not null,
      monto_total numeric, monto_pagado numeric default 0,
      estado public.estado_reserva_enum default 'pendiente',
      usuario_id uuid, notas text, cantidad_huespedes integer not null default 1,
      tipo_duracion text, cantidad_duracion integer, origen_reserva text default 'directa',
      external_event_id text, cancelado_por_usuario_id uuid, fecha_cancelacion timestamptz,
      creado_en timestamptz default now(), actualizado_en timestamptz default now());
    create table public.pagos_reserva(
      id uuid primary key default gen_random_uuid(), hotel_id uuid not null,
      reserva_id uuid not null, monto numeric not null, metodo_pago_id uuid not null);
    create table public.notificaciones(
      id uuid primary key default gen_random_uuid(), hotel_id uuid not null, usuario_id uuid,
      user_id uuid, rol_destino public.rol_usuario_enum, tipo public.tipo_notificacion_enum not null,
      mensaje text not null, leida boolean default false, entidad_tipo text, entidad_id uuid,
      creado_en timestamptz default now());

    insert into public.hoteles(id, nombre, creado_por) values
      ('${ids.hotelA}', 'Hotel OK', null), ('${ids.hotelB}', 'Otro hotel', '${ids.adminB}');
    insert into public.configuracion_hotel(hotel_id) values ('${ids.hotelA}'), ('${ids.hotelB}');
    insert into public.usuarios(id, hotel_id, rol) values
      ('${ids.adminA}', '${ids.hotelA}', 'admin'),
      ('${ids.recepA}', '${ids.hotelA}', 'recepcionista'),
      ('${ids.adminB}', '${ids.hotelB}', 'recepcionista');
    insert into public.habitaciones(id, hotel_id, nombre) values
      ('${ids.room101}', '${ids.hotelA}', '101'),
      ('${ids.room102}', '${ids.hotelA}', '102'),
      ('${ids.roomB}', '${ids.hotelB}', 'B1');
    grant select, insert, update on public.reservas, public.habitaciones to authenticated;
  `);
  await db.exec(migration);
  return db;
}

async function como(db, actorId, accion) {
  await db.exec('begin');
  try {
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify(actorId ? { sub: actorId, role: 'authenticated' } : { role: 'anon' })
    ]);
    await db.exec(`set local role ${actorId ? 'authenticated' : 'anon'}`);
    const resultado = await accion(db);
    await db.exec('commit');
    return resultado;
  } catch (error) {
    await db.exec('rollback');
    throw error;
  }
}

async function guardarCalendario(db, habitacion, canal, url = `https://ical.${canal}.com/${habitacion}.ics`) {
  return como(db, ids.adminA, async () => (await db.query(
    'select public.ota_ical_guardar_calendario($1, $2, $3) as id', [habitacion, canal, url]
  )).rows[0].id);
}

async function aplicar(db, calendarioId, eventos) {
  return (await db.query('select public.ota_ical_aplicar_eventos($1, $2::jsonb) as r', [
    calendarioId, JSON.stringify(eventos)
  ])).rows[0].r;
}

async function reservasDe(db, habitacion) {
  return (await db.query(
    `select id, estado::text as estado, fecha_inicio, fecha_fin, origen_reserva, cliente_nombre
       from public.reservas where habitacion_id = $1 order by fecha_inicio, creado_en`, [habitacion]
  )).rows;
}

async function notificaciones(db, tipo) {
  return (await db.query(
    'select mensaje, usuario_id from public.notificaciones where tipo::text = $1 order by creado_en', [tipo]
  )).rows;
}

test('solo un administrador del hotel configura enlaces y tokens', async () => {
  const db = await crearBase();

  await assert.rejects(
    como(db, ids.recepA, () => db.query("select public.ota_ical_guardar_calendario($1, 'booking', 'https://ical.booking.com/x.ics')", [ids.room101])),
    /OTA_ICAL_NO_AUTORIZADO/
  );
  // Administrador de otro hotel (creador del hotel B) no puede tocar el hotel A.
  await assert.rejects(
    como(db, ids.adminB, () => db.query("select public.ota_ical_token_exportacion($1)", [ids.room101])),
    /OTA_ICAL_NO_AUTORIZADO/
  );
  // El creador del hotel B si es administrador de su propio hotel.
  const tokenB = await como(db, ids.adminB, async () => (await db.query(
    'select public.ota_ical_token_exportacion($1) as t', [ids.roomB])).rows[0].t);
  assert.match(tokenB, /^[a-f0-9]{64}$/);

  const token = await como(db, ids.adminA, async () => (await db.query(
    'select public.ota_ical_token_exportacion($1) as t', [ids.room101])).rows[0].t);
  const mismo = await como(db, ids.adminA, async () => (await db.query(
    'select public.ota_ical_token_exportacion($1) as t', [ids.room101])).rows[0].t);
  const rotado = await como(db, ids.adminA, async () => (await db.query(
    'select public.ota_ical_token_exportacion($1, true) as t', [ids.room101])).rows[0].t);
  assert.equal(token, mismo);
  assert.notEqual(token, rotado);
  assert.equal((await db.query('select public.ota_ical_feed($1) as f', [token])).rows[0].f, null);

  for (const malo of ['http://ical.booking.com/x', 'https://127.0.0.1/x', 'https://intranet/x', 'https://x.internal/a', 'javascript:alert(1)']) {
    await assert.rejects(
      como(db, ids.adminA, () => db.query("select public.ota_ical_guardar_calendario($1, 'booking', $2)", [ids.room101, malo])),
      /OTA_ICAL_URL_INVALIDA/,
      malo
    );
  }
  const calId = await guardarCalendario(db, ids.room101, 'airbnb', 'webcal://www.airbnb.com/calendar/ical/1.ics?s=abc');
  const url = (await db.query('select url from public.ota_ical_calendarios where id = $1', [calId])).rows[0].url;
  assert.equal(url, 'https://www.airbnb.com/calendar/ical/1.ics?s=abc');

  // Lectura: el administrador ve sus calendarios; recepcion y otros hoteles no.
  const visibles = async (actor) => como(db, actor, async () =>
    (await db.query('select count(*)::int as n from public.ota_ical_calendarios')).rows[0].n);
  assert.equal(await visibles(ids.adminA), 1);
  assert.equal(await visibles(ids.recepA), 0);
  assert.equal(await visibles(ids.adminB), 0);

  // Las funciones del servidor no se pueden llamar desde el navegador.
  for (const sql of [
    "select public.ota_ical_aplicar_eventos('00000000-0000-4000-8000-000000000001', '[]')",
    "select public.ota_ical_feed('x')",
    "select public.ota_ical_registrar_error('00000000-0000-4000-8000-000000000001', 'x')"
  ]) {
    await assert.rejects(como(db, ids.adminA, () => db.query(sql)), /permission denied/);
    await assert.rejects(como(db, null, () => db.query(sql)), /permission denied/);
  }
  await assert.rejects(como(db, ids.adminA, () => db.query('insert into public.ota_ical_exportaciones(habitacion_id, hotel_id, token) values ($1, $2, $3)', [ids.room102, ids.hotelA, 'b'.repeat(64)])), /permission denied/);
});

test('exportar: noches ocupadas por reservas de la app, sin estadias diurnas ni datos del huesped', async () => {
  const db = await crearBase();
  const token = await como(db, ids.adminA, async () => (await db.query(
    'select public.ota_ical_token_exportacion($1) as t', [ids.room101])).rows[0].t);

  await db.query(`insert into public.reservas(hotel_id, habitacion_id, cliente_nombre, fecha_inicio, fecha_fin, estado) values
    ($1, $2, 'Walk-in Juan', $3, $4, 'ocupada'),
    ($1, $2, 'Telefono Ana', $5, $6, 'reservada'),
    ($1, $2, 'Rato de dia', $7, $8, 'activa'),
    ($1, $2, 'Cancelada', $9, $10, 'cancelada'),
    ($1, $2, 'Por horas noche', $11, $12, 'activa')`, [
    ids.hotelA, ids.room101,
    bogota(3, '15:00'), bogota(5, '12:00'),
    bogota(10, '15:00'), bogota(11, '12:00'),
    bogota(20, '12:30'), bogota(20, '14:30'),
    bogota(30, '15:00'), bogota(32, '12:00'),
    bogota(40, '22:00'), bogota(41, '02:00')
  ]);

  const feed = (await db.query('select public.ota_ical_feed($1) as f', [token])).rows[0].f;
  assert.equal(feed.habitacion, '101');
  assert.equal(feed.zona, 'America/Bogota');
  assert.deepEqual(feed.eventos.map((e) => [e.desde, e.hasta]), [
    [dia(3), dia(5)],
    [dia(10), dia(11)],
    [dia(40), dia(41)]
  ]);
  assert.ok(!JSON.stringify(feed).includes('Juan'));

  const otroToken = await como(db, ids.adminA, async () => (await db.query(
    'select public.ota_ical_token_exportacion($1) as t', [ids.room102])).rows[0].t);
  const vacio = (await db.query('select public.ota_ical_feed($1) as f', [otroToken])).rows[0].f;
  assert.deepEqual(vacio.eventos, []);
});

test('importar: crea, mueve y cancela reservas; no duplica; avisa a recepcion', async () => {
  const db = await crearBase();
  const cal = await guardarCalendario(db, ids.room101, 'booking');

  const r1 = await aplicar(db, cal, [evento('b-1', 7, 9), evento('pasado', -5, -3), { uid: '', inicio: fecha(1), fin: fecha(2) }]);
  assert.equal(r1.creadas, 1);
  assert.equal(r1.ignorados, 1);
  let reservas = await reservasDe(db, ids.room101);
  assert.equal(reservas.length, 1);
  assert.equal(reservas[0].estado, 'reservada');
  assert.equal(reservas[0].origen_reserva, 'ical_booking');
  assert.equal(reservas[0].cliente_nombre, 'Reserva Booking.com (iCal)');
  assert.equal(new Date(reservas[0].fecha_inicio).toISOString(), bogota(7, '15:00'));
  assert.equal(new Date(reservas[0].fecha_fin).toISOString(), bogota(9, '12:00'));
  const nuevas = await notificaciones(db, 'nueva_reserva_web');
  assert.equal(nuevas.length, 2); // admin y recepcionista del hotel A
  assert.ok(nuevas.every((n) => [ids.adminA, ids.recepA].includes(n.usuario_id)));

  // Repetir no duplica.
  const r2 = await aplicar(db, cal, [evento('b-1', 7, 9)]);
  assert.equal(r2.creadas, 0);
  assert.equal((await reservasDe(db, ids.room101)).length, 1);

  // El sitio cambia las fechas.
  const r3 = await aplicar(db, cal, [evento('b-1', 8, 11)]);
  assert.equal(r3.actualizadas, 1);
  reservas = await reservasDe(db, ids.room101);
  assert.equal(new Date(reservas[0].fecha_inicio).toISOString(), bogota(8, '15:00'));
  assert.equal(new Date(reservas[0].fecha_fin).toISOString(), bogota(11, '12:00'));

  // El sitio cambia los UID pero no las fechas: no se crea otra reserva.
  const r4 = await aplicar(db, cal, [evento('b-1-nuevo-uid', 8, 11)]);
  assert.equal(r4.creadas, 0);
  assert.equal((await reservasDe(db, ids.room101)).length, 1);

  // Desaparece del sitio: se cancela.
  const r5 = await aplicar(db, cal, []);
  assert.equal(r5.canceladas, 1);
  reservas = await reservasDe(db, ids.room101);
  assert.equal(reservas[0].estado, 'cancelada');
  assert.equal((await notificaciones(db, 'reserva_cancelada')).length, 2);

  // Vuelve a aparecer: se crea de nuevo.
  const r6 = await aplicar(db, cal, [evento('b-1-nuevo-uid', 8, 11)]);
  assert.equal(r6.creadas, 1);

  const estado = (await db.query('select ultimo_estado, eventos_vigentes from public.ota_ical_calendarios where id = $1', [cal])).rows[0];
  assert.deepEqual(estado, { ultimo_estado: 'ok', eventos_vigentes: 1 });
});

test('importar: una reserva con pagos o check-in no se cancela ni se mueve sola', async () => {
  const db = await crearBase();
  const cal = await guardarCalendario(db, ids.room101, 'airbnb');
  await aplicar(db, cal, [evento('a-1', 4, 6, 'Reserved')]);
  const [reserva] = await reservasDe(db, ids.room101);
  await db.query("insert into public.pagos_reserva(hotel_id, reserva_id, monto, metodo_pago_id) values ($1, $2, 50000, $3)", [ids.hotelA, reserva.id, ids.metodo]);

  const movida = await aplicar(db, cal, [evento('a-1', 5, 7, 'Reserved')]);
  assert.equal(movida.actualizadas, 0);
  const cancelada = await aplicar(db, cal, []);
  assert.equal(cancelada.canceladas, 0);
  const [despues] = await reservasDe(db, ids.room101);
  assert.equal(despues.estado, 'reservada');
  assert.equal(new Date(despues.fecha_inicio).toISOString(), bogota(4, '15:00'));
  const avisos = await notificaciones(db, 'urgencia_operativa');
  assert.ok(avisos.some((a) => /pagos o check-in/.test(a.mensaje)));
});

test('importar: el reflejo de un bloqueo enviado por la app no crea reserva ni alerta', async () => {
  const db = await crearBase();
  // Venta en recepcion, exportada a Booking. Booking la devuelve como CLOSED.
  await db.query(`insert into public.reservas(hotel_id, habitacion_id, cliente_nombre, fecha_inicio, fecha_fin, estado)
    values ($1, $2, 'Walk-in', $3, $4, 'ocupada')`, [ids.hotelA, ids.room101, bogota(2, '15:00'), bogota(4, '12:00')]);
  // Reserva de Airbnb ya importada, tambien exportada a Booking.
  const calAirbnb = await guardarCalendario(db, ids.room101, 'airbnb');
  await aplicar(db, calAirbnb, [evento('a-9', 4, 6, 'Reserved')]);

  const calBooking = await guardarCalendario(db, ids.room101, 'booking');
  const r = await aplicar(db, calBooking, [evento('eco-1', 2, 4), evento('eco-2', 4, 6), evento('eco-3', 2, 6)]);
  assert.equal(r.reflejos, 3);
  assert.equal(r.creadas, 0);
  assert.equal(r.conflictos, 0);
  assert.equal((await reservasDe(db, ids.room101)).length, 2);
  assert.equal((await notificaciones(db, 'urgencia_operativa')).length, 0);

  // Si la reserva de Airbnb se cancela, el reflejo que Booking aun publica no se convierte en reserva.
  await aplicar(db, calAirbnb, []);
  const r2 = await aplicar(db, calBooking, [evento('eco-1', 2, 4), evento('eco-2', 4, 6)]);
  assert.equal(r2.creadas, 0);
  assert.equal((await reservasDe(db, ids.room101)).filter((x) => x.estado !== 'cancelada').length, 1);

  // El feed para Booking no le devuelve sus propias reservas; para Airbnb si.
  const calBooking102 = await guardarCalendario(db, ids.room102, 'booking');
  await aplicar(db, calBooking102, [evento('b-real', 10, 12)]);
  const token = await como(db, ids.adminA, async () => (await db.query(
    'select public.ota_ical_token_exportacion($1) as t', [ids.room102])).rows[0].t);
  const paraBooking = (await db.query("select public.ota_ical_feed($1, 'booking') as f", [token])).rows[0].f;
  const paraAirbnb = (await db.query("select public.ota_ical_feed($1, 'airbnb') as f", [token])).rows[0].f;
  assert.equal(paraBooking.eventos.length, 0);
  assert.deepEqual(paraAirbnb.eventos.map((e) => [e.desde, e.hasta]), [[dia(10), dia(12)]]);
});

test('importar: un cruce parcial es posible sobreventa y se avisa una sola vez', async () => {
  const db = await crearBase();
  await db.query(`insert into public.reservas(hotel_id, habitacion_id, cliente_nombre, fecha_inicio, fecha_fin, estado)
    values ($1, $2, 'Telefono', $3, $4, 'reservada')`, [ids.hotelA, ids.room101, bogota(5, '15:00'), bogota(6, '12:00')]);
  const cal = await guardarCalendario(db, ids.room101, 'expedia');

  const r1 = await aplicar(db, cal, [evento('e-1', 4, 7)]);
  assert.equal(r1.conflictos, 1);
  assert.equal(r1.creadas, 0);
  const r2 = await aplicar(db, cal, [evento('e-1', 4, 7)]);
  assert.equal(r2.conflictos, 0);
  const avisos = await notificaciones(db, 'urgencia_operativa');
  assert.equal(avisos.length, 2); // una vez, para admin y recepcion
  assert.match(avisos[0].mensaje, /Posible sobreventa: Expedia/);

  // Cuando la otra reserva se cancela, la de Expedia entra.
  await db.query("update public.reservas set estado = 'cancelada' where cliente_nombre = 'Telefono'");
  const r3 = await aplicar(db, cal, [evento('e-1', 4, 7)]);
  assert.equal(r3.creadas, 1);
});

test('quitar un calendario cancela solo las reservas futuras sin trabajar', async () => {
  const db = await crearBase();
  const cal = await guardarCalendario(db, ids.room101, 'booking');
  await aplicar(db, cal, [evento('b-1', 3, 4), evento('b-2', 6, 8)]);
  const reservas = await reservasDe(db, ids.room101);
  await db.query("update public.reservas set monto_pagado = 100 where id = $1", [reservas[1].id]);

  await assert.rejects(
    como(db, ids.recepA, () => db.query('select public.ota_ical_eliminar_calendario($1)', [cal])),
    /OTA_ICAL_NO_AUTORIZADO/
  );
  const r = await como(db, ids.adminA, async () => (await db.query('select public.ota_ical_eliminar_calendario($1) as r', [cal])).rows[0].r);
  assert.equal(r.canceladas, 1);
  const despues = await reservasDe(db, ids.room101);
  assert.deepEqual(despues.map((x) => x.estado), ['cancelada', 'reservada']);
  assert.equal((await db.query('select count(*)::int as n from public.ota_ical_eventos')).rows[0].n, 0);
});
