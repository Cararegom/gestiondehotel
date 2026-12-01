// Autorizacion de la llamada programada (pg_cron): x-cron-secret debe ser igual
// a CRON_SECRET, comparado en tiempo constante. Mismo secreto que bank-outlook-sync.
export function cronAutorizado(req: Request): boolean {
  const esperado = Deno.env.get('CRON_SECRET') || '';
  if (esperado.length < 24) return false;
  const recibido = req.headers.get('x-cron-secret') || '';
  let diferencia = esperado.length ^ recibido.length;
  for (let i = 0; i < Math.max(esperado.length, recibido.length); i += 1) {
    diferencia |= (esperado.charCodeAt(i) || 0) ^ (recibido.charCodeAt(i) || 0);
  }
  return diferencia === 0;
}
