// Descarga segura de un calendario iCal externo: solo https, sin IP ni hosts
// internos, con limite de tiempo, de tamano y de redirecciones.
import { esCalendarioIcal, validarUrlIcal } from './ical.ts';

export const MAX_BYTES_ICAL = 3 * 1024 * 1024;
export const TIEMPO_MAXIMO_MS = 15000;
const MAX_REDIRECCIONES = 3;

export class ErrorDescarga extends Error {
  codigo: string;
  constructor(codigo: string) {
    super(codigo);
    this.codigo = codigo;
  }
}

async function leerConLimite(respuesta: Response, maxBytes: number): Promise<string> {
  const declarado = Number(respuesta.headers.get('content-length') || 0);
  if (declarado > maxBytes) throw new ErrorDescarga('ical_demasiado_grande');
  if (!respuesta.body) return '';
  const lector = respuesta.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await lector.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await lector.cancel().catch(() => {});
      throw new ErrorDescarga('ical_demasiado_grande');
    }
    partes.push(value);
  }
  const todo = new Uint8Array(total);
  let posicion = 0;
  for (const parte of partes) {
    todo.set(parte, posicion);
    posicion += parte.length;
  }
  return new TextDecoder('utf-8').decode(todo);
}

export async function descargarIcal(
  urlTexto: string,
  opciones: { fetchImpl?: typeof fetch; tiempoMaximoMs?: number; maxBytes?: number } = {}
): Promise<string> {
  const fetchImpl = opciones.fetchImpl || fetch;
  const controlador = new AbortController();
  const temporizador = setTimeout(() => controlador.abort(), opciones.tiempoMaximoMs || TIEMPO_MAXIMO_MS);
  try {
    let url: URL;
    try {
      url = validarUrlIcal(urlTexto);
    } catch (error) {
      throw new ErrorDescarga(error instanceof Error ? error.message : 'url_invalida');
    }
    for (let salto = 0; salto <= MAX_REDIRECCIONES; salto += 1) {
      let respuesta: Response;
      try {
        respuesta = await fetchImpl(url.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controlador.signal,
          headers: {
            'Accept': 'text/calendar, text/plain;q=0.9, */*;q=0.5',
            'User-Agent': 'GestionDeHotel-iCal/1.0'
          }
        });
      } catch {
        throw new ErrorDescarga(controlador.signal.aborted ? 'ical_tiempo_agotado' : 'ical_sin_conexion');
      }
      if (respuesta.status >= 300 && respuesta.status < 400) {
        const destino = respuesta.headers.get('location');
        await respuesta.body?.cancel().catch(() => {});
        if (!destino) throw new ErrorDescarga('ical_redireccion_invalida');
        try {
          url = validarUrlIcal(new URL(destino, url).toString());
        } catch {
          throw new ErrorDescarga('ical_redireccion_no_permitida');
        }
        continue;
      }
      if (respuesta.status === 404 || respuesta.status === 410) {
        await respuesta.body?.cancel().catch(() => {});
        throw new ErrorDescarga('ical_no_encontrado');
      }
      if (respuesta.status === 401 || respuesta.status === 403) {
        await respuesta.body?.cancel().catch(() => {});
        throw new ErrorDescarga('ical_acceso_denegado');
      }
      if (!respuesta.ok) {
        await respuesta.body?.cancel().catch(() => {});
        throw new ErrorDescarga(`ical_http_${respuesta.status}`);
      }
      const texto = await leerConLimite(respuesta, opciones.maxBytes || MAX_BYTES_ICAL);
      if (!esCalendarioIcal(texto)) throw new ErrorDescarga('no_es_ical');
      return texto;
    }
    throw new ErrorDescarga('ical_demasiadas_redirecciones');
  } finally {
    clearTimeout(temporizador);
  }
}
