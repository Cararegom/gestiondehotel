-- Sincronizacion de disponibilidad con Booking.com, Expedia, Airbnb y otros
-- sitios de reserva mediante iCal, por habitacion.
--
-- Exportar: cada habitacion tiene un token secreto. La funcion publica
-- ota-ical-feed entrega un .ics con las noches ocupadas en la app (reservas
-- vigentes, incluidas las de recepcion y telefono). No incluye nombres ni datos
-- de huespedes.
--
-- Importar: por habitacion se guarda el enlace iCal de cada sitio. La funcion
-- ota-ical-sync lo descarga cada pocos minutos y llama a
-- ota_ical_aplicar_eventos, que crea reservas "reservada" en la app, actualiza
-- fechas y cancela las que el sitio ya no muestra, siempre que nadie las haya
-- tocado (sin pagos ni check-in).
--
-- iCal no distingue una reserva de una fecha cerrada, y cada sitio vuelve a
-- publicar los bloqueos que recibe. Por eso, si las noches de un evento ya
-- estan ocupadas en la app, se guarda como "reflejo" y no se crea otra reserva.
-- Si el evento cruza solo una parte, se marca "conflicto" y se avisa al hotel.

begin;

-- ---------------------------------------------------------------------------
-- Autorizacion
-- ---------------------------------------------------------------------------

