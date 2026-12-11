// ====================================================================
// ============ SCRIPT.JS - VERSIÓN FINAL Y FUNCIONAL =================
// ====================================================================

// --- CAPTURA DE REFERIDO (SE EJECUTA AL CARGAR LA PÁGINA) ---
const params = new URLSearchParams(window.location.search);
const refId = params.get('ref');
if (refId) {
  localStorage.setItem('referido_id', refId);
}
// ----------------------------------------------------------------

// Importaciones y constantes globales
import { supabase } from '/js/supabaseClient.js';

const LANDING_TRACK_EVENT_ENDPOINT = 'https://iikpqpdoslyduecibaij.supabase.co/functions/v1/landing-track-event';

// ===================================================================
// ========= INICIO: FUNCIONES DE UTILIDAD (NECESARIAS) =========
// ===================================================================
function showAlert(element, message, type = 'info', duration = 0) {
  if (!element) return;
  element.className = `alert alert-${type} mt-3`;
  element.innerHTML = message; // <-- ESTE ES EL CAMBIO CLAVE
  element.classList.remove('d-none');
  if (element.alertTimeout) clearTimeout(element.alertTimeout);
  if (duration > 0) {
      element.alertTimeout = setTimeout(() => {
          element.classList.add('d-none'); element.innerHTML = ''; // <-- Y aquí también
      }, duration);
  }
}

function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).toLowerCase());
}
function getLandingVisitorId() {
  const key = 'gestionhotel.sales_chat_visitor_id';
  const storedId = window.localStorage.getItem(key);
  if (storedId) return storedId;

  const generatedId = `landing_${crypto.randomUUID()}`;
  window.localStorage.setItem(key, generatedId);
  return generatedId;
}

function getLandingSessionId() {
  const key = 'gestionhotel.landing_session_id';
  const storedId = window.sessionStorage.getItem(key);
  if (storedId) return storedId;

  const generatedId = `session_${crypto.randomUUID()}`;
  window.sessionStorage.setItem(key, generatedId);
  return generatedId;
}

function trackLandingEvent(eventName, metadata = {}) {
  const urlParams = new URLSearchParams(window.location.search);
  return fetch(LANDING_TRACK_EVENT_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    keepalive: true,
    body: JSON.stringify({
      eventName,
      source: 'landing',
      visitorId: getLandingVisitorId(),
      sessionId: getLandingSessionId(),
      pagePath: `${window.location.pathname}${window.location.hash || ''}`,
      referrer: document.referrer || '',
      utm_source: urlParams.get('utm_source') || '',
      utm_medium: urlParams.get('utm_medium') || '',
      utm_campaign: urlParams.get('utm_campaign') || '',
      utm_term: urlParams.get('utm_term') || '',
      utm_content: urlParams.get('utm_content') || '',
      metadata
    })
  }).catch((error) => {
    console.warn('No se pudo registrar el evento comercial:', error);
  });
}

// ===================================================================
// ========= FIN: FUNCIONES DE UTILIDAD (NECESARIAS) ==========
// ===================================================================



