-- Atomic onboarding: preserve RLS and create only a new tenant for a new email signup.
create or replace function public.after_insert_hotel_add_config()
returns trigger language plpgsql set search_path = '' as $$
begin
  insert into public.configuracion_hotel(hotel_id,correo_remitente) values(new.id,'support@gestiondehotel.com');
  return new;
end;
$$;
create or replace function app_private.provision_landing_hotel()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_hotel uuid;
  v_name text;
  v_admin text;
  v_ref text;
  v_ref_user uuid;
  v_ref_hotel uuid;
  v_now timestamptz := now();
begin
  if new.raw_user_meta_data->'hotel_signup_v1' is distinct from 'true'::jsonb then return new; end if;
  if new.is_anonymous or new.is_sso_user or new.email is null or new.raw_app_meta_data->>'provider' is distinct from 'email' then
    raise exception 'Invalid hotel registration';
  end if;
  v_name := btrim(coalesce(new.raw_user_meta_data->>'hotel_name',''));
  v_admin := btrim(coalesce(new.raw_user_meta_data->>'full_name',''));
  if char_length(v_name) not between 1 and 160 or char_length(v_admin) not between 1 and 160 then
    raise exception 'Invalid hotel registration fields';
  end if;
  -- Metadata supplies descriptive fields only; server assigns a new tenant and fixed tenant-admin role.
  v_ref := new.raw_user_meta_data->>'referrer_id';
  if v_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select u.id,u.hotel_id into v_ref_user,v_ref_hotel from public.usuarios u join public.hoteles h on h.id=u.hotel_id
    where u.id=v_ref::uuid and u.id<>new.id and u.activo is true and h.activo is true;
  end if;
  insert into public.hoteles(nombre,correo,plan,estado_suscripcion,trial_inicio,trial_fin,suscripcion_fin,creado_por,referido_por)
  values(v_name,lower(new.email),'max','trial',v_now,v_now+interval '30 days',v_now+interval '30 days',new.id,v_ref_hotel)
  returning id into v_hotel;
  insert into public.usuarios(id,nombre,hotel_id,correo,rol) values(new.id,v_admin,v_hotel,lower(new.email),'admin');
  insert into public.usuarios_roles(usuario_id,rol_id,hotel_id) values(new.id,'76b034c3-e70d-44a1-98ee-9c6eabde6f2b',v_hotel);
  if v_ref_user is not null then
    insert into public.referidos(referidor_id,nombre_hotel_referido,estado,recompensa_otorgada)
    select v_ref_user,v_name,'trial',false where not exists(select 1 from public.referidos where referidor_id=v_ref_user and nombre_hotel_referido=v_name);
  end if;
  return new;
end;
$$;
revoke all on function app_private.provision_landing_hotel() from public,anon,authenticated;
drop trigger if exists on_auth_hotel_signup on auth.users;
create trigger on_auth_hotel_signup after insert on auth.users for each row execute function app_private.provision_landing_hotel();

-- Roll back synthetic test records in a subtransaction, leaving no fake hotels or users.
do $test$
declare
  v_id uuid := gen_random_uuid();
  v_other uuid := gen_random_uuid();
  v_hotel uuid;
  v_name text := 'onboarding-test-' || v_id::text;
begin
  begin
    insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data)
    values(v_id,v_id::text||'@example.invalid','{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('hotel_signup_v1',true,'hotel_name',v_name,'full_name','Test admin','rol','superadmin','hotel_id',v_other));
    select h.id into strict v_hotel from public.hoteles h join public.usuarios u on u.hotel_id=h.id
      join public.usuarios_roles ur on ur.usuario_id=u.id and ur.hotel_id=h.id
      where h.creado_por=v_id and h.nombre=v_name and h.plan='max' and h.estado_suscripcion='trial'
        and h.trial_fin-h.trial_inicio=interval '30 days' and u.id=v_id and u.rol='admin'
        and ur.rol_id='76b034c3-e70d-44a1-98ee-9c6eabde6f2b';
    if v_hotel=v_other or not exists(select 1 from public.configuracion_hotel where hotel_id=v_hotel) then raise exception 'Onboarding regression failed'; end if;
    insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data)
    values(v_other,v_other::text||'@example.invalid','{"provider":"email"}'::jsonb,'{"full_name":"Collaborator"}'::jsonb);
    if exists(select 1 from public.hoteles where creado_por=v_other) or exists(select 1 from public.usuarios where id=v_other) then raise exception 'Non-landing signup changed'; end if;
    if has_function_privilege('anon','app_private.provision_landing_hotel()','execute') or has_function_privilege('authenticated','app_private.provision_landing_hotel()','execute') then raise exception 'Onboarding function is exposed'; end if;
    raise exception using errcode='Z0001',message='Rollback successful onboarding test';
  exception when sqlstate 'Z0001' then null;
  end;
end;
$test$;