create or replace function public.ota_ical_actor_es_admin(p_hotel_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select auth.uid() is not null
     and p_hotel_id is not null
     and exists (
       select 1
         from public.usuarios u
        where u.id = auth.uid()
          and u.activo is true
          and u.hotel_id = p_hotel_id
          and (
            lower(trim(coalesce(u.rol, ''))) in ('admin', 'administrador')
            or exists (
              select 1
                from public.usuarios_roles ur
                join public.roles r on r.id = ur.rol_id
               where ur.usuario_id = u.id
                 and ur.hotel_id = p_hotel_id
                 and lower(trim(r.nombre)) in ('admin', 'administrador')
            )
            or exists (
              select 1 from public.hoteles h
               where h.id = p_hotel_id and h.creado_por = u.id
            )
          )
     );
$$;

revoke all on function public.ota_ical_actor_es_admin(uuid) from public, anon;
grant execute on function public.ota_ical_actor_es_admin(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

create table if not exists public.ota_ical_exportaciones (
  habitacion_id uuid primary key references public.habitaciones(id) on delete cascade,
  hotel_id uuid not null references public.hoteles(id) on delete cascade,
  token text not null unique check (token ~ '^[a-f0-9]{64}$'),
  creado_en timestamptz not null default now(),
  rotado_en timestamptz,
  ultimo_acceso timestamptz
);

create table if not exists public.ota_ical_calendarios (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references public.hoteles(id) on delete cascade,
  habitacion_id uuid not null references public.habitaciones(id) on delete cascade,
  canal text not null check (canal in ('booking', 'expedia', 'airbnb', 'vrbo', 'otro')),
  url text not null check (url ~ '^https://[^[:space:]]+$' and length(url) <= 2048),
  activo boolean not null default true,
  ultima_sincronizacion timestamptz,
  ultimo_estado text check (ultimo_estado in ('ok', 'error')),
  ultimo_error text,
  eventos_vigentes integer not null default 0,
  creado_por uuid,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  unique (habitacion_id, canal)
);

create index if not exists ota_ical_calendarios_hotel_idx
  on public.ota_ical_calendarios (hotel_id);
create index if not exists ota_ical_calendarios_pendientes_idx
  on public.ota_ical_calendarios (ultima_sincronizacion nulls first)
  where activo;

create table if not exists public.ota_ical_eventos (
  id uuid primary key default gen_random_uuid(),
  calendario_id uuid not null references public.ota_ical_calendarios(id) on delete cascade,
  hotel_id uuid not null references public.hoteles(id) on delete cascade,
  habitacion_id uuid not null references public.habitaciones(id) on delete cascade,
  uid text not null check (length(uid) between 1 and 500),
  fecha_inicio timestamptz not null,
  fecha_fin timestamptz not null,
  resumen text,
  estado text not null default 'activo'
    check (estado in ('activo', 'reflejo', 'conflicto', 'cancelado')),
  reserva_id uuid references public.reservas(id) on delete set null,
  conflicto_reserva_id uuid references public.reservas(id) on delete set null,
  visto_en timestamptz not null default now(),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  unique (calendario_id, uid),
  check (fecha_fin > fecha_inicio)
);

create index if not exists ota_ical_eventos_reserva_idx
  on public.ota_ical_eventos (reserva_id) where reserva_id is not null;
create index if not exists ota_ical_eventos_hotel_idx
  on public.ota_ical_eventos (hotel_id, estado);

alter table public.ota_ical_exportaciones enable row level security;
alter table public.ota_ical_calendarios enable row level security;
alter table public.ota_ical_eventos enable row level security;

-- Solo lectura para administradores del hotel; toda escritura pasa por RPC.
drop policy if exists ota_ical_exportaciones_admin_select on public.ota_ical_exportaciones;
create policy ota_ical_exportaciones_admin_select on public.ota_ical_exportaciones
  for select to authenticated using (public.ota_ical_actor_es_admin(hotel_id));

drop policy if exists ota_ical_calendarios_admin_select on public.ota_ical_calendarios;
create policy ota_ical_calendarios_admin_select on public.ota_ical_calendarios
  for select to authenticated using (public.ota_ical_actor_es_admin(hotel_id));

drop policy if exists ota_ical_eventos_admin_select on public.ota_ical_eventos;
create policy ota_ical_eventos_admin_select on public.ota_ical_eventos
  for select to authenticated using (public.ota_ical_actor_es_admin(hotel_id));

revoke all on public.ota_ical_exportaciones, public.ota_ical_calendarios, public.ota_ical_eventos
  from public, anon, authenticated;
grant select on public.ota_ical_exportaciones, public.ota_ical_calendarios, public.ota_ical_eventos
  to authenticated;
grant all on public.ota_ical_exportaciones, public.ota_ical_calendarios, public.ota_ical_eventos
  to service_role;

-- ---------------------------------------------------------------------------
-- Utilidades de fechas
-- ---------------------------------------------------------------------------

-- Zona horaria y horas de check-in/check-out del hotel.
create or replace function public.ota_ical_horario_hotel(
  p_hotel_id uuid,
  out zona text,
  out checkin time,
  out checkout time
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_checkin_txt text;
  v_checkout_txt text;
begin
  select tz.name, c.checkin_hora_config, c.checkout_hora_config
    into zona, checkin, checkout
    from public.configuracion_hotel c
    left join pg_catalog.pg_timezone_names tz on tz.name = btrim(c.zona_horaria)
   where c.hotel_id = p_hotel_id
   limit 1;

  if checkin is null or checkout is null then
    select h.checkin_hora, h.checkout_hora into v_checkin_txt, v_checkout_txt
      from public.hoteles h where h.id = p_hotel_id;
    begin
      checkin := coalesce(checkin, nullif(btrim(v_checkin_txt), '')::time);
      checkout := coalesce(checkout, nullif(btrim(v_checkout_txt), '')::time);
    exception when others then
      null;
    end;
  end if;

  zona := coalesce(zona, 'America/Bogota');
  checkin := coalesce(checkin, time '15:00');
  checkout := coalesce(checkout, time '12:00');
end;
$$;

-- Convierte un valor de fecha iCal ya normalizado por la funcion Edge:
--   {"tipo":"fecha","valor":"2026-12-10"}             -> fecha + hora del hotel
--   {"tipo":"utc","valor":"2026-12-10T15:00:00Z"}      -> instante UTC
--   {"tipo":"local","valor":"2026-12-10T15:00:00"}     -> hora local del hotel
create or replace function public.ota_ical_a_timestamp(
  p_valor jsonb,
  p_zona text,
  p_hora time
)
returns timestamptz
language plpgsql
stable
set search_path = pg_catalog, public
as $$
declare
  v_tipo text := p_valor->>'tipo';
  v_txt text := btrim(coalesce(p_valor->>'valor', ''));
begin
  if v_tipo = 'fecha' and v_txt ~ '^\d{4}-\d{2}-\d{2}$' then
    return ((v_txt::date + p_hora)::timestamp) at time zone p_zona;
  elsif v_tipo = 'utc' and v_txt ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$' then
    return v_txt::timestamptz;
  elsif v_tipo = 'local' and v_txt ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$' then
    return (v_txt::timestamp) at time zone p_zona;
  end if;
  return null;
exception when others then
  return null;
end;
$$;

-- Noches que bloquea una estancia [p_inicio, p_fin). La noche N va de N a la
-- hora de check-in hasta N+1 a la hora de check-out; una estancia la bloquea si
-- se cruza con ese intervalo. noche_hasta es exclusiva (DTEND de iCal).
create or replace function public.ota_ical_noches(
  p_inicio timestamptz,
  p_fin timestamptz,
  p_zona text,
  p_checkin time,
  p_checkout time,
  out noche_desde date,
  out noche_hasta date
)
language plpgsql
stable
set search_path = pg_catalog, public
as $$
declare
  v_fin_local timestamp;
begin
  noche_desde := ((p_inicio at time zone p_zona) - p_checkout::interval)::date;
  v_fin_local := (p_fin at time zone p_zona) - p_checkin::interval;
  noche_hasta := case
    when v_fin_local::time = time '00:00' then v_fin_local::date
    else v_fin_local::date + 1
  end;
end;
$$;

-- Estados de reserva que ocupan la habitacion (mismos que validar_cruce_reserva).
create or replace function public.ota_ical_estado_bloquea(p_estado public.estado_reserva_enum)
returns boolean
language sql
immutable
set search_path = pg_catalog, public
as $$
  select p_estado::text in (
    'pendiente', 'reservada', 'confirmada', 'check_in', 'activa', 'ocupada', 'tiempo agotado'
  );
$$;

-- Reserva importada que nadie ha trabajado: se puede mover o cancelar sola.
create or replace function public.ota_ical_reserva_intocada(p_reserva_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
      from public.reservas r
     where r.id = p_reserva_id
       and r.estado::text in ('reservada', 'pendiente', 'confirmada')
       and coalesce(r.monto_pagado, 0) = 0
       and not exists (select 1 from public.pagos_reserva p where p.reserva_id = r.id)
  );
$$;

create or replace function public.ota_ical_nombre_canal(p_canal text)
returns text
language sql
immutable
set search_path = pg_catalog, public
as $$
  select case p_canal
    when 'booking' then 'Booking.com'
    when 'expedia' then 'Expedia'
    when 'airbnb' then 'Airbnb'
    when 'vrbo' then 'Vrbo'
    else 'Otro sitio'
  end;
$$;

-- Aviso a administradores y recepcion del hotel.
create or replace function public.ota_ical_notificar(
  p_hotel_id uuid,
  p_tipo text,
  p_mensaje text,
  p_reserva_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  insert into public.notificaciones (
    hotel_id, usuario_id, user_id, rol_destino, tipo, mensaje, entidad_tipo, entidad_id, leida
  )
  select p_hotel_id, u.id, u.id, null, p_tipo::public.tipo_notificacion_enum,
         left(p_mensaje, 500), 'reserva', p_reserva_id, false
    from public.usuarios u
   where u.hotel_id = p_hotel_id
     and u.activo is true
     and lower(trim(coalesce(u.rol, ''))) in ('admin', 'administrador', 'recepcionista');
end;
$$;

-- ---------------------------------------------------------------------------
-- Exportar: feed por token
-- ---------------------------------------------------------------------------

-- Devuelve las noches ocupadas de la habitacion del token. p_excluir_canal deja
-- fuera las reservas que llegaron de ese mismo sitio, para no devolverle sus
-- propias reservas como bloqueos.
create or replace function public.ota_ical_feed(p_token text, p_excluir_canal text default null)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_exp public.ota_ical_exportaciones%rowtype;
  v_hab public.habitaciones%rowtype;
  v_hotel_nombre text;
  v_h record;
  v_eventos jsonb;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then
    return null;
  end if;

  select * into v_exp from public.ota_ical_exportaciones where token = p_token;
  if not found then
    return null;
  end if;

  select * into v_hab from public.habitaciones
   where id = v_exp.habitacion_id and hotel_id = v_exp.hotel_id;
  if not found then
    return null;
  end if;

  select nombre into v_hotel_nombre from public.hoteles where id = v_exp.hotel_id;
  select * into v_h from public.ota_ical_horario_hotel(v_exp.hotel_id);

  update public.ota_ical_exportaciones
     set ultimo_acceso = now()
   where habitacion_id = v_exp.habitacion_id
     and (ultimo_acceso is null or ultimo_acceso < now() - interval '1 minute');

  select coalesce(jsonb_agg(jsonb_build_object(
           'uid', x.id::text,
           'desde', x.noche_desde,
           'hasta', x.noche_hasta,
           'actualizado', x.actualizado
         ) order by x.noche_desde), '[]'::jsonb)
    into v_eventos
    from (
      select r.id, n.noche_desde, n.noche_hasta,
             coalesce(r.actualizado_en, r.creado_en, now()) as actualizado
        from public.reservas r
        cross join lateral public.ota_ical_noches(
          r.fecha_inicio, r.fecha_fin, v_h.zona, v_h.checkin, v_h.checkout
        ) n
       where r.hotel_id = v_exp.hotel_id
         and r.habitacion_id = v_exp.habitacion_id
         and public.ota_ical_estado_bloquea(r.estado)
         and r.fecha_fin > now() - interval '1 day'
         and r.fecha_inicio < now() + interval '2 years'
         and r.fecha_fin > r.fecha_inicio
         and n.noche_hasta > n.noche_desde
         and (
           p_excluir_canal is null
           or not exists (
             select 1
               from public.ota_ical_eventos e
               join public.ota_ical_calendarios c on c.id = e.calendario_id
              where e.reserva_id = r.id and c.canal = p_excluir_canal
           )
         )
    ) x;

  return jsonb_build_object(
    'hotel', coalesce(v_hotel_nombre, 'Hotel'),
    'habitacion', v_hab.nombre,
    'zona', v_h.zona,
    'eventos', v_eventos
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Importar: aplicar los eventos descargados de un calendario
-- ---------------------------------------------------------------------------

create or replace function public.ota_ical_aplicar_eventos(p_calendario_id uuid, p_eventos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_cal public.ota_ical_calendarios%rowtype;
  v_hab public.habitaciones%rowtype;
  v_h record;
  v_canal text;
  v_ev jsonb;
  v_uid text;
  v_resumen text;
  v_ini timestamptz;
  v_fin timestamptz;
  v_row public.ota_ical_eventos%rowtype;
  v_existe boolean;
  v_reserva public.reservas%rowtype;
  v_conflicto uuid;
  v_cubierto boolean;
  v_noches record;
  v_nueva_id uuid;
  v_vistos uuid[] := '{}';
  v_ahora timestamptz := now();
  v_creadas int := 0;
  v_actualizadas int := 0;
  v_canceladas int := 0;
  v_conflictos int := 0;
  v_reflejos int := 0;
  v_ignorados int := 0;
  v_fechas text;
begin
  if coalesce(jsonb_typeof(p_eventos), '') <> 'array' then
    raise exception 'OTA_ICAL_EVENTOS_INVALIDOS' using errcode = '22023';
  end if;
  if jsonb_array_length(p_eventos) > 3000 then
    raise exception 'OTA_ICAL_DEMASIADOS_EVENTOS' using errcode = '22023';
  end if;

  select * into v_cal from public.ota_ical_calendarios where id = p_calendario_id for update;
  if not found then
    raise exception 'OTA_ICAL_CALENDARIO_NO_EXISTE' using errcode = 'P0002';
  end if;
  if not v_cal.activo then
    return jsonb_build_object('ok', false, 'motivo', 'inactivo');
  end if;

  select * into v_hab from public.habitaciones
   where id = v_cal.habitacion_id and hotel_id = v_cal.hotel_id;
  if not found then
    raise exception 'OTA_ICAL_HABITACION_INVALIDA' using errcode = 'P0002';
  end if;

  select * into v_h from public.ota_ical_horario_hotel(v_cal.hotel_id);
  v_canal := public.ota_ical_nombre_canal(v_cal.canal);

  for v_ev in select value from jsonb_array_elements(p_eventos) loop
    v_uid := left(nullif(btrim(coalesce(v_ev->>'uid', '')), ''), 500);
    v_resumen := left(nullif(btrim(coalesce(v_ev->>'resumen', '')), ''), 200);
    v_ini := public.ota_ical_a_timestamp(v_ev->'inicio', v_h.zona, v_h.checkin);
    v_fin := public.ota_ical_a_timestamp(v_ev->'fin', v_h.zona, v_h.checkout);

    if v_uid is null or v_ini is null or v_fin is null or v_fin <= v_ini
       or v_fin - v_ini > interval '120 days' then
      v_ignorados := v_ignorados + 1;
      continue;
    end if;
    -- El pasado y lo muy lejano no se tocan.
    if v_fin <= v_ahora or v_ini > v_ahora + interval '2 years' then
      continue;
    end if;

    -- Buscar por UID; si el sitio cambia los UID en cada descarga, emparejar por fechas.
    select * into v_row from public.ota_ical_eventos
     where calendario_id = v_cal.id and uid = v_uid
     for update;
    v_existe := found;
    if not v_existe then
      select * into v_row from public.ota_ical_eventos
       where calendario_id = v_cal.id
         and fecha_inicio = v_ini and fecha_fin = v_fin
         and estado <> 'cancelado'
         and not (id = any(v_vistos))
       order by creado_en
       limit 1
       for update;
      v_existe := found;
    end if;

    if v_existe and v_row.id = any(v_vistos) then
      -- UID repetido dentro del mismo archivo.
      continue;
    end if;

    if v_existe then
      update public.ota_ical_eventos
         set uid = v_uid, resumen = v_resumen, visto_en = v_ahora, actualizado_en = v_ahora,
             fecha_inicio = v_ini, fecha_fin = v_fin
       where id = v_row.id
      returning * into v_row;
    else
      insert into public.ota_ical_eventos (
        calendario_id, hotel_id, habitacion_id, uid, fecha_inicio, fecha_fin, resumen, estado, visto_en
      ) values (
        v_cal.id, v_cal.hotel_id, v_cal.habitacion_id, v_uid, v_ini, v_fin, v_resumen, 'conflicto', v_ahora
      )
      returning * into v_row;
      -- Estado provisional: se decide abajo.
      v_row.estado := 'nuevo';
    end if;
    v_vistos := v_vistos || v_row.id;

    v_fechas := to_char(v_ini at time zone v_h.zona, 'DD/MM/YYYY') || ' al '
             || to_char(v_fin at time zone v_h.zona, 'DD/MM/YYYY');

    -- 1) Ya tiene una reserva vigente en la app: mover fechas si cambiaron.
    if v_row.reserva_id is not null and v_row.estado = 'activo' then
      select * into v_reserva from public.reservas where id = v_row.reserva_id for update;
      if found and public.ota_ical_estado_bloquea(v_reserva.estado) then
        if (v_reserva.fecha_inicio, v_reserva.fecha_fin) is distinct from (v_ini, v_fin)
           and public.ota_ical_reserva_intocada(v_reserva.id) then
          select r.id into v_conflicto
            from public.reservas r
           where r.habitacion_id = v_cal.habitacion_id
             and r.id <> v_reserva.id
             and public.ota_ical_estado_bloquea(r.estado)
             and tstzrange(r.fecha_inicio, r.fecha_fin, '[)') && tstzrange(v_ini, v_fin, '[)')
           limit 1;
          if v_conflicto is null then
            update public.reservas
               set fecha_inicio = v_ini,
                   fecha_fin = v_fin,
                   cantidad_duracion = greatest(1, (v_fin at time zone v_h.zona)::date - (v_ini at time zone v_h.zona)::date)
             where id = v_reserva.id;
            v_actualizadas := v_actualizadas + 1;
            perform public.ota_ical_notificar(v_cal.hotel_id, 'reserva_actualizada',
              v_canal || ' cambio las fechas de la reserva de la habitacion ' || v_hab.nombre || ': ' || v_fechas || '.',
              v_reserva.id);
          else
            update public.ota_ical_eventos set conflicto_reserva_id = v_conflicto where id = v_row.id;
            if v_row.conflicto_reserva_id is distinct from v_conflicto then
              v_conflictos := v_conflictos + 1;
              perform public.ota_ical_notificar(v_cal.hotel_id, 'urgencia_operativa',
                'Posible sobreventa: ' || v_canal || ' movio una reserva de la habitacion ' || v_hab.nombre
                || ' a ' || v_fechas || ', y esas fechas ya estan ocupadas en la app.', v_conflicto);
            end if;
          end if;
        end if;
        continue;
      end if;
      -- Si el personal la cancelo o la termino, respetar esa decision.
      if found then
        continue;
      end if;
      -- La reserva fue borrada: se intenta crear de nuevo abajo.
    end if;

    -- 2) Reflejo: seguir sin crear reserva mientras las fechas no cambien.
    if v_row.estado = 'reflejo' then
      continue;
    end if;

    -- 3) Evento nuevo, en conflicto o reaparecido: crear reserva si la habitacion esta libre.
    select r.id into v_conflicto
      from public.reservas r
     where r.habitacion_id = v_cal.habitacion_id
       and public.ota_ical_estado_bloquea(r.estado)
       and tstzrange(r.fecha_inicio, r.fecha_fin, '[)') && tstzrange(v_ini, v_fin, '[)')
     order by r.fecha_inicio
     limit 1;

    if v_conflicto is null then
      insert into public.reservas (
        hotel_id, habitacion_id, cliente_nombre, fecha_inicio, fecha_fin, estado,
        monto_total, monto_pagado, cantidad_huespedes, tipo_duracion, cantidad_duracion,
        origen_reserva, notas, external_event_id
      ) values (
        v_cal.hotel_id, v_cal.habitacion_id, 'Reserva ' || v_canal || ' (iCal)', v_ini, v_fin,
        'reservada'::public.estado_reserva_enum, 0, 0, 1, 'noches',
        greatest(1, (v_fin at time zone v_h.zona)::date - (v_ini at time zone v_h.zona)::date),
        'ical_' || v_cal.canal,
        'Importada automaticamente desde ' || v_canal || ' por iCal. iCal no trae nombre ni precio: '
          || 'completa los datos del huesped y el valor cuando llegue. Puede ser tambien una fecha cerrada en '
          || v_canal || '.',
        left('ical:' || v_cal.canal || ':' || v_uid, 500)
      )
      returning id into v_nueva_id;

      update public.ota_ical_eventos
         set estado = 'activo', reserva_id = v_nueva_id, conflicto_reserva_id = null
       where id = v_row.id;
      v_creadas := v_creadas + 1;
      perform public.ota_ical_notificar(v_cal.hotel_id, 'nueva_reserva_web',
        'Nueva reserva de ' || v_canal || ' en la habitacion ' || v_hab.nombre || ': ' || v_fechas || '.',
        v_nueva_id);
      continue;
    end if;

    -- Hay cruce. Si todas las noches del evento ya estan ocupadas en la app por
    -- reservas que no vienen de este mismo calendario, es el reflejo de un
    -- bloqueo que la app le envio a este sitio.
    select * into v_noches from public.ota_ical_noches(v_ini, v_fin, v_h.zona, v_h.checkin, v_h.checkout);
    select not exists (
      select 1
        from generate_series(v_noches.noche_desde, v_noches.noche_hasta - 1, interval '1 day') g(noche)
       where not exists (
         select 1
           from public.reservas r
           cross join lateral public.ota_ical_noches(r.fecha_inicio, r.fecha_fin, v_h.zona, v_h.checkin, v_h.checkout) rn
          where r.habitacion_id = v_cal.habitacion_id
            and public.ota_ical_estado_bloquea(r.estado)
            and r.fecha_fin > r.fecha_inicio
            and tstzrange(r.fecha_inicio, r.fecha_fin, '[)') && tstzrange(v_ini - interval '2 days', v_fin + interval '2 days', '[)')
            and g.noche::date >= rn.noche_desde and g.noche::date < rn.noche_hasta
            and not exists (
              select 1 from public.ota_ical_eventos e
               where e.reserva_id = r.id and e.calendario_id = v_cal.id
            )
       )
    ) into v_cubierto;

    if v_cubierto then
      update public.ota_ical_eventos
         set estado = 'reflejo', reserva_id = null, conflicto_reserva_id = v_conflicto
       where id = v_row.id;
      v_reflejos := v_reflejos + 1;
    else
      update public.ota_ical_eventos
         set estado = 'conflicto', reserva_id = null, conflicto_reserva_id = v_conflicto
       where id = v_row.id;
      if v_row.estado is distinct from 'conflicto' or v_row.conflicto_reserva_id is distinct from v_conflicto then
        v_conflictos := v_conflictos + 1;
        perform public.ota_ical_notificar(v_cal.hotel_id, 'urgencia_operativa',
          'Posible sobreventa: ' || v_canal || ' tiene ocupada la habitacion ' || v_hab.nombre || ' del '
          || v_fechas || ', y esas fechas se cruzan con otra reserva de la app.', v_conflicto);
      end if;
    end if;
  end loop;

  -- Eventos futuros que el sitio ya no muestra: la reserva se cancelo alla.
  for v_row in
    select * from public.ota_ical_eventos
     where calendario_id = v_cal.id
       and estado <> 'cancelado'
       and fecha_fin > v_ahora
       and not (id = any(v_vistos))
     for update
  loop
    update public.ota_ical_eventos
       set estado = 'cancelado', actualizado_en = v_ahora
     where id = v_row.id;

    if v_row.reserva_id is not null and v_row.estado = 'activo' then
      v_fechas := to_char(v_row.fecha_inicio at time zone v_h.zona, 'DD/MM/YYYY') || ' al '
               || to_char(v_row.fecha_fin at time zone v_h.zona, 'DD/MM/YYYY');
      if public.ota_ical_reserva_intocada(v_row.reserva_id) then
        update public.reservas
           set estado = 'cancelada'::public.estado_reserva_enum,
               fecha_cancelacion = v_ahora,
               notas = left(coalesce(notas, '') || E'\nCancelada automaticamente: ' || v_canal
                            || ' ya no muestra esta reserva.', 4000)
         where id = v_row.reserva_id;
        v_canceladas := v_canceladas + 1;
        perform public.ota_ical_notificar(v_cal.hotel_id, 'reserva_cancelada',
          v_canal || ' cancelo la reserva de la habitacion ' || v_hab.nombre || ' (' || v_fechas || ').',
          v_row.reserva_id);
      elsif exists (
        select 1 from public.reservas r
         where r.id = v_row.reserva_id and public.ota_ical_estado_bloquea(r.estado)
      ) then
        perform public.ota_ical_notificar(v_cal.hotel_id, 'urgencia_operativa',
          v_canal || ' ya no muestra la reserva de la habitacion ' || v_hab.nombre || ' (' || v_fechas
          || '), pero tiene pagos o check-in en la app. Revisala.', v_row.reserva_id);
      end if;
    end if;
  end loop;

  update public.ota_ical_calendarios
     set ultima_sincronizacion = v_ahora,
         ultimo_estado = 'ok',
         ultimo_error = null,
         eventos_vigentes = (
           select count(*) from public.ota_ical_eventos
            where calendario_id = v_cal.id and estado <> 'cancelado' and fecha_fin > v_ahora
         ),
         actualizado_en = v_ahora
   where id = v_cal.id;

  -- Limpieza de historial viejo.
  delete from public.ota_ical_eventos
   where calendario_id = v_cal.id and fecha_fin < v_ahora - interval '90 days';

  return jsonb_build_object(
    'ok', true,
    'creadas', v_creadas,
    'actualizadas', v_actualizadas,
    'canceladas', v_canceladas,
    'conflictos', v_conflictos,
    'reflejos', v_reflejos,
    'ignorados', v_ignorados
  );
end;
$$;

create or replace function public.ota_ical_registrar_error(p_calendario_id uuid, p_error text)
returns void
language sql
security definer
set search_path = pg_catalog, public
as $$
  update public.ota_ical_calendarios
     set ultima_sincronizacion = now(),
         ultimo_estado = 'error',
         ultimo_error = left(coalesce(p_error, 'error'), 300),
         actualizado_en = now()
   where id = p_calendario_id;
$$;

-- ---------------------------------------------------------------------------
-- Configuracion (administradores del hotel)
-- ---------------------------------------------------------------------------

create or replace function public.ota_ical_hotel_de_habitacion_admin(p_habitacion_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_hotel uuid;
begin
  select hotel_id into v_hotel from public.habitaciones where id = p_habitacion_id;
  if v_hotel is null or not public.ota_ical_actor_es_admin(v_hotel) then
    raise exception 'OTA_ICAL_NO_AUTORIZADO' using errcode = '42501';
  end if;
  return v_hotel;
end;
$$;

-- Devuelve el token de exportacion de la habitacion; lo crea si no existe y lo
-- cambia si p_rotar (el enlace anterior deja de funcionar).
create or replace function public.ota_ical_token_exportacion(p_habitacion_id uuid, p_rotar boolean default false)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_hotel uuid := public.ota_ical_hotel_de_habitacion_admin(p_habitacion_id);
  v_token text;
  v_nuevo text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  select token into v_token from public.ota_ical_exportaciones where habitacion_id = p_habitacion_id;
  if v_token is null then
    insert into public.ota_ical_exportaciones (habitacion_id, hotel_id, token)
    values (p_habitacion_id, v_hotel, v_nuevo)
    returning token into v_token;
  elsif coalesce(p_rotar, false) then
    update public.ota_ical_exportaciones
       set token = v_nuevo, rotado_en = now(), ultimo_acceso = null
     where habitacion_id = p_habitacion_id
    returning token into v_token;
  end if;
  return v_token;
end;
$$;

create or replace function public.ota_ical_guardar_calendario(
  p_habitacion_id uuid,
  p_canal text,
  p_url text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_hotel uuid := public.ota_ical_hotel_de_habitacion_admin(p_habitacion_id);
  v_url text := btrim(coalesce(p_url, ''));
  v_id uuid;
begin
  if p_canal is null or p_canal not in ('booking', 'expedia', 'airbnb', 'vrbo', 'otro') then
    raise exception 'OTA_ICAL_CANAL_INVALIDO' using errcode = '22023';
  end if;
  if v_url ~* '^webcal://' then
    v_url := 'https://' || substr(v_url, 10);
  end if;
  if v_url !~* '^https://[a-z0-9-]+(\.[a-z0-9-]+)+([/?][^[:space:]]*)?$' or length(v_url) > 2048 then
    raise exception 'OTA_ICAL_URL_INVALIDA: el enlace debe empezar por https:// y ser de un sitio web' using errcode = '22023';
  end if;
  if v_url ~* '^https://[0-9.]+([/?]|$)'
     or v_url ~* '^https://[^/?]*\.(local|internal|localhost)([/?]|$)' then
    raise exception 'OTA_ICAL_URL_INVALIDA: direccion no permitida' using errcode = '22023';
  end if;

  insert into public.ota_ical_calendarios (hotel_id, habitacion_id, canal, url, creado_por)
  values (v_hotel, p_habitacion_id, p_canal, v_url, auth.uid())
  on conflict (habitacion_id, canal) do update
     set url = excluded.url,
         activo = true,
         ultimo_estado = case when public.ota_ical_calendarios.url = excluded.url
                              then public.ota_ical_calendarios.ultimo_estado else null end,
         ultimo_error = case when public.ota_ical_calendarios.url = excluded.url
                             then public.ota_ical_calendarios.ultimo_error else null end,
         ultima_sincronizacion = case when public.ota_ical_calendarios.url = excluded.url
                                      then public.ota_ical_calendarios.ultima_sincronizacion else null end,
         actualizado_en = now()
  returning id into v_id;
  return v_id;
end;
$$;

-- Quita el calendario. Las reservas futuras que importo y nadie ha trabajado
-- se cancelan; las demas se conservan.
create or replace function public.ota_ical_eliminar_calendario(p_calendario_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_cal public.ota_ical_calendarios%rowtype;
  v_canceladas int := 0;
  v_ev record;
begin
  select * into v_cal from public.ota_ical_calendarios where id = p_calendario_id for update;
  if not found or not public.ota_ical_actor_es_admin(v_cal.hotel_id) then
    raise exception 'OTA_ICAL_NO_AUTORIZADO' using errcode = '42501';
  end if;

  for v_ev in
    select e.reserva_id from public.ota_ical_eventos e
     where e.calendario_id = v_cal.id and e.estado = 'activo'
       and e.reserva_id is not null and e.fecha_fin > now()
  loop
    if public.ota_ical_reserva_intocada(v_ev.reserva_id) then
      update public.reservas
         set estado = 'cancelada'::public.estado_reserva_enum,
             fecha_cancelacion = now(),
             cancelado_por_usuario_id = auth.uid(),
             notas = left(coalesce(notas, '') || E'\nCancelada al desconectar el calendario iCal de '
                          || public.ota_ical_nombre_canal(v_cal.canal) || '.', 4000)
       where id = v_ev.reserva_id;
      v_canceladas := v_canceladas + 1;
    end if;
  end loop;

  delete from public.ota_ical_calendarios where id = v_cal.id;
  return jsonb_build_object('ok', true, 'canceladas', v_canceladas);
end;
$$;

-- ---------------------------------------------------------------------------
-- Permisos de funciones
-- ---------------------------------------------------------------------------

revoke all on function public.ota_ical_horario_hotel(uuid) from public, anon, authenticated;
revoke all on function public.ota_ical_a_timestamp(jsonb, text, time) from public, anon, authenticated;
revoke all on function public.ota_ical_noches(timestamptz, timestamptz, text, time, time) from public, anon, authenticated;
revoke all on function public.ota_ical_estado_bloquea(public.estado_reserva_enum) from public, anon, authenticated;
revoke all on function public.ota_ical_reserva_intocada(uuid) from public, anon, authenticated;
revoke all on function public.ota_ical_nombre_canal(text) from public, anon, authenticated;
revoke all on function public.ota_ical_notificar(uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.ota_ical_feed(text, text) from public, anon, authenticated;
revoke all on function public.ota_ical_aplicar_eventos(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.ota_ical_registrar_error(uuid, text) from public, anon, authenticated;
revoke all on function public.ota_ical_hotel_de_habitacion_admin(uuid) from public, anon, authenticated;
revoke all on function public.ota_ical_token_exportacion(uuid, boolean) from public, anon;
revoke all on function public.ota_ical_guardar_calendario(uuid, text, text) from public, anon;
revoke all on function public.ota_ical_eliminar_calendario(uuid) from public, anon;

grant execute on function public.ota_ical_horario_hotel(uuid) to service_role;
grant execute on function public.ota_ical_a_timestamp(jsonb, text, time) to service_role;
grant execute on function public.ota_ical_noches(timestamptz, timestamptz, text, time, time) to service_role;
grant execute on function public.ota_ical_estado_bloquea(public.estado_reserva_enum) to service_role;
grant execute on function public.ota_ical_reserva_intocada(uuid) to service_role;
grant execute on function public.ota_ical_nombre_canal(text) to service_role;
grant execute on function public.ota_ical_notificar(uuid, text, text, uuid) to service_role;
grant execute on function public.ota_ical_feed(text, text) to service_role;
grant execute on function public.ota_ical_aplicar_eventos(uuid, jsonb) to service_role;
grant execute on function public.ota_ical_registrar_error(uuid, text) to service_role;
grant execute on function public.ota_ical_hotel_de_habitacion_admin(uuid) to service_role;
grant execute on function public.ota_ical_token_exportacion(uuid, boolean) to authenticated, service_role;
grant execute on function public.ota_ical_guardar_calendario(uuid, text, text) to authenticated, service_role;
grant execute on function public.ota_ical_eliminar_calendario(uuid) to authenticated, service_role;

commit;

-- ---------------------------------------------------------------------------
-- Programacion: cada 10 minutos, si pg_cron, pg_net y los secretos existen
-- (los mismos que usa bank-outlook-sync: bank_email_project_url y
-- bank_email_cron_secret, este ultimo igual a CRON_SECRET de las funciones).
-- ---------------------------------------------------------------------------

do $cron$
declare
  v_listo boolean;
begin
  if not exists (select 1 from pg_namespace where nspname = 'cron')
     or not exists (select 1 from pg_namespace where nspname = 'vault') then
    raise notice 'ota-ical-sync: pg_cron o vault no disponibles; programar manualmente.';
    return;
  end if;
  if not exists (select 1 from pg_namespace where nspname = 'net') then
    raise notice 'ota-ical-sync: pg_net no disponible; programar manualmente.';
    return;
  end if;
  execute $q$
    select count(distinct name) = 2 from vault.secrets
     where name in ('bank_email_cron_secret', 'bank_email_project_url')
  $q$ into v_listo;
  if v_listo then
    perform cron.unschedule(jobid) from cron.job where jobname = 'ota-ical-sync-every-10-minutes';
    perform cron.schedule('ota-ical-sync-every-10-minutes', '*/10 * * * *', $job$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'bank_email_project_url' order by created_at desc limit 1) || '/functions/v1/ota-ical-sync',
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret',
          (select decrypted_secret from vault.decrypted_secrets where name = 'bank_email_cron_secret' order by created_at desc limit 1)),
        body := '{}'::jsonb, timeout_milliseconds := 120000);
    $job$);
  else
    raise notice 'ota-ical-sync: faltan los secretos bank_email_project_url y bank_email_cron_secret en vault.';
  end if;
end;
$cron$;
