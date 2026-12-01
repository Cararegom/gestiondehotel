// Lectura y escritura de calendarios iCal (RFC 5545) para la sincronizacion
// de disponibilidad con Booking.com, Expedia, Airbnb y otros sitios.
// Modulo puro: sin red ni base de datos, para poder probarlo con node --test.

export const CANALES_OTA = ['booking', 'expedia', 'airbnb', 'vrbo', 'otro'] as const;
export type CanalOta = typeof CANALES_OTA[number];

export function esCanalOta(valor: unknown): valor is CanalOta {
  return typeof valor === 'string' && (CANALES_OTA as readonly string[]).includes(valor);
}

export interface FechaIcal {
  tipo: 'fecha' | 'utc' | 'local';
  valor: string;
}

export interface EventoIcal {
  uid: string;
  inicio: FechaIcal;
  fin: FechaIcal;
  resumen: string;
}

export const MAX_EVENTOS_ICAL = 3000;

function desplegarLineas(texto: string): string[] {
  return texto
    .replace(/\r\n|\r/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n');
}

interface Propiedad {
  nombre: string;
  parametros: Record<string, string>;
  valor: string;
}

function leerPropiedad(linea: string): Propiedad | null {
  let enComillas = false;
  let separador = -1;
  for (let i = 0; i < linea.length; i += 1) {
    const c = linea[i];
    if (c === '"') enComillas = !enComillas;
    else if (c === ':' && !enComillas) {
      separador = i;
      break;
    }
  }
  if (separador <= 0) return null;
  const cabecera = linea.slice(0, separador);
  const valor = linea.slice(separador + 1);
  const partes = cabecera.split(';');
  const nombre = (partes.shift() || '').trim().toUpperCase();
  const parametros: Record<string, string> = {};
  for (const parte of partes) {
    const igual = parte.indexOf('=');
    if (igual > 0) {
      parametros[parte.slice(0, igual).trim().toUpperCase()] = parte.slice(igual + 1).replace(/^"|"$/g, '').trim();
    }
  }
  return { nombre, parametros, valor };
}

function desescapar(texto: string): string {
  return texto
    .replace(/\\[nN]/g, ' ')
    .replace(/\\([,;\\])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function pad(n: number, largo = 2): string {
  return String(n).padStart(largo, '0');
}

function fechaIso(compacta: string): string {
  return `${compacta.slice(0, 4)}-${compacta.slice(4, 6)}-${compacta.slice(6, 8)}`;
}

function zonaValida(zona: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zona });
    return true;
  } catch {
    return false;
  }
}

