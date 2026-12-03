const test = require('node:test');
const assert = require('node:assert/strict');

test('extensión nocturna suma días a la salida anterior, aunque sea antes del checkout', async () => {
  const previousWindow = globalThis.window;
  globalThis.window = {};
  try {
    const { calcularNuevaFechaFinExtension: extend } = await import('../js/modules/mapa-habitaciones/modales-alquiler.js');
    const base = { fechaFinActual: '2026-12-03T16:08:19.368Z', checkoutStr: '12:00', timeZone: 'America/Bogota' };
    assert.equal(extend({ ...base, noches: 1 }).toISOString(), '2026-12-04T17:00:00.000Z');
    assert.equal(extend({ ...base, noches: 2 }).toISOString(), '2026-12-05T17:00:00.000Z');
    assert.equal(extend({ ...base, fechaFinActual: '2026-12-03T17:00:00Z', noches: 1 }).toISOString(), '2026-12-04T17:00:00.000Z');
    assert.equal(extend({ ...base, minutos: 120 }).toISOString(), '2026-12-03T18:08:19.368Z');
    assert.equal(extend({ fechaFinActual: '2026-10-31T16:00:00Z', noches: 1, checkoutStr: '12:00', timeZone: 'America/New_York' }).toISOString(), '2026-11-01T17:00:00.000Z');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});
