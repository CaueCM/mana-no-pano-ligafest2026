/* ---------- Login com Google + sincronização (Firebase) ----------
   Projeto Firebase "mana-no-pano" (conta contato@mananopano.com). Sem login, o app funciona só com o navegador (localStorage).
   Os dados de cada usuário ficam em users/{uid} no Firestore, como um JSON. */

// Nos domínios servidos pelo Firebase Hosting o login roda no próprio domínio do site
// (sem cookies de terceiros, que o Safari/iOS bloqueia). Fora deles, usa o domínio padrão.
const HOSTED = ['sideboard.mananopano.com', 'mana-no-pano.web.app', 'mana-no-pano.firebaseapp.com'];
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAKWeZg_fa9nukak0GpZlaA_IYU96ebTK0',
  authDomain: HOSTED.includes(location.hostname) ? location.hostname : 'mana-no-pano.firebaseapp.com',
  projectId: 'mana-no-pano',
  storageBucket: 'mana-no-pano.firebasestorage.app',
  messagingSenderId: '42076017399',
  appId: '1:42076017399:web:ff1e2f1dbc2d9c504779f2',
  measurementId: 'G-622FYVNXWD',
};
// App Check (reCAPTCHA Enterprise): o banco só aceita chamadas vindas dos domínios oficiais do site
const RECAPTCHA_SITE_KEY = '6LfwpCAuAAAAAGzcV_JkGycNBYWBoC27ZbWEFmAO';

const V = '10.12.2';
const { initializeApp } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`);
const { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, reauthenticateWithPopup,
  deleteUser, signOut, onAuthStateChanged } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`);
const { getFirestore, doc, getDoc, setDoc, deleteDoc } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`);

const app = initializeApp(FIREBASE_CONFIG);
if (RECAPTCHA_SITE_KEY && HOSTED.includes(location.hostname)) {
  const { initializeAppCheck, ReCaptchaEnterpriseProvider } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-app-check.js`);
  initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY), isTokenAutoRefreshEnabled: true });
}
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

let user = null, timer = null, syncMsg = '', syncErr = false, loginClicked = false;
window.cloudUserEmail = () => (user && user.email) || '';
const ref = () => doc(db, 'users', user.uid);
const G_ICON = '<svg viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.9 6.2C12.4 13.7 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.1 5.3-4.6 7l7.1 5.5c4.2-3.9 7.2-9.6 7.2-17z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.2C1 16.5 0 20.1 0 24s1 7.5 2.6 10.8l7.9-6.2z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.1-5.5c-2.2 1.5-5 2.3-8.8 2.3-6.3 0-11.6-4.2-13.5-10l-7.9 6.2C6.6 42.6 14.6 48 24 48z"/></svg>';

function renderAuth() {
  const el = $('auth');
  el.classList.remove('hidden');
  $('stamp').classList.add('hidden');
  $('delete-wrap').classList.toggle('hidden', !user);
  if (!user) {
    el.innerHTML = `<button class="google" data-act="login">${G_ICON} Entrar com Google</button>`;
    $('storage-hint').textContent = 'Sem login, os decks ficam só neste navegador. Entre com Google pra acessar de qualquer aparelho.';
    return;
  }
  const first = (user.displayName || user.email || '').split(' ')[0];
  el.innerHTML = `${user.photoURL ? `<img src="${esc(user.photoURL)}" alt="" referrerpolicy="no-referrer">` : ''}
    <div class="who"><div class="uname">${esc(first)}</div><div class="sync ${syncErr ? 'err' : ''}">${esc(syncMsg)}</div></div>
    <button class="ghost" data-act="logout">Sair</button>`;
  $('storage-hint').textContent = `Sincronizado com a conta ${user.email}. Seus decks aparecem em qualquer aparelho em que você entrar.`;
}
const setSync = (msg, err = false) => { syncMsg = msg; syncErr = err; renderAuth(); };

async function push() {
  clearTimeout(timer); timer = null;
  if (!user) return;
  try {
    await setDoc(ref(), { data: JSON.stringify(state), updatedAt: state.updatedAt || Date.now() });
    setSync('☁ salvo');
  } catch (e) {
    console.error(e);
    setSync(navigator.onLine ? 'erro ao salvar' : 'offline — salvo no aparelho', true);
  }
}
window.cloudSave = () => {
  if (!user) return;
  state.owner = user.uid;
  setSync('salvando…');
  clearTimeout(timer);
  timer = setTimeout(push, 800);
};

