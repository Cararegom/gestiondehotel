import { escapeHtml } from '../../security.js';
import {
  disconnectBankPaymentGmail,
  getBankPaymentGmailStatus,
  getBankPaymentPilotStatus,
  renewBankPaymentGmailWatch,
  startBankPaymentGmailOAuth,
  testBankPaymentGmailConnection,
  saveBankPaymentEmailSettings,
  getBankPaymentOutlookStatus,
  runBankPaymentOutlookAction
} from '../../services/bankPaymentService.js';
import {
  ACCOUNTING_INTEGRATIONS,
  OTA_INTEGRATIONS,
  renderCatalogCards,
  renderRequestList
} from './integrationCatalog.js';
import { crearPanelOtaIcal } from './otaIcalPanel.js';
import { supabaseProjectUrl } from '../../supabaseClient.js';

let moduleListeners = [];
let currentHotelId = null;
let currentProfileHotelId = null;
let supabaseInstance = null;
let userObject = null;
let currentContainer = null;
let currentMountToken = 0;
let otaIcalPanel = null;

function addEvt(element, type, handler) {
  if (!element) return;
  element.addEventListener(type, handler);
  moduleListeners.push({ element, type, handler });
}

function cleanupListeners() {
  moduleListeners.forEach(({ element, type, handler }) => {
    element?.removeEventListener(type, handler);
  });
  moduleListeners = [];
}

function showFeedback(feedbackEl, message, isError = false, duration = 4000) {
  if (!feedbackEl) return;
  feedbackEl.textContent = message;
  feedbackEl.className = `feedback-message mt-2 rounded-xl border px-4 py-3 text-sm ${
    isError
      ? 'border-red-200 bg-red-50 text-red-700'
      : 'border-emerald-200 bg-emerald-50 text-emerald-700'
  }`;
  feedbackEl.style.display = 'block';
  if (feedbackEl.feedbackTimeout) {
    window.clearTimeout(feedbackEl.feedbackTimeout);
  }
  if (duration > 0) {
    feedbackEl.feedbackTimeout = window.setTimeout(() => clearFeedback(feedbackEl), duration);
  }
}

function clearFeedback(feedbackEl) {
  if (!feedbackEl) return;
  feedbackEl.textContent = '';
  feedbackEl.style.display = 'none';
}

function setLoading(formEl, isLoading, buttonEl, originalButtonText = 'Guardar') {
  if (buttonEl) {
    buttonEl.disabled = isLoading;
    buttonEl.textContent = isLoading ? 'Procesando...' : originalButtonText;
  }
  if (formEl) {
    Array.from(formEl.elements).forEach((element) => {
      if (element.type !== 'submit' && element.type !== 'button') {
        element.disabled = isLoading;
      }
    });
  }
}

async function loadAlegraConfig(formEl, feedbackEl) {
  if (!formEl || !currentHotelId || !supabaseInstance) return;

  try {
    const { data, error } = await supabaseInstance
      .from('integraciones_hotel')
      .select('facturador_nombre, facturador_usuario, facturador_api_key')
      .eq('hotel_id', currentHotelId)
      .maybeSingle();

    if (error) throw error;

    const userInput = formEl.elements.alegra_usuario;
    const tokenInput = formEl.elements.alegra_token;
    userInput.value = data?.facturador_usuario || '';

    if (data?.facturador_api_key) {
      tokenInput.value = '********';
      tokenInput.dataset.realValue = data.facturador_api_key;
    } else {
      tokenInput.value = '';
      delete tokenInput.dataset.realValue;
    }

    if (data?.facturador_nombre) {
      showFeedback(feedbackEl, `Integracion fiscal activa con ${data.facturador_nombre}.`, false);
    }
  } catch (err) {
    console.error('Error cargando configuracion de Alegra:', err);
  }
}

async function requestIntegration(provider, category, feedbackEl) {
  if (!provider || !category || !supabaseInstance) return;

  const notes = window.prompt(
    `Cuentanos por que te interesa ${provider}. Este detalle ayuda a priorizar la integracion:`,
    ''
  ) || '';

  try {
    const { error } = await supabaseInstance.rpc('solicitar_integracion_hotel', {
      p_categoria: category,
      p_proveedor: provider,
      p_notas: notes,
      p_source: 'modulo_integraciones'
    });

    if (error) throw error;

    showFeedback(feedbackEl, `Solicitud registrada para ${provider}.`, false);
    await loadIntegrationRequests();
  } catch (err) {
    console.error('Error registrando solicitud de integracion:', err);
    showFeedback(feedbackEl, `No se pudo registrar la solicitud: ${err.message}`, true, 0);
  }
}

async function loadIntegrationRequests() {
  const listEl = currentContainer?.querySelector('#integration-request-list');
  if (!listEl || !supabaseInstance || !currentHotelId) return;

  listEl.innerHTML = `
    <div class="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-5 text-sm text-slate-500">
      Cargando solicitudes...
    </div>
  `;

  try {
    const { data, error } = await supabaseInstance
      .from('integraciones_interes')
      .select('id, created_at, categoria, proveedor, estado, notas')
      .eq('hotel_id', currentHotelId)
      .order('created_at', { ascending: false })
      .limit(8);

    if (error) throw error;
    listEl.innerHTML = renderRequestList(data || []);
  } catch (err) {
    console.error('Error cargando solicitudes de integracion:', err);
    listEl.innerHTML = `
      <div class="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
        No se pudieron cargar las solicitudes: ${escapeHtml(err.message || 'Error desconocido')}
      </div>
    `;
  }
}

async function listarEventosGoogle(uiElements) {
  const listEl = uiElements.google.listaEventosEl;
  listEl.innerHTML = '<li class="text-sm text-gray-400">Cargando eventos...</li>';

  try {
    const { data, error } = await supabaseInstance.functions.invoke('calendar-list-events', {
      body: { hotelId: currentHotelId, provider: 'google' }
    });

    if (error || !Array.isArray(data?.items)) {
      listEl.innerHTML = '<li class="text-sm text-red-600">No se pudieron obtener los eventos.</li>';
      return;
    }

    if (!data.items.length) {
      listEl.innerHTML = '<li class="text-sm text-gray-500">No hay eventos proximos.</li>';
      return;
    }

    listEl.innerHTML = data.items.map((evento) => `
      <li class="flex items-center justify-between gap-3 border-b border-gray-100 py-2">
        <span class="min-w-0 flex-1">
          <strong class="block truncate">${escapeHtml(evento.summary || 'Sin titulo')}</strong>
          <small class="text-gray-500">${escapeHtml(evento.start?.dateTime?.replace('T', ' ').slice(0, 16) || evento.start?.date || '')}</small>
        </span>
        <button type="button" class="delete-calendar-event rounded-lg bg-red-100 px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-200" data-provider="google" data-event-id="${escapeHtml(evento.id)}">
          Eliminar
        </button>
      </li>
    `).join('');
  } catch (err) {
    console.error('Error listando eventos de Google:', err);
    listEl.innerHTML = '<li class="text-sm text-red-600">Error al listar eventos.</li>';
  }
}

