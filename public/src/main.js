import { api } from "./api.js";
import { mountManagement } from './management.js?v=retail-ops-1';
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
let closeManagement;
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
  closeManagement?.();
  cleanupAssistant?.();
  app.replaceChildren();
  app.hidden = true;
  login.hidden = false;
  message.textContent = status;
}

async function openDashboard() {
  const read = async () => (await api.get('/api/management', requestOptions())).data;
  const initial = await read();
  if (!initial?.me) throw new Error('Unexpected workspace response');
  closeManagement?.();
  closeManagement = mountManagement({
    root: app,
    initial,
    read,
    save: async change => (await api.post('/api/management', change, requestOptions())).data,
    onExpired: text => { saveToken(''); showLogin(text); },
    onSignOut: async () => {
      try { await api.delete('/api/owner/session', requestOptions()); }
      catch { message.textContent = 'Local sign-out completed. The server session could not be ended.'; }
      const notice = message.textContent.includes('server session') ? message.textContent : 'You are signed out.';
      saveToken('');
      showLogin(notice);
      form.elements.namedItem('email')?.focus();
    },
    switchBranch: async () => {
      try { await api.delete('/api/owner/session', requestOptions()); } catch {}
      saveToken(''); showLogin('Select your other assigned branch and sign in.');
      form.elements.namedItem('branch').focus();
    },
    loadTools: async target => {
      const { data } = await api.get('/api/owner/dashboard', requestOptions());
      const parsed = new DOMParser().parseFromString(data.markup, 'text/html');
      const dashboard = parsed.querySelector('#dashboard');
      if (!dashboard) throw new Error('Storefront tools unavailable');
      dashboard.querySelector('.owner-hero')?.remove();
      target.replaceChildren(dashboard);
      mountOwner(data);
      cleanupAssistant?.();
      cleanupAssistant = mountAssistantAdmin({ api, requestOptions, items: data.items });
    },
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
    const result = await api.post('/api/owner/session', { email: data.get('email'), password: data.get('password'), branch: data.get('branch'), code: data.get('code') });
    if (typeof result.data?.token !== 'string') throw new Error('Sign-in did not complete');
    saveToken(result.data.token);
    password.value = '';
    form.elements.namedItem('code').value = '';
    await openDashboard();
  } catch (error) {
    const status = failureStatus(error);
    if (status === 401) saveToken('');
    message.textContent = status === 401 ? 'Sign-in details are incorrect. Check your workspace, password, and authenticator code.'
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
