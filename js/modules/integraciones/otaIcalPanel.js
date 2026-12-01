// Panel de sincronizacion iCal con Booking.com, Expedia, Airbnb y otros sitios.
// Por habitacion: enlaces de exportacion para pegar en cada sitio y campos para
// pegar el enlace iCal que entrega cada sitio. Solo administradores.
import { escapeAttribute, escapeHtml } from '../../security.js';

export const CANALES_ICAL = [
  { id: 'booking', nombre: 'Booking.com' },
  { id: 'airbnb', nombre: 'Airbnb' },
  { id: 'expedia', nombre: 'Expedia' },
  { id: 'vrbo', nombre: 'Vrbo' },
  { id: 'otro', nombre: 'Otro sitio' }
];

const MENSAJES_ERROR = {
  url_invalida: 'El enlace no es valido.',
  url_no_https: 'El enlace debe empezar por https://.',
  url_host_no_permitido: 'Ese enlace no apunta a un sitio de reservas.',
  url_puerto_no_permitido: 'Ese enlace no apunta a un sitio de reservas.',
  ical_no_encontrado: 'El sitio dice que el calendario no existe. Copia el enlace de nuevo.',
  ical_acceso_denegado: 'El sitio no permite leer el calendario. Copia el enlace de nuevo.',
  ical_tiempo_agotado: 'El sitio tardo demasiado en responder. Se reintentara solo.',
  ical_sin_conexion: 'No se pudo conectar con el sitio. Se reintentara solo.',
  ical_demasiado_grande: 'El calendario es demasiado grande.',
  no_es_ical: 'El enlace no devuelve un calendario iCal. Revisa que copiaste el enlace de exportacion.',
  ical_redireccion_no_permitida: 'El enlace redirige a una direccion no permitida.',
  ical_error_al_guardar: 'No se pudieron guardar los eventos. Avisa a soporte.'
};

export function mensajeError(codigo) {
  if (!codigo) return '';
  if (MENSAJES_ERROR[codigo]) return MENSAJES_ERROR[codigo];
  if (/^ical_http_\d+$/.test(codigo)) return `El sitio respondio con error ${codigo.slice(10)}. Se reintentara solo.`;
  return 'No se pudo sincronizar. Se reintentara solo.';
}

export function construirUrlFeed(baseUrl, token, canal = null) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!base || !/^[a-f0-9]{64}$/.test(String(token || ''))) return '';
  return canal ? `${base}/functions/v1/ota-ical-feed/${token}/${canal}.ics` : `${base}/functions/v1/ota-ical-feed/${token}.ics`;
}

function formatoFechaHora(valor) {
  if (!valor) return 'Nunca';
  const fecha = new Date(valor);
  if (Number.isNaN(fecha.getTime())) return 'Nunca';
  return fecha.toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' });
}

function formatoFecha(valor) {
  const fecha = new Date(valor);
  if (Number.isNaN(fecha.getTime())) return '';
  return fecha.toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' });
}

function nombreCanal(id) {
  return CANALES_ICAL.find((c) => c.id === id)?.nombre || 'Otro sitio';
}

function estadoCalendarioHtml(calendario) {
  if (!calendario) return '';
  if (calendario.ultimo_estado === 'error') {
    return `<p class="mt-1 text-xs text-red-700">Error: ${escapeHtml(mensajeError(calendario.ultimo_error))} (ultimo intento ${escapeHtml(formatoFechaHora(calendario.ultima_sincronizacion))})</p>`;
  }
  if (calendario.ultimo_estado === 'ok') {
    return `<p class="mt-1 text-xs text-emerald-700">Sincronizado ${escapeHtml(formatoFechaHora(calendario.ultima_sincronizacion))}. Fechas ocupadas en el sitio: ${escapeHtml(calendario.eventos_vigentes)}.</p>`;
  }
  return '<p class="mt-1 text-xs text-slate-500">Pendiente de la primera sincronizacion (maximo 10 minutos).</p>';
}