document.addEventListener('DOMContentLoaded', () => {

     const togglePassword = document.querySelector('#togglePassword');
    const passwordInput = document.querySelector('#registroPassword');
    const toggleConfirmPassword = document.querySelector('#toggleConfirmPassword');
    const confirmPasswordInput = document.querySelector('#confirmPassword');

    if (togglePassword) {
        togglePassword.addEventListener('click', function () {
            // Cambia el tipo del input
            const type = passwordInput.getAttribute('type') === 'password' ? 'text' : 'password';
            passwordInput.setAttribute('type', type);
            // Cambia el ícono
            this.classList.toggle('bi-eye-slash-fill');
            this.classList.toggle('bi-eye-fill');
        });
    }

    if (toggleConfirmPassword) {
        toggleConfirmPassword.addEventListener('click', function () {
            // Cambia el tipo del input
            const type = confirmPasswordInput.getAttribute('type') === 'password' ? 'text' : 'password';
            confirmPasswordInput.setAttribute('type', type);
            // Cambia el ícono
            this.classList.toggle('bi-eye-slash-fill');
            this.classList.toggle('bi-eye-fill');
        });
    }
    
    // --- MANEJO DE MODALES Y REGISTRO ---
    const registroModalElement = document.getElementById('registroModal');
    const registroExitosoModalElement = document.getElementById('registroExitosoModal');
    let registroModalInstance;
    let registroExitosoModalInstance;
    let registrationWasSuccessful = false; 

    if (registroModalElement) {
        registroModalInstance = new bootstrap.Modal(registroModalElement);

        registroModalElement.addEventListener('hidden.bs.modal', () => {
            if (registrationWasSuccessful) {
                if (registroExitosoModalInstance) {
                    registroExitosoModalInstance.show(); 
                }
                registrationWasSuccessful = false; 
            }
        });
    }

    if (registroExitosoModalElement) {
        registroExitosoModalInstance = new bootstrap.Modal(registroExitosoModalElement);
    }
    
    const urlParamsForModal = new URLSearchParams(window.location.search);
    if (urlParamsForModal.get('modal') === 'registro') {
        if (registroModalInstance) {
            registroModalInstance.show();
        }
    }

    const planButtons = document.querySelectorAll('#pricing .plan-button-select');
    planButtons.forEach(button => {
        button.addEventListener('click', () => {
            const planId = button.getAttribute('data-plan-id');
            localStorage.setItem('selectedPlanGlobal', planId);
            if (registroModalInstance) registroModalInstance.show();
        });
    });

    // --- LÓGICA DE REGISTRO DE CUENTA NUEVA (CORREGIDA) ---
     const registroForm = document.getElementById('registroForm');
    if (registroForm) {
        let registrationInFlight = false;
        const retryAfterByEmail = new Map();
        registroForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (registrationInFlight) return;
            const alertElement = document.getElementById('registroFormAlert');
            
            // 1. OBTENER Y VALIDAR DATOS DEL FORMULARIO (VALIDACIÓN FRONT-END)
            const hotelName = document.getElementById('hotelName').value.trim();
            const adminName = document.getElementById('adminName').value.trim();
            const email = document.getElementById('registroEmail').value.trim().toLowerCase();
            const password = document.getElementById('registroPassword').value;
            const confirmPasswordValue = document.getElementById('confirmPassword').value;

            if (!hotelName || !adminName || !email || !password || !confirmPasswordValue) {
                showAlert(alertElement, 'Todos los campos con * son obligatorios.', 'warning');
                return;
            }
            if (hotelName.length > 160 || adminName.length > 160) {
                showAlert(alertElement, 'El nombre del hotel y del administrador deben tener máximo 160 caracteres.', 'warning');
                return;
            }
            const remaining = Math.ceil(((retryAfterByEmail.get(email) || 0) - Date.now()) / 1000);
            if (remaining > 0) {
                showAlert(alertElement, 'Revisa tu correo. Puedes volver a solicitar la confirmación en ' + remaining + ' segundos.', 'info');
                return;
            }
            if (!isValidEmail(email)) {
                showAlert(alertElement, 'Por favor, introduce una dirección de correo válida.', 'warning');
                return;
            }
            if (password.length < 8) {
                showAlert(alertElement, 'La contrase\u00F1a debe tener al menos 8 caracteres.', 'warning');
                return;
            }
            if (password !== confirmPasswordValue) {
                showAlert(alertElement, 'Las contraseñas no coinciden.', 'warning');
                return;
            }
         

            // Si todas las validaciones pasan, mostramos un mensaje de "procesando"
            showAlert(alertElement, 'Creando tu cuenta, por favor espera...', 'info');
            const submitButton = registroForm.querySelector('button[type="submit"]');
            registrationInFlight = true;
            submitButton.disabled = true;
            submitButton.innerHTML = 'Procesando...';

            try {
                // Supabase provisions the new hotel, profile and role atomically in a private database trigger.
                // Email confirmation is still required; do not write tenant tables without a session.
                const idDeReferido = localStorage.getItem('referido_id');
                const { data: authData, error: authError } = await supabase.auth.signUp({
                    email,
                    password,
                    options: {
                        data: {
                            full_name: adminName,
                            hotel_name: hotelName,
                            hotel_signup_v1: true,
                            referrer_id: idDeReferido || null
                        }
                    }
                });
                if (authError) throw authError;
                if (!authData?.user) throw new Error('signup_missing_user');
                // Supabase can deliberately return an obfuscated user for an existing address.
                if (Array.isArray(authData.user.identities) && authData.user.identities.length === 0) {
                    showAlert(alertElement, 'Si ya tienes una cuenta, revisa tu correo de confirmación o <a href="/login.html" class="font-bold underline">inicia sesión</a>.', 'info');
                    return;
                }
                
                // 3. ÉXITO
                localStorage.removeItem('referido_id');
                registroForm.reset();
                alertElement.classList.add('d-none');
                
                try {
                    window.dataLayer = window.dataLayer || [];
                    window.dataLayer.push({ 'event': 'crear_cuenta' });
                    trackLandingEvent('account_created_from_landing', { hotel_name: hotelName, email });
                } catch {
                    console.warn('No se pudo registrar el evento comercial.');
                }
                
                registrationWasSuccessful = true;
                if (registroModalInstance) registroModalInstance.hide();    

            } catch (error) {
                // Log only diagnostic codes, never credentials or personal data.
                console.error('No fue posible completar el registro.', error?.code || error?.status || 'unknown');
                const message = String(error?.message || '').toLowerCase();
                const code = error?.code;
                let userMessage = 'No pudimos completar el registro. Inténtalo de nuevo más tarde o contacta a soporte.';
                let alertType = 'danger';
                if (error?.status === 429 || code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit') {
                    const match = message.match(/(\d+)\s*seconds?/);
                    const seconds = match ? Math.max(1, Number(match[1])) : 60;
                    retryAfterByEmail.set(email, Date.now() + seconds * 1000);
                    userMessage = 'Por seguridad debes esperar ' + seconds + ' segundos antes de volver a intentarlo. Si ya solicitaste el registro, revisa tu correo y la carpeta de correo no deseado.';
                    alertType = 'info';
                } else if (code === 'user_already_exists' || message.includes('user already registered')) {
                    userMessage = 'Si ya tienes una cuenta, confirma tu correo o <a href="/login.html" class="font-bold underline">inicia sesión</a>.';
                    alertType = 'info';
                } else if (code === 'weak_password' || message.includes('password should be at least')) {
                    userMessage = 'Usa una contraseña segura de al menos 8 caracteres.';
                } else if (message.includes('database error saving new user') || code === 'unexpected_failure') {
                    userMessage = 'No se pudo crear la cuenta. Si ya solicitaste el registro, revisa tu correo. Si el problema continúa, contacta a soporte.';
                }
                showAlert(alertElement, userMessage, alertType);

            } finally {
                // Reactivamos el botón sin importar si hubo éxito o error
                registrationInFlight = false;
                submitButton.disabled = false;
                submitButton.innerHTML = '¡Crear mi Cuenta y Empezar Prueba GRATIS!';
            }
        });
    }

    // Listener para el botón "Entendido" del modal de éxito (CORREGIDO)
    const okButton = document.getElementById('btn-ok-registro-exitoso');
    if (okButton) {
        okButton.addEventListener('click', () => {
            // La etiqueta ya se envió. Simplemente redirigimos al usuario.
            window.location.href = '/login.html';
        });
    }
});