// Junta o que veio da nuvem com o que está no aparelho
async function pull(firstLoad) {
  try {
    const snap = await getDoc(ref());
    const remote = snap.exists() ? migrate(JSON.parse(snap.data().data)) : null;
    const local = state;
    let next, needsPush = false;
    if (!remote) {
      next = local; needsPush = true;                       // primeira vez: sobe o que já tem aqui
    } else if (local.owner === user.uid) {
      if ((local.updatedAt || 0) > (remote.updatedAt || 0)) { next = local; needsPush = true; } // editou offline
      else next = remote;
    } else if (firstLoad && !local.owner && local.decks.length) {
      const ids = new Set(remote.decks.map(d => d.id));     // decks feitos sem login entram na conta
      next = { ...remote, decks: [...remote.decks, ...local.decks.filter(d => !ids.has(d.id))] };
      needsPush = next.decks.length !== remote.decks.length;
    } else {
      next = remote;
    }
    next.owner = user.uid;
    if (next !== state) { state = next; refreshAll(); }
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
    if (needsPush) await push(); else setSync('☁ salvo');
  } catch (e) {
    console.error(e);
    setSync('erro ao carregar', true);
  }
}

function clearDevice() {
  state = { decks: [] };
  try { localStorage.removeItem(KEY); } catch (e) {}
  currentId = null;
  renderLibrary(); show('library');
}

const loginError = e => {
  if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') alert('Não consegui entrar: ' + e.message);
};
window.cloudLogin = async () => {
  loginClicked = true;
  try { sessionStorage.setItem('sb.login', '1'); } catch (e) {} // sobrevive ao redirect
  try { await signInWithPopup(auth, provider); }
  catch (e) {
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') signInWithRedirect(auth, provider);
    else loginError(e);
  }
};
getRedirectResult(auth).catch(loginError);

window.cloudLogout = async () => {
  track('logout');
  if (timer) await push();
  await signOut(auth);
  clearDevice(); // não deixa os decks da conta no aparelho depois de sair
};

window.cloudDeleteAccount = async () => {
  if (!user) return;
  if (!confirm(`Excluir a conta ${user.email} e todos os decks salvos na nuvem? Isso não pode ser desfeito.`)) return;
  clearTimeout(timer); timer = null;
  try {
    await deleteDoc(ref());
    try { await deleteUser(user); }
    catch (e) {
      if (e.code !== 'auth/requires-recent-login') throw e;
      await reauthenticateWithPopup(user, provider); // o Google exige um login recente pra excluir a conta
      await deleteUser(auth.currentUser);
    }
    track('account_delete');
    clearDevice();
    alert('Conta e dados excluídos.');
  } catch (e) {
    console.error(e);
    alert('Não consegui excluir tudo: ' + e.message + '\nTente de novo ou escreva para contato@mananopano.com.');
  }
};

onAuthStateChanged(auth, async u => {
  user = u;
  let viaRedirect = false;
  try { viaRedirect = sessionStorage.getItem('sb.login') === '1'; sessionStorage.removeItem('sb.login'); } catch (e) {}
  if (u && (loginClicked || viaRedirect)) {
    // conta criada agora (primeiro login) = sign_up; senão, login
    const created = Date.parse(u.metadata.creationTime), last = Date.parse(u.metadata.lastSignInTime);
    track(Math.abs(last - created) < 10000 ? 'sign_up' : 'login', { method: 'google' });
  }
  loginClicked = false;
  setUserProps({ logged_in: u ? 'yes' : 'no' });
  if (u) { setSync('carregando…'); await pull(true); }
  renderAuth();
});

// Voltou pra aba (ex.: editou no celular e abriu no computador): busca a versão mais nova
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && user && !timer) pull(false);
});
window.addEventListener('beforeunload', () => { if (timer) push(); });

/* ---------- Métricas (Google Analytics via Firebase) — só com consentimento ---------- */
let gaReady = null, pendingProps = {};
function setUserProps(p) { Object.assign(pendingProps, p); if (window.gaSetProps) window.gaSetProps(pendingProps); }
async function startAnalytics() {
  if (!FIREBASE_CONFIG.measurementId || !HOSTED.includes(location.hostname)) return;
  window['ga-disable-' + FIREBASE_CONFIG.measurementId] = false;
  gaReady = gaReady || (async () => {
    const { initializeAnalytics, logEvent, setUserProperties } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-analytics.js`);
    const ga = initializeAnalytics(app, { config: { send_page_view: false } });
    return { track: (n, p) => logEvent(ga, n, p), props: p => setUserProperties(ga, p) };
  })().catch(e => { console.error(e); gaReady = null; });
  const fns = await gaReady;
  if (!fns || getConsent() !== 'yes') return;
  window.gaTrack = fns.track;
  window.gaSetProps = fns.props;
  fns.props(pendingProps);
  for (const [n, p] of window.__tq.splice(0)) fns.track(n, p);
}
function stopAnalytics() {
  if (FIREBASE_CONFIG.measurementId) window['ga-disable-' + FIREBASE_CONFIG.measurementId] = true;
  window.gaTrack = () => {};
  window.gaSetProps = null;
  window.__tq.length = 0;
}
window.addEventListener('sb-consent', e => e.detail === 'yes' ? startAnalytics() : stopAnalytics());
if (getConsent() === 'yes') startAnalytics(); else if (getConsent() === 'no') stopAnalytics();