export function renderHabitacionIcal(habitacion, { token, calendarios, baseUrl }) {
  const idHab = escapeAttribute(habitacion.id);
  const enlaces = token
    ? `
      <div class="space-y-2">
        ${CANALES_ICAL.filter((c) => c.id !== 'otro').map((canal) => {
          const url = construirUrlFeed(baseUrl, token, canal.id);
          return `
            <label class="block text-xs font-semibold text-slate-600">Para pegar en ${escapeHtml(canal.nombre)}
              <div class="mt-1 flex gap-2">
                <input type="text" readonly value="${escapeAttribute(url)}" class="ota-ical-export-url w-full rounded-lg border border-slate-300 bg-white p-2 font-mono text-xs">
                <button type="button" class="ota-ical-copiar button button-neutral whitespace-nowrap px-3 py-1 text-xs" data-url="${escapeAttribute(url)}">Copiar</button>
              </div>
            </label>`;
        }).join('')}
        <label class="block text-xs font-semibold text-slate-600">Para cualquier otro sitio
          <div class="mt-1 flex gap-2">
            <input type="text" readonly value="${escapeAttribute(construirUrlFeed(baseUrl, token))}" class="ota-ical-export-url w-full rounded-lg border border-slate-300 bg-white p-2 font-mono text-xs">
            <button type="button" class="ota-ical-copiar button button-neutral whitespace-nowrap px-3 py-1 text-xs" data-url="${escapeAttribute(construirUrlFeed(baseUrl, token))}">Copiar</button>
          </div>
        </label>
        <button type="button" class="ota-ical-rotar text-xs font-semibold text-red-700 underline" data-habitacion="${idHab}">Cambiar enlaces (los anteriores dejan de funcionar)</button>
      </div>`
    : `<button type="button" class="ota-ical-generar button button-primary px-3 py-2 text-sm" data-habitacion="${idHab}">Crear enlaces de esta habitacion</button>`;

  const importaciones = CANALES_ICAL.map((canal) => {
    const calendario = calendarios.find((c) => c.canal === canal.id) || null;
    return `
      <form class="ota-ical-form rounded-xl border border-slate-200 bg-white p-3" data-habitacion="${idHab}" data-canal="${escapeAttribute(canal.id)}">
        <label class="block text-xs font-semibold text-slate-600">Enlace iCal de ${escapeHtml(canal.nombre)}
          <input type="url" name="url" inputmode="url" autocomplete="off" maxlength="2048" placeholder="https://..." value="${escapeAttribute(calendario?.url || '')}" class="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs">
        </label>
        ${estadoCalendarioHtml(calendario)}
        <div class="mt-2 flex flex-wrap gap-2">
          <button type="submit" class="button button-primary px-3 py-1 text-xs">Guardar</button>
          ${calendario ? `<button type="button" class="ota-ical-eliminar button button-danger px-3 py-1 text-xs" data-calendario="${escapeAttribute(calendario.id)}" data-canal="${escapeAttribute(canal.nombre)}">Quitar</button>` : ''}
        </div>
      </form>`;
  }).join('');

  const conectados = calendarios.map((c) => nombreCanal(c.canal));
  const hayError = calendarios.some((c) => c.ultimo_estado === 'error');
  return `
    <details class="ota-ical-habitacion rounded-2xl border border-slate-200 bg-slate-50 p-4" data-habitacion="${idHab}">
      <summary class="flex cursor-pointer flex-wrap items-center justify-between gap-2">
        <span class="font-bold text-slate-900">Habitacion ${escapeHtml(habitacion.nombre)}</span>
        <span class="text-xs ${hayError ? 'font-semibold text-red-700' : 'text-slate-500'}">${conectados.length ? `Conectada con ${escapeHtml(conectados.join(', '))}${hayError ? ' · revisar error' : ''}` : 'Sin conectar'}</span>
      </summary>
      <div class="mt-4 grid gap-4 lg:grid-cols-2">
        <div>
          <p class="text-sm font-semibold text-slate-800">1. Copia el enlace de esta habitacion y pegalo en el sitio</p>
          <p class="mb-2 text-xs text-slate-500">Asi el sitio cierra las fechas que vendes en recepcion, por telefono o en otro sitio.</p>
          ${enlaces}
        </div>
        <div>
          <p class="text-sm font-semibold text-slate-800">2. Pega aqui el enlace iCal que te da cada sitio</p>
          <p class="mb-2 text-xs text-slate-500">Asi la app crea las reservas que entran por el sitio y no se vuelven a vender.</p>
          <div class="space-y-2">${importaciones}</div>
        </div>
      </div>
    </details>`;
}

function renderConflictos(eventos, calendarios, habitaciones) {
  if (!eventos.length) return '';
  const filas = eventos.map((evento) => {
    const calendario = calendarios.find((c) => c.id === evento.calendario_id);
    const habitacion = habitaciones.find((h) => h.id === evento.habitacion_id);
    return `<li>${escapeHtml(nombreCanal(calendario?.canal))} · Habitacion ${escapeHtml(habitacion?.nombre || '')}: ${escapeHtml(formatoFecha(evento.fecha_inicio))} al ${escapeHtml(formatoFecha(evento.fecha_fin))}</li>`;
  }).join('');
  return `
    <div class="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
      <p class="font-bold">Posibles sobreventas</p>
      <p class="mt-1">Estos sitios tienen ocupadas fechas que en la app ya estan vendidas a otra reserva. Revisa cada caso y reubica o cancela una de las dos.</p>
      <ul class="mt-2 list-disc space-y-1 pl-5">${filas}</ul>
    </div>`;
}

