import { api } from "./api.js";
import { mountOwner } from './owner.js';
import { mountAssistantAdmin } from './assistant-admin.js?v=workspace-type-1';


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

function styleDashboardActions() {
  for (const [selector, variant] of [
    ['#sign-out, a[href*="/commits/main/shop/availability.json"]', 'tertiary'],
    ['#pilot-preview, #copy, .owner-shop-link, a[href*="/edit/main/shop/availability.json"]', 'secondary'],
    ['#prepare', 'primary']
  ]) {
    for (const control of app.querySelectorAll(selector)) control.dataset.button = variant;
  }
}

function arrangeDashboard() {
  const main = app.querySelector('#dashboard');
  const nav = main?.querySelector('.owner-jumps');
  if (!nav) return;
  const layout = document.createElement('div');
  const content = document.createElement('div');
  layout.className = 'owner-layout';
  content.className = 'owner-workspace';
  for (const section of Array.from(main.children)) {
    if (section !== nav) content.append(section);
  }
  layout.append(nav, content);
  main.append(layout);
}

function syncSection() {
  for (const link of app.querySelectorAll('.owner-jumps a')) {
    if (link.hash === location.hash) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
window.addEventListener('hashchange', syncSection);

async function openDashboard() {
  const { data } = await api.get('/api/owner/dashboard', requestOptions());
  if (!data || typeof data.markup !== 'string' || !Array.isArray(data.items)) throw new Error('Unexpected dashboard response');
  const parsed = new DOMParser().parseFromString(data.markup, 'text/html');
  app.replaceChildren(...parsed.body.childNodes);
  styleDashboardActions();
  mountOwner(data);
  cleanupAssistant?.();
  cleanupAssistant = mountAssistantAdmin({ api, requestOptions, items: data.items });
  arrangeDashboard();
  syncSection();
  const signOut = document.getElementById('sign-out');
  signOut?.addEventListener('click', async () => {
    if (signOut.disabled) return;
    signOut.disabled = true;
    signOut.setAttribute('aria-busy', 'true');
    try {
      await api.delete('/api/owner/session', requestOptions());
      saveToken('');
      showLogin('You are signed out.');
      (form.elements.namedItem('email')                    )?.focus();
    } catch {
      const status = document.getElementById('owner-status');
      if (status) status.textContent = 'Sign-out could not be confirmed. Try again.';
    } finally {
      signOut.removeAttribute('aria-busy');
      signOut.disabled = false;
    }
  });
  login.hidden = true;
  app.hidden = false;
  const section = document.getElementById(location.hash.slice(1));
  const target = section && app.contains(section) ? section : null;
  const heading = target?.querySelector('h1, h2') || app.querySelector('h1');
  if (heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: Boolean(target) });
  }
  target?.scrollIntoView();
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled) return;
  const data = new FormData(form);
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = 'Signing in…';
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
    button.removeAttribute('aria-busy');
    button.textContent = 'Sign in';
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
