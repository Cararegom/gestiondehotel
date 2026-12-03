-- Reject a nightly extension that does not advance the hotel's calendar by the purchased nights.
-- Preserve all existing authorization, idempotency, payment and service accounting.
DO $migration$
DECLARE
  definition text;
  updated_definition text;
  marker constant text := '  IF v_reserva.estado::text NOT IN (''activa'', ''ocupada'', ''check_in'', ''tiempo agotado'') THEN';
  guard constant text := $guard$
  -- The client describes nightly extensions using "N noche(s) adicional(es)".
  -- Validate the calendar-day delta before any payment or service is inserted.
  IF btrim(p_descripcion) ~* '^[1-9][0-9]{0,3} noche(\(s\)|s)?( adicional(\(es\)|es)?)?$' THEN
    IF (
      (p_nueva_fecha_fin AT TIME ZONE coalesce(
        (SELECT nullif(zona_horaria, '') FROM public.configuracion_hotel WHERE hotel_id = v_reserva.hotel_id),
        'America/Bogota'))::date
      -
      (p_fecha_fin_anterior AT TIME ZONE coalesce(
        (SELECT nullif(zona_horaria, '') FROM public.configuracion_hotel WHERE hotel_id = v_reserva.hotel_id),
        'America/Bogota'))::date
    ) IS DISTINCT FROM substring(btrim(p_descripcion) from '^[0-9]+')::integer THEN
      RAISE EXCEPTION 'EXTENSION_NOCHES_FECHA_INVALIDA: recarga la aplicación y verifica la nueva salida antes de cobrar'
        USING ERRCODE = '22023';
    END IF;
  END IF;
$guard$;
BEGIN
  SELECT pg_get_functiondef('public.extender_estancia_reserva_atomica(uuid,timestamptz,timestamptz,numeric,text,jsonb,uuid,uuid,text,timestamptz)'::regprocedure)
    INTO definition;
  IF strpos(definition, 'EXTENSION_NOCHES_FECHA_INVALIDA') > 0 THEN
    RETURN;
  END IF;
  IF strpos(definition, marker) = 0 THEN
    RAISE EXCEPTION 'Extension RPC differs from expected version; abort migration';
  END IF;
  updated_definition := replace(definition, marker, guard || E'\n' || marker);
  EXECUTE updated_definition;
END;
$migration$;