async function listarEventosOutlook(uiElements) {
  const listEl = uiElements.outlook.listaEventosEl;
  listEl.innerHTML = '<li class="text-sm text-gray-400">Cargando eventos...</li>';

  try {
    const { data, error } = await supabaseInstance.functions.invoke('outlook-calendar-events', {
      body: { hotelId: currentHotelId, action: 'list' }
    });

    if (error || !Array.isArray(data?.items)) {
      listEl.innerHTML = '<li class="text-sm text-red-600">No se pudieron obtener los eventos de Outlook.</li>';
      return;
    }

    if (!data.items.length) {
      listEl.innerHTML = '<li class="text-sm text-gray-500">No hay eventos proximos en Outlook.</li>';
      return;
    }

    listEl.innerHTML = data.items.map((evento) => `
      <li class="flex items-center justify-between gap-3 border-b border-gray-100 py-2">
        <span class="min-w-0 flex-1">
          <strong class="block truncate">${escapeHtml(evento.summary || 'Sin titulo')}</strong>
          <small class="text-gray-500">${escapeHtml(evento.start?.dateTime?.replace('T', ' ').slice(0, 16) || evento.start?.date || '')}</small>
        </span>
        <button type="button" class="delete-calendar-event rounded-lg bg-red-100 px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-200" data-provider="outlook" data-event-id="${escapeHtml(evento.id)}">
          Eliminar
        </button>
      </li>
    `).join('');
  } catch (err) {
    console.error('Error listando eventos de Outlook:', err);
    listEl.innerHTML = '<li class="text-sm text-red-600">Error al listar eventos.</li>';
  }
}

async function deleteCalendarEvent(provider, eventId, uiElements) {
  if (!provider || !eventId) return;
  if (!window.confirm('Estas seguro de que deseas eliminar este evento?')) return;

  const invokeConfig = provider === 'google'
    ? { fn: 'calendar-delete-event', body: { hotelId: currentHotelId, provider, eventId } }
    : { fn: 'outlook-calendar-events', body: { hotelId: currentHotelId, action: 'delete', eventId } };

  const { error } = await supabaseInstance.functions.invoke(invokeConfig.fn, {
    body: invokeConfig.body
  });

  if (error) {
    window.alert(`No se pudo eliminar el evento: ${error.message}`);
    return;
  }

  if (provider === 'google') {
    await listarEventosGoogle(uiElements);
  } else {
    await listarEventosOutlook(uiElements);
  }
}

async function verificarEstadoCalendarios(uiElements) {
  showFeedback(uiElements.mainFeedback, 'Verificando estado de los calendarios...', false, 0);

  try {
    const { data, error } = await supabaseInstance.functions.invoke('calendar-get-status', {
      body: { hotelId: currentHotelId }
    });
    if (error) throw error;

    const googleConnected = Boolean(data?.google?.connected);
    uiElements.google.statusEl.textContent = googleConnected
      ? `Conectado como: ${data.google.user_email}`
      : 'No conectado.';
    uiElements.google.connectBtn.style.display = googleConnected ? 'none' : 'inline-block';
    uiElements.google.disconnectBtn.style.display = googleConnected ? 'inline-block' : 'none';
    uiElements.google.testForm.style.display = googleConnected ? 'block' : 'none';
    if (googleConnected) {
      await listarEventosGoogle(uiElements);
    } else {
      uiElements.google.listaEventosEl.innerHTML = '';
    }

    const outlookConnected = Boolean(data?.outlook?.connected);
    uiElements.outlook.statusEl.textContent = outlookConnected
      ? `Conectado como: ${data.outlook.user_email}`
      : 'No conectado.';
    uiElements.outlook.connectBtn.style.display = outlookConnected ? 'none' : 'inline-block';
    uiElements.outlook.disconnectBtn.style.display = outlookConnected ? 'inline-block' : 'none';
    uiElements.outlook.testForm.style.display = outlookConnected ? 'block' : 'none';
    if (outlookConnected) {
      await listarEventosOutlook(uiElements);
    } else {
      uiElements.outlook.listaEventosEl.innerHTML = '';
    }

    clearFeedback(uiElements.mainFeedback);
  } catch (err) {
    console.error('Error verificando estado de calendarios:', err);
    showFeedback(uiElements.mainFeedback, `No se pudo verificar el estado: ${err.message}`, true, 0);
  }
}

async function iniciarConexionCalendario(provider, feedbackEl) {
  showFeedback(feedbackEl, `Redirigiendo a ${provider === 'google' ? 'Google' : 'Outlook'}...`, false, 0);

  try {
    const { data, error } = await supabaseInstance.functions.invoke('calendar-get-auth-url', {
      body: { hotelId: currentHotelId, provider }
    });
    if (error) throw error;
    if (!data?.authUrl) throw new Error('No se recibio la URL de autorizacion.');
    window.location.href = data.authUrl;
  } catch (err) {
    console.error(`Error al iniciar conexion con ${provider}:`, err);
    showFeedback(feedbackEl, `No se pudo iniciar la conexion: ${err.message}`, true, 0);
  }
}

async function desconectarCalendario(provider, buttonEl, feedbackEl, uiElements) {
  if (!window.confirm(`Estas seguro de que deseas desconectar ${provider === 'google' ? 'Google' : 'Outlook'}?`)) {
    return;
  }

  setLoading(null, true, buttonEl, 'Desconectando...');
  try {
    const { data, error } = await supabaseInstance.functions.invoke('calendar-disconnect', {
      body: { hotelId: currentHotelId, provider }
    });
    if (error) throw error;
    showFeedback(feedbackEl, data?.message || 'Desconectado correctamente.', false);
    await verificarEstadoCalendarios(uiElements);
  } catch (err) {
    console.error(`Error al desconectar ${provider}:`, err);
    showFeedback(feedbackEl, `No se pudo desconectar: ${err.message}`, true, 0);
  } finally {
    setLoading(null, false, buttonEl, 'Desconectar');
  }
}

async function crearEventoDePrueba(provider, formEl, buttonEl, feedbackEl, uiElements) {
  setLoading(formEl, true, buttonEl, 'Creando...');
  clearFeedback(feedbackEl);

  try {
    const now = new Date();
    const start = new Date(now.getTime() + 60 * 60 * 1000);
    const end = new Date(start.getTime() + 30 * 60 * 1000);
    const eventDetails = {
      summary: formEl.elements.test_event_summary.value.trim() || 'Reserva de prueba Gestion de Hotel',
      description: 'Evento de prueba generado desde Integraciones.',
      start: start.toISOString(),
      end: end.toISOString()
    };

    const { error } = await supabaseInstance.functions.invoke('calendar-create-event', {
      body: { hotelId: currentHotelId, provider, eventDetails }
    });
    if (error) throw error;

    showFeedback(feedbackEl, 'Evento de prueba creado correctamente.', false);
    formEl.reset();

    if (provider === 'google') {
      await listarEventosGoogle(uiElements);
    } else {
      await listarEventosOutlook(uiElements);
    }
  } catch (err) {
    console.error(`Error creando evento en ${provider}:`, err);
    showFeedback(feedbackEl, `No se pudo crear el evento: ${err.message}`, true, 0);
  } finally {
    setLoading(formEl, false, buttonEl, 'Crear evento');
  }
}

