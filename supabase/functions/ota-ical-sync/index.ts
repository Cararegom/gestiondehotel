// Importa los calendarios iCal de Booking.com, Expedia, Airbnb y otros sitios.
//
// Dos formas de llamarla, por eso verify_jwt=false y la autorizacion va en el
// codigo:
//   - pg_cron cada 10 minutos con x-cron-secret = CRON_SECRET: todos los
//     calendarios activos que no se sincronizaron en los ultimos minutos.
//   - Boton "Sincronizar ahora": JWT de un administrador del hotel, valida la
//     sesion con Supabase Auth y el rol con ota_ical_actor_es_admin.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.111.0';
import { bankCronAuthorized } from '../_shared/bank-email/cron-auth.ts';
import { buildUserManagementCorsHeaders } from '../_shared/user-management-cors.ts';
import { parsearIcal } from '../_shared/ota-ical/ical.ts';
import { descargarIcal, ErrorDescarga } from '../_shared/ota-ical/descarga.ts';

interface Calendario {
  id: string;
  hotel_id: string;
  url: string;
}

const LOTE_CRON = 150;
const PARALELO = 4;

function respuestaJson(cuerpo: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function clienteAdmin(): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL') || '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { 'X-Client-Info': 'gestiondehotel-ota-ical-sync' } }
  });
}

function clienteUsuario(token: string): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL') || '', Deno.env.get('SUPABASE_ANON_KEY') || '', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
}

async function sincronizarCalendario(admin: SupabaseClient, calendario: Calendario) {
  try {
    const texto = await descargarIcal(calendario.url);
    const eventos = parsearIcal(texto);
    const { data, error } = await admin.rpc('ota_ical_aplicar_eventos', {
      p_calendario_id: calendario.id,
      p_eventos: eventos
    });
    if (error) throw new ErrorDescarga('ical_error_al_guardar');
    return { id: calendario.id, ok: true, resultado: data };
  } catch (error) {
    const codigo = error instanceof ErrorDescarga
      ? error.codigo
      : error instanceof Error && /^[a-z_0-9]+$/.test(error.message) ? error.message : 'ical_error';
    console.error('[ota-ical-sync]', { calendario_id: calendario.id, codigo });
    await admin.rpc('ota_ical_registrar_error', { p_calendario_id: calendario.id, p_error: codigo });
    return { id: calendario.id, ok: false, error: codigo };
  }
}

async function sincronizarTodos(admin: SupabaseClient, calendarios: Calendario[]) {
  const resultados: Awaited<ReturnType<typeof sincronizarCalendario>>[] = [];
  for (let i = 0; i < calendarios.length; i += PARALELO) {
    const lote = calendarios.slice(i, i + PARALELO);
    resultados.push(...await Promise.all(lote.map((c) => sincronizarCalendario(admin, c))));
  }
  return resultados;
}

Deno.serve(async (req) => {
  const cors = buildUserManagementCorsHeaders(req.headers.get('origin'));
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return respuestaJson({ error: 'method_not_allowed' }, 405, cors);

  const admin = clienteAdmin();

  // Programado: todos los hoteles.
  if (req.headers.get('x-cron-secret')) {
    if (!bankCronAuthorized(req)) return respuestaJson({ error: 'unauthorized' }, 401, cors);
    const limite = new Date(Date.now() - 8 * 60 * 1000).toISOString();
    const { data, error } = await admin
      .from('ota_ical_calendarios')
      .select('id, hotel_id, url')
      .eq('activo', true)
      .or(`ultima_sincronizacion.is.null,ultima_sincronizacion.lt.${limite}`)
      .order('ultima_sincronizacion', { ascending: true, nullsFirst: true })
      .limit(LOTE_CRON);
    if (error) return respuestaJson({ error: 'calendarios_no_disponibles' }, 503, cors);
    const resultados = await sincronizarTodos(admin, (data || []) as Calendario[]);
    return respuestaJson({
      ok: true,
      sincronizados: resultados.filter((r) => r.ok).length,
      fallidos: resultados.filter((r) => !r.ok).length
    }, 200, cors);
  }

  // Manual: administrador del hotel.
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') || '')?.[1] || '';
  if (!token) return respuestaJson({ error: 'unauthorized' }, 401, cors);
  const { data: usuario, error: errorUsuario } = await admin.auth.getUser(token);
  if (errorUsuario || !usuario?.user) return respuestaJson({ error: 'unauthorized' }, 401, cors);

  const { data: perfil } = await admin
    .from('usuarios')
    .select('hotel_id, activo')
    .eq('id', usuario.user.id)
    .maybeSingle();
  if (!perfil?.hotel_id || perfil.activo !== true) return respuestaJson({ error: 'forbidden' }, 403, cors);

  const { data: esAdmin, error: errorAdmin } = await clienteUsuario(token)
    .rpc('ota_ical_actor_es_admin', { p_hotel_id: perfil.hotel_id });
  if (errorAdmin || esAdmin !== true) return respuestaJson({ error: 'forbidden' }, 403, cors);

  let cuerpo: { calendario_id?: unknown } = {};
  try {
    cuerpo = await req.json();
  } catch {
    cuerpo = {};
  }

  let consulta = admin
    .from('ota_ical_calendarios')
    .select('id, hotel_id, url')
    .eq('hotel_id', perfil.hotel_id)
    .eq('activo', true);
  if (typeof cuerpo.calendario_id === 'string' && /^[0-9a-f-]{36}$/i.test(cuerpo.calendario_id)) {
    consulta = consulta.eq('id', cuerpo.calendario_id);
  }
  const { data: calendarios, error } = await consulta.limit(200);
  if (error) return respuestaJson({ error: 'calendarios_no_disponibles' }, 503, cors);

  const resultados = await sincronizarTodos(admin, (calendarios || []) as Calendario[]);
  return respuestaJson({ ok: resultados.every((r) => r.ok), resultados }, 200, cors);
});