export function crearPanelOtaIcal({ container, supabase, hotelId, baseUrl }) {
  let activo = true;
  const listeners = [];
  const estado = { habitaciones: [], tokens: new Map(), calendarios: [], conflictos: [], abiertas: new Set() };

  const on = (el, tipo, fn) => {
    el.addEventListener(tipo, fn);
    listeners.push(() => el.removeEventListener(tipo, fn));
  };

  function feedback(mensaje, tipo = 'ok') {
    const el = container.querySelector('#ota-ical-feedback');
    if (!el) return;
    el.textContent = mensaje;
    el.className = `mt-3 rounded-xl border px-4 py-3 text-sm ${tipo === 'error' ? 'border-red-200 bg-red-50 text-red-700' : 'border-emerald-200 bg-emerald-50 text-emerald-700'}`;
    el.style.display = mensaje ? 'block' : 'none';
  }

  function render() {
    if (!activo) return;
    const lista = container.querySelector('#ota-ical-habitaciones');
    const alertas = container.querySelector('#ota-ical-conflictos');
    if (!lista) return;
    alertas.innerHTML = renderConflictos(estado.conflictos, estado.calendarios, estado.habitaciones);
    lista.innerHTML = estado.habitaciones.length
      ? estado.habitaciones.map((h) => renderHabitacionIcal(h, {
        token: estado.tokens.get(h.id) || null,
        calendarios: estado.calendarios.filter((c) => c.habitacion_id === h.id),
        baseUrl
      })).join('')
      : '<p class="text-sm text-slate-500">No hay habitaciones activas.</p>';
    lista.querySelectorAll('details.ota-ical-habitacion').forEach((detalle) => {
      if (estado.abiertas.has(detalle.dataset.habitacion)) detalle.open = true;
      detalle.addEventListener('toggle', () => {
        if (detalle.open) estado.abiertas.add(detalle.dataset.habitacion);
        else estado.abiertas.delete(detalle.dataset.habitacion);
      });
    });
  }

  async function cargar() {
    const ahora = new Date().toISOString();
    const [habs, exps, cals, confs] = await Promise.all([
      supabase.from('habitaciones').select('id, nombre, activo').eq('hotel_id', hotelId).order('nombre'),
      supabase.from('ota_ical_exportaciones').select('habitacion_id, token').eq('hotel_id', hotelId),
      supabase.from('ota_ical_calendarios').select('id, habitacion_id, canal, url, activo, ultima_sincronizacion, ultimo_estado, ultimo_error, eventos_vigentes').eq('hotel_id', hotelId),
      supabase.from('ota_ical_eventos').select('id, calendario_id, habitacion_id, fecha_inicio, fecha_fin').eq('hotel_id', hotelId).eq('estado', 'conflicto').gt('fecha_fin', ahora).order('fecha_inicio').limit(50)
    ]);
    if (!activo) return;
    const error = habs.error || exps.error || cals.error || confs.error;
    if (error) {
      feedback('No se pudo cargar la sincronizacion iCal.', 'error');
      return;
    }
    estado.habitaciones = (habs.data || []).filter((h) => h.activo !== false)
      .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es', { numeric: true }));
    estado.tokens = new Map((exps.data || []).map((e) => [e.habitacion_id, e.token]));
    estado.calendarios = cals.data || [];
    estado.conflictos = confs.data || [];
    render();
  }

  async function generarToken(habitacionId, rotar) {
    const { data, error } = await supabase.rpc('ota_ical_token_exportacion', { p_habitacion_id: habitacionId, p_rotar: rotar });
    if (error) throw error;
    estado.tokens.set(habitacionId, data);
    estado.abiertas.add(habitacionId);
    render();
  }

  async function guardar(form) {
    const url = String(new FormData(form).get('url') || '').trim();
    const { habitacion, canal } = form.dataset;
    if (!url) {
      feedback('Pega el enlace iCal del sitio antes de guardar.', 'error');
      return;
    }
    const { data, error } = await supabase.rpc('ota_ical_guardar_calendario', {
      p_habitacion_id: habitacion, p_canal: canal, p_url: url
    });
    if (error) {
      feedback(/OTA_ICAL_URL_INVALIDA/.test(error.message || '')
        ? 'El enlace debe empezar por https:// y ser el enlace iCal (.ics) que te da el sitio.'
        : 'No se pudo guardar el enlace.', 'error');
      return;
    }
    feedback(`Enlace de ${nombreCanal(canal)} guardado. Sincronizando...`);
    await sincronizar(data);
  }

  async function sincronizar(calendarioId = null) {
    const { data, error } = await supabase.functions.invoke('ota-ical-sync', {
      body: calendarioId ? { calendario_id: calendarioId } : {}
    });
    if (!activo) return;
    await cargar();
    if (error) {
      feedback('No se pudo sincronizar ahora. Se intentara de nuevo en unos minutos.', 'error');
      return;
    }
    const resultados = Array.isArray(data?.resultados) ? data.resultados : [];
    const fallidos = resultados.filter((r) => !r.ok);
    const creadas = resultados.reduce((total, r) => total + Number(r.resultado?.creadas || 0), 0);
    const canceladas = resultados.reduce((total, r) => total + Number(r.resultado?.canceladas || 0), 0);
    if (fallidos.length) {
      feedback(`Sincronizacion con ${fallidos.length} error(es): ${mensajeError(fallidos[0].error)}`, 'error');
    } else {
      feedback(`Sincronizado. Reservas nuevas: ${creadas}. Canceladas: ${canceladas}.`);
    }
  }

  async function eliminar(boton) {
    if (!window.confirm(`Quitar la conexion con ${boton.dataset.canal}? Las reservas futuras que llegaron por este enlace y no tienen pagos se cancelaran en la app.`)) return;
    const { data, error } = await supabase.rpc('ota_ical_eliminar_calendario', { p_calendario_id: boton.dataset.calendario });
    if (error) {
      feedback('No se pudo quitar el enlace.', 'error');
      return;
    }
    feedback(`Conexion quitada. Reservas canceladas: ${Number(data?.canceladas || 0)}.`);
    await cargar();
  }

  async function conBoton(boton, accion) {
    if (boton) boton.disabled = true;
    try {
      await accion();
    } catch {
      feedback('No se pudo completar la accion.', 'error');
    } finally {
      if (boton && boton.isConnected) boton.disabled = false;
    }
  }

  async function iniciar() {
    container.innerHTML = `
      <section class="rounded-2xl border border-emerald-200 bg-white p-5 shadow-xs">
        <div class="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <p class="text-xs uppercase tracking-[0.25em] text-emerald-600">Booking.com · Expedia · Airbnb</p>
            <h2 class="mt-1 text-xl font-bold text-slate-900">Sincronizar disponibilidad por iCal</h2>
            <p class="mt-2 max-w-3xl text-sm text-slate-600">Conecta cada habitacion con su anuncio en cada sitio. Lo que vendes en recepcion o por telefono cierra la fecha en los sitios, y lo que entra por los sitios aparece como reserva en la app. La app revisa los sitios cada 10 minutos; cada sitio lee la app a su propio ritmo (de minutos a algunas horas), asi que queda un pequeno margen de riesgo en ventas de ultimo minuto.</p>
          </div>
          <button type="button" id="ota-ical-sync-all" class="button button-secondary whitespace-nowrap">Sincronizar ahora</button>
        </div>
        <div id="ota-ical-feedback" role="status" aria-live="polite" style="display:none;"></div>
        <div id="ota-ical-conflictos" class="mt-4"></div>
        <div id="ota-ical-habitaciones" class="mt-4 space-y-3"><p class="text-sm text-slate-500">Cargando habitaciones...</p></div>
      </section>`;

    const { data: esAdmin } = await supabase.rpc('ota_ical_actor_es_admin', { p_hotel_id: hotelId });
    if (!activo) return;
    if (esAdmin !== true) {
      container.innerHTML = '';
      return;
    }

    on(container, 'click', (evento) => {
      const boton = evento.target.closest('button');
      if (!boton || !container.contains(boton)) return;
      if (boton.id === 'ota-ical-sync-all') void conBoton(boton, () => sincronizar());
      else if (boton.classList.contains('ota-ical-generar')) void conBoton(boton, () => generarToken(boton.dataset.habitacion, false));
      else if (boton.classList.contains('ota-ical-rotar')) {
        if (window.confirm('Los enlaces actuales dejaran de funcionar y tendras que pegar los nuevos en cada sitio. Continuar?')) {
          void conBoton(boton, () => generarToken(boton.dataset.habitacion, true));
        }
      } else if (boton.classList.contains('ota-ical-eliminar')) void conBoton(boton, () => eliminar(boton));
      else if (boton.classList.contains('ota-ical-copiar')) {
        void (async () => {
          try {
            await navigator.clipboard.writeText(boton.dataset.url || '');
            boton.textContent = 'Copiado';
          } catch {
            boton.previousElementSibling?.select?.();
            boton.textContent = 'Selecciona y copia';
          }
          window.setTimeout(() => { if (boton.isConnected) boton.textContent = 'Copiar'; }, 2000);
        })();
      }
    });
    on(container, 'submit', (evento) => {
      const form = evento.target.closest('form.ota-ical-form');
      if (!form) return;
      evento.preventDefault();
      void conBoton(form.querySelector('button[type="submit"]'), () => guardar(form));
    });

    await cargar();
  }

  return {
    iniciar,
    destruir() {
      activo = false;
      listeners.forEach((quitar) => quitar());
      listeners.length = 0;
    }
  };
}