async function guardarConfiguracionAlegra(formEl, feedbackEl, buttonEl) {
  setLoading(formEl, true, buttonEl, 'Guardando...');
  const alegraUsuario = formEl.elements.alegra_usuario.value.trim();
  const tokenInput = formEl.elements.alegra_token;
  const alegraToken = tokenInput.value.trim();
  let apiKey = null;

  if (alegraToken && alegraToken !== '********') {
    apiKey = alegraToken;
  } else if (tokenInput.dataset.realValue) {
    apiKey = tokenInput.dataset.realValue;
  }

  try {
    const { error } = await supabaseInstance.functions.invoke('alegra-save-config', {
      body: {
        hotelId: currentHotelId,
        usuario: alegraUsuario,
        apiKey
      }
    });
    if (error) throw error;

    if (apiKey) {
      tokenInput.value = '********';
      tokenInput.dataset.realValue = apiKey;
    } else {
      tokenInput.value = '';
      delete tokenInput.dataset.realValue;
    }
    showFeedback(feedbackEl, 'Configuracion de Alegra guardada correctamente.', false);
  } catch (err) {
    console.error('Error guardando configuracion de Alegra:', err);
    showFeedback(feedbackEl, `No se pudo guardar: ${err.message}`, true, 0);
  } finally {
    setLoading(formEl, false, buttonEl, 'Guardar configuracion');
  }
}

async function probarConexionAlegra(feedbackEl, buttonEl) {
  setLoading(null, true, buttonEl, 'Probando...');
  try {
    const { data, error } = await supabaseInstance.functions.invoke('alegra-test-connection', {
      body: { hotelId: currentHotelId }
    });
    if (error) throw error;

    if (data?.ok) {
      showFeedback(feedbackEl, data.message || 'Conexion con Alegra exitosa.', false);
    } else {
      showFeedback(feedbackEl, data?.message || 'Alegra no respondio como se esperaba.', true, 0);
    }
  } catch (err) {
    console.error('Error probando conexion con Alegra:', err);
    showFeedback(feedbackEl, `No se pudo probar la conexion: ${err.message}`, true, 0);
  } finally {
    setLoading(null, false, buttonEl, 'Probar conexion');
  }
}

async function generarFacturaPruebaAlegra(feedbackEl, buttonEl) {
  setLoading(null, true, buttonEl, 'Generando...');
  try {
    const { data, error } = await supabaseInstance.functions.invoke('alegra-crear-factura', {
      body: {
        hotelId: currentHotelId,
        facturaData: {
          cliente: {
            nombre: 'Cliente de prueba',
            email: 'cliente@prueba.com',
            identificacion: '123456789'
          },
          items: [{ nombre: 'Hospedaje de prueba', precio: 10000, cantidad: 1 }]
        }
      }
    });
    if (error) throw error;

    if (data?.ok) {
      showFeedback(feedbackEl, `Factura de prueba enviada correctamente${data.facturaId ? ` (ID ${data.facturaId})` : ''}.`, false);
    } else {
      showFeedback(feedbackEl, data?.message || 'No se pudo generar la factura de prueba.', true, 0);
    }
  } catch (err) {
    console.error('Error generando factura de prueba:', err);
    showFeedback(feedbackEl, `No se pudo generar la factura: ${err.message}`, true, 0);
  } finally {
    setLoading(null, false, buttonEl, 'Factura de prueba');
  }
}

function formatGmailDateTime(value) {
  if (!value) return 'No disponible';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'No disponible';
  return new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(parsed);
}

function normalizeCallbackCode(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return /^[a-z0-9_-]{1,120}$/.test(normalized) ? normalized : null;
}