// Convierte una hora local de una zona IANA a UTC.
export function localAUtc(local: string, zona: string): string | null {
  if (!zonaValida(zona)) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const comoUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  const formato = new Intl.DateTimeFormat('en-US', {
    timeZone: zona,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const desfase = (instante: number): number => {
    const p: Record<string, number> = {};
    for (const parte of formato.formatToParts(new Date(instante))) {
      if (parte.type !== 'literal') p[parte.type] = Number(parte.value);
    }
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - instante;
  };
  let instante = comoUtc - desfase(comoUtc);
  instante = comoUtc - desfase(instante);
  return new Date(instante).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function leerFecha(propiedad: Propiedad | undefined): FechaIcal | null {
  if (!propiedad) return null;
  const valor = propiedad.valor.trim();
  if (/^\d{8}$/.test(valor)) {
    return { tipo: 'fecha', valor: fechaIso(valor) };
  }
  const m = /^(\d{8})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(valor);
  if (!m) return null;
  const local = `${fechaIso(m[1])}T${m[2]}:${m[3]}:${m[4]}`;
  if (m[5] === 'Z') return { tipo: 'utc', valor: `${local}Z` };
  const zona = propiedad.parametros.TZID;
  if (zona) {
    if (/^(utc|etc\/utc|gmt|z)$/i.test(zona)) return { tipo: 'utc', valor: `${local}Z` };
    const utc = localAUtc(local, zona);
    if (utc) return { tipo: 'utc', valor: utc };
  }
  // Hora "flotante" o zona desconocida: se interpreta en la zona del hotel.
  return { tipo: 'local', valor: local };
}

function sumarDias(fechaIsoTexto: string, dias: number): string {
  const d = new Date(`${fechaIsoTexto}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function finPorDuracion(inicio: FechaIcal, duracion: string | undefined): FechaIcal | null {
  if (inicio.tipo === 'fecha') {
    const dias = duracion ? /^P(\d+)D$/.exec(duracion.trim())?.[1] : '1';
    return dias ? { tipo: 'fecha', valor: sumarDias(inicio.valor, Number(dias)) } : null;
  }
  if (!duracion) return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(duracion.trim());
  if (!m) return null;
  const ms = ((Number(m[1] || 0) * 24 + Number(m[2] || 0)) * 60 + Number(m[3] || 0)) * 60000;
  if (ms <= 0) return null;
  const base = inicio.tipo === 'utc' ? inicio.valor : `${inicio.valor}Z`;
  const fin = new Date(Date.parse(base) + ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return { tipo: inicio.tipo, valor: inicio.tipo === 'utc' ? fin : fin.slice(0, 19) };
}

export function esCalendarioIcal(texto: string): boolean {
  return /^\s*BEGIN:VCALENDAR/i.test(texto.replace(/^\uFEFF/, ''));
}

// Extrae los eventos que ocupan la habitacion. Ignora cancelados y "libres".
export function parsearIcal(texto: string): EventoIcal[] {
  if (!esCalendarioIcal(texto)) throw new Error('no_es_ical');
  const eventos: EventoIcal[] = [];
  let actual: Map<string, Propiedad> | null = null;
  let profundidad = 0;

  for (const linea of desplegarLineas(texto.replace(/^\uFEFF/, ''))) {
    if (!linea.trim()) continue;
    const mayus = linea.toUpperCase();
    if (mayus.startsWith('BEGIN:VEVENT')) {
      actual = new Map();
      profundidad = 0;
      continue;
    }
    if (!actual) continue;
    if (mayus.startsWith('BEGIN:')) {
      profundidad += 1; // VALARM u otro bloque anidado
      continue;
    }
    if (mayus.startsWith('END:') && profundidad > 0) {
      profundidad -= 1;
      continue;
    }
    if (mayus.startsWith('END:VEVENT')) {
      const evento = construirEvento(actual);
      if (evento) eventos.push(evento);
      if (eventos.length > MAX_EVENTOS_ICAL) throw new Error('demasiados_eventos');
      actual = null;
      continue;
    }
    if (profundidad > 0) continue;
    const propiedad = leerPropiedad(linea);
    if (propiedad && !actual.has(propiedad.nombre)) actual.set(propiedad.nombre, propiedad);
  }
  return eventos;
}

function construirEvento(props: Map<string, Propiedad>): EventoIcal | null {
  const estado = props.get('STATUS')?.valor.trim().toUpperCase();
  if (estado === 'CANCELLED') return null;
  if (props.get('TRANSP')?.valor.trim().toUpperCase() === 'TRANSPARENT') return null;
  const inicio = leerFecha(props.get('DTSTART'));
  if (!inicio) return null;
  const fin = leerFecha(props.get('DTEND')) || finPorDuracion(inicio, props.get('DURATION')?.valor);
  if (!fin) return null;
  const resumen = desescapar(props.get('SUMMARY')?.valor || '').slice(0, 200);
  const uidLeido = desescapar(props.get('UID')?.valor || '').slice(0, 450);
  const uid = uidLeido || `sin-uid:${inicio.valor}:${fin.valor}`;
  return { uid, inicio, fin, resumen };
}

// ---------------------------------------------------------------------------
// Exportacion
// ---------------------------------------------------------------------------

export interface EventoFeed {
  uid: string;
  desde: string; // YYYY-MM-DD, primera noche
  hasta: string; // YYYY-MM-DD, exclusiva (dia de salida)
}

function escaparTexto(texto: string): string {
  return texto.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

// Pliega a 75 octetos como pide RFC 5545.
function plegar(linea: string): string {
  const bytes = new TextEncoder().encode(linea);
  if (bytes.length <= 75) return linea;
  const partes: string[] = [];
  let actual = '';
  let largo = 0;
  for (const caracter of linea) {
    const tam = new TextEncoder().encode(caracter).length;
    const limite = partes.length === 0 ? 75 : 74;
    if (largo + tam > limite) {
      partes.push(actual);
      actual = '';
      largo = 0;
    }
    actual += caracter;
    largo += tam;
  }
  partes.push(actual);
  return partes.join('\r\n ');
}

function compactar(fecha: string): string {
  return fecha.replace(/-/g, '');
}

function sello(fecha: Date): string {
  return `${fecha.getUTCFullYear()}${pad(fecha.getUTCMonth() + 1)}${pad(fecha.getUTCDate())}T${pad(fecha.getUTCHours())}${pad(fecha.getUTCMinutes())}${pad(fecha.getUTCSeconds())}Z`;
}

// Une rangos que se solapan para no publicar noches repetidas.
export function unirRangos(eventos: EventoFeed[]): EventoFeed[] {
  const ordenados = eventos
    .filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.desde) && /^\d{4}-\d{2}-\d{2}$/.test(e.hasta) && e.hasta > e.desde)
    .sort((a, b) => (a.desde < b.desde ? -1 : a.desde > b.desde ? 1 : 0));
  const resultado: EventoFeed[] = [];
  for (const evento of ordenados) {
    const ultimo = resultado[resultado.length - 1];
    if (ultimo && evento.desde < ultimo.hasta) {
      if (evento.hasta > ultimo.hasta) ultimo.hasta = evento.hasta;
    } else {
      resultado.push({ ...evento });
    }
  }
  return resultado;
}

export function construirIcal(opciones: {
  hotel: string;
  habitacion: string;
  eventos: EventoFeed[];
  ahora?: Date;
}): string {
  const ahora = sello(opciones.ahora || new Date());
  const lineas = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Gestion de Hotel//Disponibilidad//ES',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escaparTexto(`${opciones.hotel} - ${opciones.habitacion}`.slice(0, 120))}`
  ];
  for (const evento of unirRangos(opciones.eventos)) {
    lineas.push(
      'BEGIN:VEVENT',
      `UID:${escaparTexto(evento.uid)}@gestiondehotel.com`,
      `DTSTAMP:${ahora}`,
      `DTSTART;VALUE=DATE:${compactar(evento.desde)}`,
      `DTEND;VALUE=DATE:${compactar(evento.hasta)}`,
      'SUMMARY:No disponible',
      'STATUS:CONFIRMED',
      'TRANSP:OPAQUE',
      'END:VEVENT'
    );
  }
  lineas.push('END:VCALENDAR');
  return `${lineas.map(plegar).join('\r\n')}\r\n`;
}

// ---------------------------------------------------------------------------
// Validacion de enlaces de importacion
// ---------------------------------------------------------------------------

function hostPrivado(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h.includes(':')) return true; // IPv6 literal: no se permite
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) return true; // Los sitios de reserva publican nombres de dominio, no IP
  return !h.includes('.');
}

export function validarUrlIcal(texto: string): URL {
  let url: URL;
  try {
    url = new URL(texto.trim().replace(/^webcal:\/\//i, 'https://'));
  } catch {
    throw new Error('url_invalida');
  }
  if (url.protocol !== 'https:') throw new Error('url_no_https');
  if (url.username || url.password) throw new Error('url_invalida');
  if (url.port && url.port !== '443') throw new Error('url_puerto_no_permitido');
  if (hostPrivado(url.hostname)) throw new Error('url_host_no_permitido');
  return url;
}
