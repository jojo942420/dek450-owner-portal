import { api } from "./api.js";
import { mountOwner } from './owner.js';
import { mountAssistantAdmin } from './assistant-admin.js';


const login = document.getElementById('login') ;
const form = document.getElementById('login-form')                   ;
const button = document.getElementById('login-button')                     ;
const password = document.getElementById('owner-password')                    ;
const message = document.getElementById('owner-gate-status') ;
const app = document.getElementById('app') ;
const key = 'dek450_owner_session';

let token = '';
let cleanupAssistant;
try { token = sessionStorage.getItem(key) || ''; } catch {}

function saveToken(value        ) {
  token = value;
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {}
}

const requestOptions = () => ({ headers: { Authorization: 'Bearer ' + token } });
function failureStatus(error         )                     {
  if (!error || typeof error !== 'object') return;
  const candidate = error                                                                            ;
  return candidate.response?.status ?? candidate.statusCode ?? candidate.status;
}

function showLogin(status = '') {
  cleanupAssistant?.();
  app.replaceChildren();
  app.hidden = true;
  login.hidden = false;
  message.textContent = status;
}

async function openDashboard() {
  const { data } = await api.get('/api/owner/dashboard', requestOptions());
  if (!data || typeof data.markup !== 'string' || !Array.isArray(data.items)) throw new Error('Unexpected dashboard response');
  const parsed = new DOMParser().parseFromString(data.markup, 'text/html');
  app.replaceChildren(...parsed.body.childNodes);
  mountOwner(data);
  cleanupAssistant?.();
  cleanupAssistant = mountAssistantAdmin({ api, requestOptions, items: data.items });
  document.getElementById('sign-out')?.addEventListener('click', async () => {
    try {
      await api.delete('/api/owner/session', requestOptions());
      saveToken('');
      showLogin('You are signed out.');
      (form.elements.namedItem('email')                    )?.focus();
    } catch {
      const status = document.getElementById('owner-status');
      if (status) status.textContent = 'Sign-out could not be confirmed. Try again.';
    }
  });
  login.hidden = true;
  app.hidden = false;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const data = new FormData(form);
  button.disabled = true;
  message.textContent = 'Signing in…';
  try {
    const result = await api.post('/api/owner/session', { email: data.get('email'), password: data.get('password') });
    if (typeof result.data?.token !== 'string') throw new Error('Sign-in did not complete');
    saveToken(result.data.token);
    password.value = '';
    await openDashboard();
  } catch (error) {
    const status = failureStatus(error);
    if (status === 401) saveToken('');
    message.textContent = status === 401 ? 'Email or password is incorrect.'
      : status === 429 ? 'Too many attempts. Try again in 15 minutes.'
      : 'The dashboard is temporarily unavailable. Try again shortly.';
  } finally {
    button.disabled = false;
  }
});

if (token) {
  button.disabled = true;
  openDashboard().catch(error => {
    if (failureStatus(error) === 401) saveToken('');
    showLogin(failureStatus(error) === 401 ? 'Sign in again to continue.' : 'The dashboard is temporarily unavailable.');
  }).finally(() => { button.disabled = false; });
} else {
  button.disabled = false;
}