function takeGmailPaymentCallback() {
  const rawHash = String(window.location.hash || '').replace(/^#/, '');
  const separatorIndex = rawHash.indexOf('?');
  if (separatorIndex < 0) return null;

  const route = rawHash.slice(0, separatorIndex);
  const params = new URLSearchParams(rawHash.slice(separatorIndex + 1));
  const parameter = params.has('outlook_payment_status') ? 'outlook_payment_status' : 'gmail_payment_status';
  const provider = parameter === 'outlook_payment_status' ? 'outlook' : 'gmail';
  if (route !== '/integraciones' || !params.has(parameter)) return null;

  const status = String(params.get(parameter) || '').trim().toLowerCase();
  const code = normalizeCallbackCode(params.get('code'));
  params.delete(parameter);
  params.delete('code');
  const remainingQuery = params.toString();
  const cleanHash = `#${route}${remainingQuery ? `?${remainingQuery}` : ''}`;
  window.history.replaceState(
    {},
    document.title,
    `${window.location.pathname}${window.location.search}${cleanHash}`
  );

  return { status, code, provider };
}

function showGmailFeedback(feedbackEl, message, tone = 'info', duration = 5000) {
  if (!feedbackEl) return;
  const toneClasses = {
    success: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    error: 'border-red-200 bg-red-50 text-red-700',
    warning: 'border-amber-200 bg-amber-50 text-amber-800',
    info: 'border-blue-200 bg-blue-50 text-blue-700'
  };
  feedbackEl.textContent = message;
  feedbackEl.className = `mt-4 rounded-xl border px-4 py-3 text-sm ${toneClasses[tone] || toneClasses.info}`;
  feedbackEl.style.display = 'block';
  if (feedbackEl.feedbackTimeout) window.clearTimeout(feedbackEl.feedbackTimeout);
  if (duration > 0) {
    feedbackEl.feedbackTimeout = window.setTimeout(() => {
      feedbackEl.textContent = '';
      feedbackEl.style.display = 'none';
    }, duration);
  }
}

function renderGmailPaymentCard() {
  return `
    <section id="gmail-payment-integration-card" class="rounded-2xl border border-blue-200 bg-white p-5 shadow-xs">
      <div class="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <p class="text-xs uppercase tracking-[0.25em] text-blue-600">Conciliacion bancaria</p>
            <span id="gmail-payment-enabled-badge" class="rounded-full px-3 py-1 text-xs font-bold">Verificando...</span>
          </div>
          <h2 class="mt-2 text-2xl font-black text-slate-900">Correo de pagos</h2>
          <p class="mt-2 max-w-3xl text-sm text-slate-600">Conecta Gmail u Outlook para recibir los pagos de este hotel. Los avisos llegan a administracion y recepcion, y las transferencias se revisan en la conciliacion bancaria.</p>
        </div>
        <a id="gmail-payment-open-payments" href="#/pagos-bancarios" class="button button-primary" style="display:none;">Ver pagos bancarios</a>
      </div>

      <div id="gmail-payment-feedback" role="alert" aria-live="polite" style="display:none;"></div>
      <div class="mt-4 grid gap-4 rounded-xl bg-slate-50 p-4 md:grid-cols-2">
        <label class="text-sm font-semibold text-slate-700">Llave bancaria del hotel
          <input id="bank-payment-key-input" type="text" maxlength="160" autocomplete="off" class="mt-2 w-full rounded-lg border border-slate-300 p-2" placeholder="Ej. 0090237193 o @hotelok">
        </label>
        <label class="text-sm font-semibold text-slate-700">Nombre exacto de la etiqueta en Gmail
          <input id="bank-payment-label-input" type="text" maxlength="160" autocomplete="off" class="mt-2 w-full rounded-lg border border-slate-300 p-2" placeholder="PAGOS HOTEL ...">
        </label>
        <p class="text-sm text-slate-600 md:col-span-2">Se identifica el pago por la llave, aunque cambie la cuenta bancaria. Usa una cuenta de correo exclusiva para este hotel.</p>
        <button id="bank-payment-save-settings" type="button" data-idle-label="Guardar configuracion" class="button button-secondary">Guardar configuracion</button>
      </div>
      <details class="mt-4 rounded-xl border border-slate-200 p-4 text-sm text-slate-600">
        <summary class="cursor-pointer font-semibold text-slate-800">Como preparar el correo</summary>
        <ol class="mt-3 list-decimal space-y-2 pl-5">
          <li>En Gmail, crea una etiqueta con el nombre indicado arriba.</li>
          <li>Crea un filtro. En De escribe <strong>alertasynotificaciones@an.notificacionesbancolombia.com</strong>. En Contiene las palabras escribe <strong id="bank-payment-filter-query">conectado a la llave ...</strong>.</li>
          <li>Selecciona Aplicar la etiqueta y elige la etiqueta del hotel. Conserva los avisos en Recibidos.</li>
          <li>Guarda la configuracion y pulsa Conectar Gmail. Autoriza la cuenta que recibe los pagos.</li>
        </ol>
        <p class="mt-3 font-semibold text-slate-800">Preparar Outlook o Hotmail</p>
        <ol class="mt-2 list-decimal space-y-2 pl-5">
          <li>Usa la cuenta de Outlook o Hotmail donde el banco envia directamente los avisos de este hotel.</li>
          <li>En Outlook, abre Configuracion &gt; Correo &gt; Correo no deseado &gt; Remitentes y dominios seguros. Agrega <strong>alertasynotificaciones@an.notificacionesbancolombia.com</strong> y <strong>alertasynotificaciones@ayn.notificacionesbancolombia.com</strong>, y guarda.</li>
          <li>Conserva los avisos originales en la Bandeja de entrada. Revisa que ninguna regla los mueva automaticamente a otra carpeta.</li>
          <li>Guarda la llave bancaria del hotel, pulsa Conectar Outlook y acepta el permiso para leer el correo.</li>
          <li>Al regresar, pulsa Probar Outlook y Sincronizar ahora. Revisa el resultado en Ver pagos bancarios.</li>
        </ol>
        <p class="mt-2">Outlook se revisa automaticamente cada minuto. Puedes cerrar el navegador; no necesitas crear una carpeta especial.</p>
      </details>

      <div class="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <article class="rounded-2xl border border-slate-200 bg-slate-50 p-4">
          <p class="text-xs font-semibold uppercase tracking-wider text-slate-400">Cuenta conectada</p>
          <p id="gmail-payment-email" class="mt-2 break-all text-sm font-bold text-slate-800">Consultando...</p>
        </article>
        <article class="rounded-2xl border border-slate-200 bg-slate-50 p-4">
          <p class="text-xs font-semibold uppercase tracking-wider text-slate-400">Etiqueta vigilada</p>
          <p id="gmail-payment-label" class="mt-2 text-sm font-bold text-slate-800">Consultando...</p>
        </article>
        <article class="rounded-2xl border border-slate-200 bg-slate-50 p-4">
          <p class="text-xs font-semibold uppercase tracking-wider text-slate-400">Gmail Watch</p>
          <p id="gmail-payment-watch" class="mt-2 text-sm font-bold text-slate-800">Consultando...</p>
        </article>
        <article class="rounded-2xl border border-slate-200 bg-slate-50 p-4">
          <p class="text-xs font-semibold uppercase tracking-wider text-slate-400">Expiracion</p>
          <p id="gmail-payment-expiration" class="mt-2 text-sm font-bold text-slate-800">Consultando...</p>
        </article>
      </div>

      <div class="mt-4 grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm md:grid-cols-3">
        <div><span class="font-semibold text-slate-500">Ultima renovacion:</span> <span id="gmail-payment-last-renewal" class="text-slate-800">No disponible</span></div>
        <div><span class="font-semibold text-slate-500">Fallos consecutivos:</span> <span id="gmail-payment-renewal-failures" class="text-slate-800">0</span></div>
        <div id="gmail-payment-last-error-row" style="display:none;"><span class="font-semibold text-slate-500">Ultimo codigo:</span> <span id="gmail-payment-last-error" class="font-mono text-xs text-red-700"></span></div>
      </div>

      <p class="mt-5 text-sm text-slate-600">Al conectar Gmail, autorizas la lectura del buzon. La conciliacion usa la etiqueta y la llave configuradas para leer los avisos bancarios y guardar nombre del pagador, valor, fecha y referencia. Los datos se muestran a administracion y recepcion de este hotel. Puedes desconectar la cuenta en cualquier momento. <a href="/privacidad#gmail" target="_blank" rel="noopener" class="font-semibold text-blue-600 underline">Politica de privacidad</a>.</p>
      <div class="mt-5 flex flex-wrap gap-3">
        <button type="button" id="gmail-payment-connect" data-idle-label="Conectar Gmail" class="button button-primary">Conectar Gmail</button>
        <div id="gmail-payment-connected-actions" class="flex flex-wrap gap-3" style="display:none;">
          <button type="button" id="gmail-payment-renew" data-idle-label="Renovar Gmail Watch" class="button button-secondary">Renovar Gmail Watch</button>
          <button type="button" id="gmail-payment-test" data-idle-label="Probar conexion" class="button button-accent">Probar conexion</button>
          <button type="button" id="gmail-payment-disconnect" data-idle-label="Desconectar" class="button button-danger">Desconectar</button>
        </div>
        <button type="button" id="gmail-payment-refresh" data-idle-label="Actualizar estado" class="button button-neutral">Actualizar estado</button>
      </div>
      <div class="mt-6 border-t border-slate-200 pt-5">
        <h3 class="text-base font-bold text-slate-800">Outlook para pagos bancarios</h3>
        <p id="outlook-payment-state" class="mt-2 text-sm text-slate-600" aria-live="polite">Consultando...</p>
        <p id="outlook-payment-last-sync" class="mt-1 text-sm text-slate-500"></p>
        <p class="mt-3 text-sm text-slate-600">Al conectar Outlook, autorizas la lectura del correo. Revisamos la bandeja de entrada para guardar los datos de los avisos bancarios y mostrarlos al personal autorizado de este hotel. Puedes desconectar la cuenta en cualquier momento. <a href="/privacidad#calendarios" target="_blank" rel="noopener" class="font-semibold text-blue-600 underline">Politica de privacidad</a>.</p>
        <div class="mt-3 flex flex-wrap gap-3">
          <button type="button" id="outlook-payment-connect" data-idle-label="Conectar Outlook" class="button button-primary">Conectar Outlook</button>
          <button type="button" id="outlook-payment-sync" data-idle-label="Sincronizar ahora" class="button button-secondary" style="display:none;">Sincronizar ahora</button>
          <button type="button" id="outlook-payment-test" data-idle-label="Probar Outlook" class="button button-accent" style="display:none;">Probar Outlook</button>
          <button type="button" id="outlook-payment-disconnect" data-idle-label="Desconectar Outlook" class="button button-danger" style="display:none;">Desconectar Outlook</button>
        </div>
      </div>

      <p class="mt-4 text-xs text-slate-500">Gmail utiliza la etiqueta configurada. Outlook revisa la bandeja de entrada.</p>
    </section>
  `;
}

function getGmailPaymentUi() {
  const root = currentContainer?.querySelector('#gmail-payment-integration-card');
  if (!root) return null;
  const ui = {
    root,
    keyInput: root.querySelector('#bank-payment-key-input'),
    labelInput: root.querySelector('#bank-payment-label-input'),
    filterQuery: root.querySelector('#bank-payment-filter-query'),
    saveSettingsButton: root.querySelector('#bank-payment-save-settings'),
    outlookState: root.querySelector('#outlook-payment-state'),
    outlookLastSync: root.querySelector('#outlook-payment-last-sync'),
    enabledBadge: root.querySelector('#gmail-payment-enabled-badge'),
    feedback: root.querySelector('#gmail-payment-feedback'),
    email: root.querySelector('#gmail-payment-email'),
    label: root.querySelector('#gmail-payment-label'),
    watch: root.querySelector('#gmail-payment-watch'),
    expiration: root.querySelector('#gmail-payment-expiration'),
    lastRenewal: root.querySelector('#gmail-payment-last-renewal'),
    renewalFailures: root.querySelector('#gmail-payment-renewal-failures'),
    lastErrorRow: root.querySelector('#gmail-payment-last-error-row'),
    lastError: root.querySelector('#gmail-payment-last-error'),
    connectButton: root.querySelector('#gmail-payment-connect'),
    connectedActions: root.querySelector('#gmail-payment-connected-actions'),
    renewButton: root.querySelector('#gmail-payment-renew'),
    testButton: root.querySelector('#gmail-payment-test'),
    disconnectButton: root.querySelector('#gmail-payment-disconnect'),
    refreshButton: root.querySelector('#gmail-payment-refresh'),
    paymentsLink: root.querySelector('#gmail-payment-open-payments')
  };
  ui.outlookButtons = Object.fromEntries(['connect', 'sync', 'test', 'disconnect'].map(action => [action, root.querySelector(`#outlook-payment-${action}`)]));
  ui.actionButtons = [ui.connectButton, ui.renewButton, ui.testButton, ui.disconnectButton, ui.refreshButton, ui.saveSettingsButton, ...Object.values(ui.outlookButtons)].filter(Boolean);
  return ui;
}

function watchStatusLabel(value) {
  const labels = {
    active: 'Activo',
    pending: 'Pendiente',
    renewal_pending: 'Renovacion pendiente',
    label_missing: 'Falta configurar la etiqueta',
    error: 'Con error'
  };
  return labels[value] || (value ? String(value) : 'No activo');
}

function renderGmailPaymentStatus(ui, status, pilotStatus) {
  if (!ui) return;
  const integrationEnabled = pilotStatus?.integrationEnabled === true;
  ui.enabledBadge.textContent = integrationEnabled ? 'Procesamiento habilitado' : 'Procesamiento deshabilitado';
  ui.enabledBadge.className = integrationEnabled
    ? 'rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-700'
    : 'rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800';

  if (!ui.settingsLoaded && status.configuredLabelName) {
    ui.labelInput.value = status.configuredLabelName;
    ui.keyInput.value = status.bankKey || '';
    ui.filterQuery.textContent = `conectado a la llave ${status.bankKey || '...'}`;
    ui.settingsLoaded = true;
  }
  ui.email.textContent = status.connected ? (status.connectedEmail || 'Cuenta conectada') : 'Sin cuenta conectada';
  ui.label.textContent = status.labelName
    ? `${status.labelName}${status.labelConfigured ? ' · configurada' : ' · pendiente'}`
    : 'No configurada';
  ui.watch.textContent = status.connected ? watchStatusLabel(status.watchStatus) : 'No activo';
  ui.expiration.textContent = formatGmailDateTime(status.watchExpiration);
  ui.lastRenewal.textContent = formatGmailDateTime(status.lastWatchRenewedAt);
  ui.renewalFailures.textContent = String(status.renewalFailures || 0);
  ui.lastError.textContent = status.lastErrorCode || '';
  ui.lastErrorRow.style.display = status.lastErrorCode ? 'block' : 'none';
  ui.connectButton.style.display = status.connected && status.watchStatus !== 'error' ? 'none' : 'inline-flex';
  ui.connectedActions.style.display = status.connected ? 'flex' : 'none';
  ui.paymentsLink.style.display = integrationEnabled ? 'inline-flex' : 'none';
}

function setGmailActionLoading(ui, activeButton, loading, loadingLabel = 'Procesando...') {
  ui?.actionButtons?.forEach((button) => {
    const outlookUnavailable = ui.outlookAvailable === false && button !== ui.outlookButtons?.disconnect &&
      Object.values(ui.outlookButtons || {}).includes(button);
    button.disabled = loading || outlookUnavailable;
    if (!loading) button.textContent = button.dataset.idleLabel || button.textContent;
  });
  if (loading && activeButton) activeButton.textContent = loadingLabel;
}

async function loadGmailPaymentStatus(ui, pilotStatus, mountToken, { announce = false } = {}) {
  if (!ui || !supabaseInstance) return null;
  try {
    const status = await getBankPaymentGmailStatus(supabaseInstance);
    if (mountToken !== currentMountToken || !currentContainer?.contains(ui.root)) return null;
    renderGmailPaymentStatus(ui, status, pilotStatus);
    if (announce) showGmailFeedback(ui.feedback, 'Estado de Gmail actualizado.', 'success');
    return status;
  } catch (error) {
    if (mountToken !== currentMountToken || !currentContainer?.contains(ui.root)) return null;
    console.warn('[Integraciones] No fue posible consultar el estado de Gmail de pagos.');
    showGmailFeedback(ui.feedback, error.message || 'No se pudo consultar el estado de Gmail.', 'error', 0);
    return null;
  }
}

async function runGmailPaymentAction(action, ui, pilotStatus, mountToken, button) {
  if (!ui || !supabaseInstance || mountToken !== currentMountToken) return;
  const loadingLabels = {
    connect: 'Redirigiendo...',
    renew: 'Renovando...',
    test: 'Probando...',
    disconnect: 'Desconectando...',
    refresh: 'Actualizando...'
  };

  if (action === 'disconnect' && !window.confirm('Estas seguro de que deseas desconectar la cuenta Gmail de pagos?')) {
    return;
  }

  setGmailActionLoading(ui, button, true, loadingLabels[action]);
  try {
    if (action === 'connect') {
      await saveEmailSettings(ui);
      const { authUrl } = await startBankPaymentGmailOAuth(supabaseInstance);
      if (mountToken !== currentMountToken) return;
      window.location.assign(authUrl);
      return;
    }
    if (action === 'renew') {
      await renewBankPaymentGmailWatch(supabaseInstance);
      showGmailFeedback(ui.feedback, 'Gmail Watch fue renovado correctamente.', 'success');
    } else if (action === 'test') {
      const result = await testBankPaymentGmailConnection(supabaseInstance);
      if (!result.ok) throw new Error('Google no confirmo la conexion de Gmail.');
      showGmailFeedback(ui.feedback, `Conexion verificada${result.connectedEmail ? ` para ${result.connectedEmail}` : ''}.`, 'success');
    } else if (action === 'disconnect') {
      await disconnectBankPaymentGmail(supabaseInstance);
      showGmailFeedback(ui.feedback, 'Cuenta Gmail desconectada.', 'success');
    } else if (action === 'refresh') {
      await loadGmailPaymentStatus(ui, pilotStatus, mountToken, { announce: true });
      return;
    }

    await loadGmailPaymentStatus(ui, pilotStatus, mountToken);
  } catch (error) {
    if (mountToken !== currentMountToken) return;
    console.warn(`[Integraciones] Fallo la accion Gmail '${action}'.`);
    showGmailFeedback(ui.feedback, error.message || 'No se pudo completar la accion de Gmail.', 'error', 0);
  } finally {
    if (mountToken === currentMountToken) setGmailActionLoading(ui, button, false);
  }
}

async function saveEmailSettings(ui) {
  const settings = { bankKey: ui.keyInput.value.trim(), labelName: ui.labelInput.value.trim() };
  if (!settings.bankKey || !settings.labelName) throw new Error('Escribe la llave y el nombre exacto de la etiqueta de Gmail.');
  await saveBankPaymentEmailSettings(supabaseInstance, settings);
  ui.filterQuery.textContent = `conectado a la llave ${settings.bankKey}`;
}

async function loadOutlookPaymentStatus(ui, mountToken) {
  try {
    const status = await getBankPaymentOutlookStatus(supabaseInstance);
    if (mountToken !== currentMountToken || !currentContainer?.contains(ui.root)) return;
    ui.outlookAvailable = status.available;
    ui.outlookState.textContent = status.available === false
      ? 'La conexion de Microsoft aun requiere configuracion. Contacta a administracion.'
      : status.connected
      ? `${status.connectedEmail || 'Cuenta conectada'} · ${watchStatusLabel(status.watchStatus)}${status.lastErrorCode ? ' · Revisa la conexion' : ''}`
      : 'Sin cuenta Outlook conectada';
    ui.outlookLastSync.textContent = status.lastSyncedAt ? `Ultima sincronizacion: ${formatGmailDateTime(status.lastSyncedAt)}` : 'Revision automatica cada minuto';
    for (const [action, button] of Object.entries(ui.outlookButtons)) {
      const visible = action === 'connect' ? !status.connected || status.watchStatus === 'error' : status.connected;
      button.style.display = visible ? 'inline-flex' : 'none';
      button.disabled = status.available === false && action !== 'disconnect';
    }
  } catch (error) {
    if (mountToken === currentMountToken) ui.outlookState.textContent = error.message || 'No se pudo consultar Outlook.';
  }
}

async function runOutlookPaymentAction(action, ui, mountToken) {
  if (mountToken !== currentMountToken) return;
  if (action === 'disconnect' && !window.confirm('Deseas desconectar Outlook para los pagos de este hotel?')) return;
  const button = ui.outlookButtons[action];
  setGmailActionLoading(ui, button, true);
  try {
    if (action === 'connect') await saveEmailSettings(ui);
    const result = await runBankPaymentOutlookAction(supabaseInstance, action);
    if (mountToken !== currentMountToken) return;
    if (action === 'connect') { window.location.assign(result.authUrl); return; }
    showGmailFeedback(ui.feedback, action === 'disconnect' ? 'Outlook desconectado.' : action === 'test' ? 'Conexion Outlook verificada. Se puede leer la bandeja de entrada.' : 'Correo Outlook sincronizado.', 'success');
    await loadOutlookPaymentStatus(ui, mountToken);
  } catch (error) {
    if (mountToken === currentMountToken) showGmailFeedback(ui.feedback, error.message || 'No se pudo completar la accion de Outlook.', 'error', 0);
  } finally {
    if (mountToken === currentMountToken) setGmailActionLoading(ui, button, false);
  }
}

function showGmailCallbackResult(ui, callbackResult) {
  if (!ui || !callbackResult) return;
  const suffix = callbackResult.code ? ` Codigo: ${callbackResult.code}.` : '';
  if (callbackResult.provider === 'outlook') {
    if (callbackResult.status === 'connected_sync_pending') {
      showGmailFeedback(ui.feedback, 'Outlook quedo conectado. La primera sincronizacion requiere revision; pulsa Probar Outlook o Sincronizar ahora.', 'warning', 0);
      return;
    }
    showGmailFeedback(ui.feedback, callbackResult.status === 'success'
      ? 'Outlook quedo conectado. Los avisos bancarios se sincronizan cada minuto.'
      : `No se pudo completar la conexion con Outlook.${suffix}`, callbackResult.status === 'success' ? 'success' : 'error', 8000);
    return;
  }
  if (callbackResult.status === 'success') {
    showGmailFeedback(ui.feedback, 'La cuenta Gmail quedo conectada y Gmail Watch fue activado.', 'success', 8000);
  } else if (callbackResult.status === 'connected_watch_pending') {
    showGmailFeedback(ui.feedback, `La cuenta quedo conectada, pero Gmail Watch requiere atencion.${suffix}`, 'warning', 0);
  } else {
    showGmailFeedback(ui.feedback, `No se pudo completar la conexion con Gmail.${suffix}`, 'error', 0);
  }
}

function renderModuleLayout({ showGmailPaymentCard = false } = {}) {
  currentContainer.innerHTML = `
    <div class="space-y-6 p-4 md:p-8">
      <section class="rounded-[28px] bg-linear-to-br from-slate-950 via-slate-900 to-blue-950 p-6 text-white shadow-2xl">
        <div class="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p class="text-xs uppercase tracking-[0.35em] text-blue-200">Integraciones</p>
            <h1 class="mt-2 text-3xl font-black">Centro de integraciones y crecimiento</h1>
            <p class="mt-2 max-w-3xl text-sm text-blue-100">Gestiona calendarios, habilita facturacion con Alegra y deja trazabilidad real de las integraciones contables, fiscales y OTA que tu hotel necesita.</p>
          </div>
          <div class="rounded-2xl border border-white/10 bg-white/10 px-4 py-3 text-sm text-blue-50 backdrop-blur-sm">
            Lo activo, lo solicitado y lo que esta en evaluacion queda concentrado aqui.
          </div>
        </div>
        <div id="calendar-main-feedback" role="alert" aria-live="assertive" style="display:none;" class="mt-4"></div>
      </section>

      <div id="ota-ical-panel"></div>

      ${showGmailPaymentCard ? renderGmailPaymentCard() : ''}

      <section class="grid gap-6 xl:grid-cols-[1.2fr_0.8fr]">
        <article class="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <p class="text-xs uppercase tracking-[0.25em] text-slate-400">Calendarios conectados</p>
          <h2 class="mt-1 text-xl font-bold text-slate-900">Google y Outlook</h2>
          <p class="mt-2 text-sm text-slate-600">Sincroniza reservas, evita sobreventa y valida la conexion con eventos de prueba.</p>
          <div class="mt-5 space-y-4">
            <div class="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div class="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div>
                  <h3 class="text-lg font-bold text-slate-900">Google Calendar</h3>
                  <p id="google-status-text" class="mt-1 text-sm text-slate-500">Verificando estado...</p>
                </div>
                <div class="flex flex-wrap gap-2">
                  <button type="button" id="btn-connect-google" class="button button-primary py-2 px-4 rounded-md">Conectar</button>
                  <button type="button" id="btn-disconnect-google" class="button button-danger py-2 px-4 rounded-md" style="display:none;">Desconectar</button>
                  <button type="button" id="btn-listar-google" class="button button-accent py-2 px-4 rounded-md">Ver eventos</button>
                </div>
              </div>
              <form id="google-test-form" style="display:none;" class="mt-4 rounded-xl border border-slate-200 bg-white p-4">
                <p class="mb-2 text-sm font-medium">Probar la conexion</p>
                <div class="flex items-center gap-2">
                  <input type="text" name="test_event_summary" placeholder="Titulo del evento de prueba" class="form-control text-sm grow">
                  <button type="submit" class="button button-secondary py-1 px-3 text-sm">Crear evento</button>
                </div>
                <div id="google-test-feedback" class="mt-2 text-sm"></div>
              </form>
              <ul id="google-lista-eventos" class="mt-4 text-sm space-y-1"></ul>
            </div>
            <div class="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div class="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div>
                  <h3 class="text-lg font-bold text-slate-900">Outlook Calendar</h3>
                  <p id="outlook-status-text" class="mt-1 text-sm text-slate-500">Verificando estado...</p>
                </div>
                <div class="flex flex-wrap gap-2">
                  <button type="button" id="btn-connect-outlook" class="button button-primary py-2 px-4 rounded-md">Conectar</button>
                  <button type="button" id="btn-disconnect-outlook" class="button button-danger py-2 px-4 rounded-md" style="display:none;">Desconectar</button>
                  <button type="button" id="btn-listar-outlook" class="button button-accent py-2 px-4 rounded-md">Ver eventos</button>
                </div>
              </div>
              <form id="outlook-test-form" style="display:none;" class="mt-4 rounded-xl border border-slate-200 bg-white p-4">
                <p class="mb-2 text-sm font-medium">Probar la conexion</p>
                <div class="flex items-center gap-2">
                  <input type="text" name="test_event_summary" placeholder="Titulo del evento de prueba" class="form-control text-sm grow">
                  <button type="submit" class="button button-secondary py-1 px-3 text-sm">Crear evento</button>
                </div>
                <div id="outlook-test-feedback" class="mt-2 text-sm"></div>
              </form>
              <ul id="outlook-lista-eventos" class="mt-4 text-sm space-y-1"></ul>
            </div>
          </div>
        </article>

        <article class="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <p class="text-xs uppercase tracking-[0.25em] text-slate-400">Fiscal / contable</p>
          <h2 class="mt-1 text-xl font-bold text-slate-900">Alegra y roadmap fiscal</h2>
          <p class="mt-2 text-sm text-slate-600">Mantiene la configuracion real de Alegra y deja priorizadas otras conexiones contables o tributarias.</p>
          <form id="alegra-config-form" class="mt-5 space-y-4 rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div>
              <label class="mb-1 block text-sm font-semibold text-slate-700">Usuario de Alegra</label>
              <input type="text" name="alegra_usuario" class="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm outline-hidden focus:border-blue-300" placeholder="correo o usuario">
            </div>
            <div>
              <label class="mb-1 block text-sm font-semibold text-slate-700">Token / API key</label>
              <input type="password" name="alegra_token" class="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm outline-hidden focus:border-blue-300" placeholder="Token seguro de Alegra">
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="submit" id="alegra-save-btn" class="button button-primary py-2 px-4 rounded-md">Guardar configuracion</button>
              <button type="button" id="alegra-test-btn" class="button button-secondary py-2 px-4 rounded-md">Probar conexion</button>
              <button type="button" id="alegra-invoice-btn" class="button button-accent py-2 px-4 rounded-md">Factura de prueba</button>
            </div>
            <div id="alegra-feedback" style="display:none;" class="mt-2"></div>
          </form>
        </article>
      </section>

      <section class="grid gap-6 xl:grid-cols-[1fr_1fr]">
        <article class="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div class="flex items-center justify-between gap-3">
            <div>
              <p class="text-xs uppercase tracking-[0.25em] text-slate-400">Catalogo fiscal</p>
              <h2 class="mt-1 text-xl font-bold text-slate-900">Integraciones contables y fiscales</h2>
            </div>
            <span class="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">Prioriza por hotel</span>
          </div>
          <div class="mt-4 grid gap-4 md:grid-cols-2">
            ${renderCatalogCards(ACCOUNTING_INTEGRATIONS)}
          </div>
        </article>

        <article class="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div class="flex items-center justify-between gap-3">
            <div>
              <p class="text-xs uppercase tracking-[0.25em] text-slate-400">OTAs / channel manager</p>
              <h2 class="mt-1 text-xl font-bold text-slate-900">Linea futura evaluada</h2>
            </div>
            <span class="rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">Evaluacion viva</span>
          </div>
          <p class="mt-2 text-sm text-slate-600">Aqui dejamos priorizados los conectores que mas pueden elevar ocupacion, reducir carga manual y aumentar el valor comercial del SaaS.</p>
          <div class="mt-4 grid gap-4 md:grid-cols-2">
            ${renderCatalogCards(OTA_INTEGRATIONS)}
          </div>
        </article>
      </section>

      <section class="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div class="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <p class="text-xs uppercase tracking-[0.25em] text-slate-400">Historial del hotel</p>
            <h2 class="mt-1 text-xl font-bold text-slate-900">Solicitudes registradas</h2>
            <p class="mt-2 text-sm text-slate-600">Todo lo que tu hotel pida desde integraciones queda visible aqui para seguimiento comercial y de producto.</p>
          </div>
          <div id="integration-request-feedback" style="display:none;" class="w-full md:max-w-md"></div>
        </div>
        <div id="integration-request-list" class="mt-4"></div>
      </section>
    </div>
  `;
}

export async function mount(container, sbInstance, user) {
  console.log('[Integraciones.js] Montando el modulo de integraciones...');
  unmount();
  const mountToken = ++currentMountToken;

  supabaseInstance = sbInstance;
  userObject = user;
  currentContainer = container;
  currentHotelId = userObject?.user_metadata?.hotel_id || null;
  currentProfileHotelId = null;
  const gmailCallbackResult = takeGmailPaymentCallback();

  if (userObject?.id) {
    try {
      const { data: perfil, error: perfilError } = await supabaseInstance
        .from('usuarios')
        .select('hotel_id')
        .eq('id', userObject.id)
        .single();
      if (perfilError) throw perfilError;
      currentProfileHotelId = perfil?.hotel_id ? String(perfil.hotel_id) : null;
      if (currentProfileHotelId) currentHotelId = currentProfileHotelId;
    } catch (err) {
      console.error('Error fetching hotel_id:', err);
    }
  }

  if (mountToken !== currentMountToken) return;

  if (!currentHotelId) {
    container.innerHTML = '<div class="rounded-2xl border border-red-200 bg-red-50 p-8 text-center text-red-700 shadow-xs">No se pudo identificar el hotel actual para gestionar integraciones.</div>';
    return;
  }

  let bankPaymentPilotStatus = null;
  if (currentProfileHotelId) {
    try {
      bankPaymentPilotStatus = await getBankPaymentPilotStatus(supabaseInstance, currentProfileHotelId);
    } catch {
      console.warn('[Integraciones] No fue posible verificar la tarjeta del piloto Gmail.');
    }
  }

  if (mountToken !== currentMountToken) return;
  const showGmailPaymentCard = Boolean(
    bankPaymentPilotStatus?.eligible === true && bankPaymentPilotStatus?.isAdmin === true
  );

  renderModuleLayout({ showGmailPaymentCard });

  const calendarUiElements = {
    mainFeedback: container.querySelector('#calendar-main-feedback'),
    google: {
      statusEl: container.querySelector('#google-status-text'),
      connectBtn: container.querySelector('#btn-connect-google'),
      disconnectBtn: container.querySelector('#btn-disconnect-google'),
      listarBtn: container.querySelector('#btn-listar-google'),
      testForm: container.querySelector('#google-test-form'),
      testFeedbackEl: container.querySelector('#google-test-feedback'),
      listaEventosEl: container.querySelector('#google-lista-eventos')
    },
    outlook: {
      statusEl: container.querySelector('#outlook-status-text'),
      connectBtn: container.querySelector('#btn-connect-outlook'),
      disconnectBtn: container.querySelector('#btn-disconnect-outlook'),
      testForm: container.querySelector('#outlook-test-form'),
      testFeedbackEl: container.querySelector('#outlook-test-feedback'),
      listarBtn: container.querySelector('#btn-listar-outlook'),
      listaEventosEl: container.querySelector('#outlook-lista-eventos')
    }
  };

  addEvt(calendarUiElements.google.connectBtn, 'click', () => iniciarConexionCalendario('google', calendarUiElements.google.statusEl));
  addEvt(calendarUiElements.google.disconnectBtn, 'click', (e) => desconectarCalendario('google', e.target, calendarUiElements.google.statusEl, calendarUiElements));
  addEvt(calendarUiElements.google.testForm, 'submit', (e) => { e.preventDefault(); crearEventoDePrueba('google', e.target, e.target.querySelector('button'), calendarUiElements.google.testFeedbackEl, calendarUiElements); });
  addEvt(calendarUiElements.google.listarBtn, 'click', () => listarEventosGoogle(calendarUiElements));

  addEvt(calendarUiElements.outlook.connectBtn, 'click', () => iniciarConexionCalendario('outlook', calendarUiElements.outlook.statusEl));
  addEvt(calendarUiElements.outlook.disconnectBtn, 'click', (e) => desconectarCalendario('outlook', e.target, calendarUiElements.outlook.statusEl, calendarUiElements));
  addEvt(calendarUiElements.outlook.testForm, 'submit', (e) => { e.preventDefault(); crearEventoDePrueba('outlook', e.target, e.target.querySelector('button'), calendarUiElements.outlook.testFeedbackEl, calendarUiElements); });
  addEvt(calendarUiElements.outlook.listarBtn, 'click', () => listarEventosOutlook(calendarUiElements));

  addEvt(calendarUiElements.google.listaEventosEl, 'click', (event) => {
    const button = event.target.closest('.delete-calendar-event');
    if (button) deleteCalendarEvent(button.dataset.provider, button.dataset.eventId, calendarUiElements);
  });
  addEvt(calendarUiElements.outlook.listaEventosEl, 'click', (event) => {
    const button = event.target.closest('.delete-calendar-event');
    if (button) deleteCalendarEvent(button.dataset.provider, button.dataset.eventId, calendarUiElements);
  });

  const alegraForm = container.querySelector('#alegra-config-form');
  const alegraFeedback = container.querySelector('#alegra-feedback');
  const alegraSaveBtn = container.querySelector('#alegra-save-btn');
  const alegraTestBtn = container.querySelector('#alegra-test-btn');
  const alegraInvoiceBtn = container.querySelector('#alegra-invoice-btn');
  const requestFeedback = container.querySelector('#integration-request-feedback');
  const gmailPaymentUi = showGmailPaymentCard ? getGmailPaymentUi() : null;

  if (gmailPaymentUi) {
    renderGmailPaymentStatus(gmailPaymentUi, { connected: false, renewalFailures: 0 }, bankPaymentPilotStatus);
    showGmailCallbackResult(gmailPaymentUi, gmailCallbackResult);
    addEvt(gmailPaymentUi.saveSettingsButton, 'click', async () => {
      setGmailActionLoading(gmailPaymentUi, gmailPaymentUi.saveSettingsButton, true, 'Guardando...');
      try { await saveEmailSettings(gmailPaymentUi); showGmailFeedback(gmailPaymentUi.feedback, 'Configuracion guardada para este hotel.', 'success'); }
      catch (error) { showGmailFeedback(gmailPaymentUi.feedback, error.message, 'error', 0); }
      finally { if (mountToken === currentMountToken) setGmailActionLoading(gmailPaymentUi, null, false); }
    });
    for (const action of Object.keys(gmailPaymentUi.outlookButtons)) addEvt(gmailPaymentUi.outlookButtons[action], 'click', () => {
      void runOutlookPaymentAction(action, gmailPaymentUi, mountToken);
    });
    addEvt(gmailPaymentUi.connectButton, 'click', () => {
      void runGmailPaymentAction('connect', gmailPaymentUi, bankPaymentPilotStatus, mountToken, gmailPaymentUi.connectButton);
    });
    addEvt(gmailPaymentUi.renewButton, 'click', () => {
      void runGmailPaymentAction('renew', gmailPaymentUi, bankPaymentPilotStatus, mountToken, gmailPaymentUi.renewButton);
    });
    addEvt(gmailPaymentUi.testButton, 'click', () => {
      void runGmailPaymentAction('test', gmailPaymentUi, bankPaymentPilotStatus, mountToken, gmailPaymentUi.testButton);
    });
    addEvt(gmailPaymentUi.disconnectButton, 'click', () => {
      void runGmailPaymentAction('disconnect', gmailPaymentUi, bankPaymentPilotStatus, mountToken, gmailPaymentUi.disconnectButton);
    });
    addEvt(gmailPaymentUi.refreshButton, 'click', () => {
      void runGmailPaymentAction('refresh', gmailPaymentUi, bankPaymentPilotStatus, mountToken, gmailPaymentUi.refreshButton);
    });
  }

  addEvt(alegraForm, 'submit', (event) => {
    event.preventDefault();
    guardarConfiguracionAlegra(alegraForm, alegraFeedback, alegraSaveBtn);
  });
  addEvt(alegraTestBtn, 'click', () => probarConexionAlegra(alegraFeedback, alegraTestBtn));
  addEvt(alegraInvoiceBtn, 'click', () => generarFacturaPruebaAlegra(alegraFeedback, alegraInvoiceBtn));

  container.querySelectorAll('.integration-request-btn').forEach((button) => {
    addEvt(button, 'click', () => requestIntegration(button.dataset.provider, button.dataset.category, requestFeedback));
  });

  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.has('calendar_status')) {
    const status = urlParams.get('calendar_status');
    const provider = urlParams.get('provider');
    const message = urlParams.get('message') || '';
    showFeedback(calendarUiElements.mainFeedback, status === 'success' ? `Conexion con ${provider} exitosa.` : `Fallo la autorizacion con ${provider}: ${message}`, status !== 'success', 5000);
    window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
  }

  const otaIcalContainer = container.querySelector('#ota-ical-panel');
  if (otaIcalContainer && currentProfileHotelId) {
    otaIcalPanel = crearPanelOtaIcal({
      container: otaIcalContainer,
      supabase: supabaseInstance,
      hotelId: currentProfileHotelId,
      baseUrl: supabaseProjectUrl
    });
  }

  const initialLoads = [
    otaIcalPanel ? otaIcalPanel.iniciar().catch(() => {
      console.warn('[Integraciones] No fue posible cargar la sincronizacion iCal.');
    }) : Promise.resolve(),
    verificarEstadoCalendarios(calendarUiElements),
    loadAlegraConfig(alegraForm, alegraFeedback),
    loadIntegrationRequests()
  ];
  if (gmailPaymentUi) {
    initialLoads.push(loadGmailPaymentStatus(gmailPaymentUi, bankPaymentPilotStatus, mountToken), loadOutlookPaymentStatus(gmailPaymentUi, mountToken));
  }
  await Promise.all(initialLoads);
}

export function unmount() {
  currentMountToken += 1;
  const gmailFeedback = currentContainer?.querySelector('#gmail-payment-feedback');
  if (gmailFeedback?.feedbackTimeout) window.clearTimeout(gmailFeedback.feedbackTimeout);
  cleanupListeners();
  otaIcalPanel?.destruir();
  otaIcalPanel = null;
  currentHotelId = null;
  currentProfileHotelId = null;
  supabaseInstance = null;
  userObject = null;
  currentContainer = null;
}
