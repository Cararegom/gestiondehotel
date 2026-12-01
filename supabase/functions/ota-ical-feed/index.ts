// Feed iCal publico por habitacion. Lo consultan Booking.com, Expedia, Airbnb
// y otros sitios sin sesion, por eso verify_jwt=false: el acceso lo da el token
// secreto de 64 caracteres. Solo publica noches ocupadas, sin datos de huespedes.
//
// Rutas aceptadas:
//   /ota-ical-feed/<token>.ics
//   /ota-ical-feed/<token>/<canal>.ics   (omite las reservas que vinieron de ese canal)
//   /ota-ical-feed?token=<token>&canal=<canal>
import { createClient } from 'npm:@supabase/supabase-js@2.111.0';
import { construirIcal, esCanalOta, type EventoFeed } from '../_shared/ota-ical/ical.ts';

function texto(cuerpo: string, status: number): Response {
  return new Response(cuerpo, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

export function leerRuta(url: URL): { token: string; canal: string | null } {
  const segmentos = url.pathname.split('/').filter(Boolean);
  const indice = segmentos.lastIndexOf('ota-ical-feed');
  const resto = indice >= 0 ? segmentos.slice(indice + 1) : [];
  const limpiar = (valor: string | undefined | null) =>
    decodeURIComponent(String(valor || '')).replace(/\.ics$/i, '').trim().toLowerCase();
  const token = limpiar(resto[0] || url.searchParams.get('token'));
  const canal = limpiar(resto[1] || url.searchParams.get('canal')) || null;
  return { token, canal };
}

Deno.serve(async (req) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return texto('Metodo no permitido', 405);

  const { token, canal } = leerRuta(new URL(req.url));
  if (!/^[a-f0-9]{64}$/.test(token)) return texto('Calendario no encontrado', 404);
  if (canal !== null && !esCanalOta(canal)) return texto('Calendario no encontrado', 404);

  const url = Deno.env.get('SUPABASE_URL') || '';
  const clave = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!url || !clave) return texto('No disponible', 503);

  const admin = createClient(url, clave, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { 'X-Client-Info': 'gestiondehotel-ota-ical-feed' } }
  });
  const { data, error } = await admin.rpc('ota_ical_feed', {
    p_token: token,
    p_excluir_canal: canal
  });
  if (error) {
    console.error('[ota-ical-feed]', { code: error.code || 'rpc_error' });
    return texto('No disponible', 503);
  }
  if (!data) return texto('Calendario no encontrado', 404);

  const cuerpo = construirIcal({
    hotel: String(data.hotel || 'Hotel'),
    habitacion: String(data.habitacion || 'Habitacion'),
    eventos: Array.isArray(data.eventos) ? (data.eventos as EventoFeed[]) : []
  });

  return new Response(req.method === 'HEAD' ? null : cuerpo, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="disponibilidad.ics"',
      'Cache-Control': 'no-store, max-age=0',
      'X-Robots-Tag': 'noindex'
    }
  });
});
