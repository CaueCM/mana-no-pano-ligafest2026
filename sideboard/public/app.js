const KEY = 'sidebuilder.v1';
let state = load();
let currentId = null;
let openMuId = null;
let formMode = null; // 'new' | 'edit'
let selected = [];   // arquétipos escolhidos pro próximo side
let showAllMeta = false;
const META_TOP = 20;

// Meta por formato vem de meta.js (FORMATS). Cada deck guarda o próprio formato.
const fmtOf = d => FORMATS.find(f => f.id === (d && d.format)) || FORMATS.find(f => f.id === 'pauper');
const metaOf = d => fmtOf(d).list;
const metaPct = (name, d = deck()) => (metaOf(d).find(m => m.name.toLowerCase() === name.toLowerCase()) || {}).pct;

// Tracking: os eventos vão pro Google Analytics (cloud.js) só depois do consentimento; até lá ficam na fila
window.__tq = window.__tq || [];
function track(name, params = {}) {
  if (window.gaTrack) window.gaTrack(name, params);
  else if (window.__tq.length < 50) window.__tq.push([name, params]);
}
const label = mu => mu.opps.length ? 'vs. ' + mu.opps.join(' / ') : 'Sem adversário';

// Versões antigas guardavam um único "name" por partida
function migrate(s) {
  for (const d of s.decks) d.format = d.format || 'pauper'; // decks antigos eram todos de Pauper
  for (const d of s.decks) for (const mu of d.matchups) {
    if (!Array.isArray(mu.opps)) mu.opps = mu.name ? [mu.name.replace(/^vs\.?\s*/i, '')] : [];
    delete mu.name;
  }
  return s;
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && Array.isArray(s.decks)) return migrate(s);
  } catch (e) {}
  return { decks: [] };
}
function save() {
  state.updatedAt = Date.now();
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
  if (window.cloudSave) window.cloudSave();
}

// Redesenha a tela atual depois que os dados chegam da nuvem (sem perder a posição)
function refreshAll() {
  if (!$('v-deck').classList.contains('hidden')) {
    const d = deck();
    if (!d) { renderLibrary(); show('library'); return; }
    $('d-name').value = d.name;
    $('d-date').value = d.date;
    $('d-format').innerHTML = fmtOptions(d.format);
    renderDeckList();
    renderMatchups();
  } else if ($('v-form').classList.contains('hidden')) {
    renderLibrary();
  }
}
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD local
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = d => d ? d.split('-').reverse().join('/') : '';
const $ = id => document.getElementById(id);
const deck = () => state.decks.find(d => d.id === currentId);
const total = arr => arr.reduce((n, c) => n + c.qty, 0);
const sumObj = o => Object.values(o).reduce((n, v) => n + v, 0);

/* ---------- Parser de lista ---------- */
function parseList(text) {
  const SIDE_MARK = /^\s*(\/\/\s*)?(sideboard|side ?board|side|sb)\s*:?\s*(\(\d+\))?\s*:?\s*$/i;
  const MAIN_MARK = /^\s*(\/\/\s*)?(deck|main ?deck|main ?board|main)\s*:?\s*(\(\d+\))?\s*:?\s*$/i;
  const COMP_MARK = /^\s*(\/\/\s*)?companion\s*:?\s*$/i;
  const CARD = /^\s*(\d+)\s*x?\s+(.+?)\s*$/i;
  const entries = [];
  let zone = null, block = 0, sawCard = false, marker = false;

  for (const raw of text.replace(/\r/g, '').split('\n')) {
    let line = raw.trim();
    if (!line) { if (sawCard) { block++; sawCard = false; } continue; }
    if (SIDE_MARK.test(line) || COMP_MARK.test(line)) { zone = 'side'; marker = true; continue; }
    if (MAIN_MARK.test(line)) { zone = 'main'; continue; }
    let lineZone = zone;
    if (/^SB:\s*/i.test(line)) { line = line.replace(/^SB:\s*/i, ''); lineZone = 'side'; marker = true; }
    const m = line.match(CARD);
    if (!m) continue;
    let name = m[2]
      .replace(/\s+\*[A-Z]+\*\s*$/i, '')               // *F* (foil)
      .replace(/\s+\([A-Za-z0-9]{2,6}\)(\s+\S+)?\s*$/, '') // (SET) 123
      .replace(/\s+\[[^\]]*\]\s*$/, '')                // [SET]
      .replace(/\s+#.*$/, '')
      .trim();
    if (!name) continue;
    entries.push({ qty: parseInt(m[1], 10), name, zone: lineZone, block });
    sawCard = true;
  }

  // Sem marcador explícito: último bloco (após linha em branco) com até 15 cartas vira side
  if (!marker) {
    const blocks = [...new Set(entries.map(e => e.block))];
    if (blocks.length > 1) {
      const last = blocks[blocks.length - 1];
      const lastTotal = entries.filter(e => e.block === last).reduce((n, e) => n + e.qty, 0);
      const restTotal = entries.filter(e => e.block !== last).reduce((n, e) => n + e.qty, 0);
      if (lastTotal <= 15 && restTotal >= 30) entries.forEach(e => { if (e.block === last) e.zone = 'side'; });
    }
  }

  const merge = list => {
    const map = new Map();
    for (const e of list) {
      const k = e.name.toLowerCase();
      if (map.has(k)) map.get(k).qty += e.qty;
      else map.set(k, { qty: e.qty, name: e.name });
    }
    return [...map.values()];
  };
  return {
    main: merge(entries.filter(e => e.zone !== 'side')),
    side: merge(entries.filter(e => e.zone === 'side')),
  };
}

function listToText(d) {
  return d.main.map(c => `${c.qty} ${c.name}`).join('\n') +
    (d.side.length ? '\n\nSideboard\n' + d.side.map(c => `${c.qty} ${c.name}`).join('\n') : '');
}

/* ---------- Navegação ---------- */
const VIEW_TITLES = { library: 'Meus decks', form: 'Lista do deck', deck: 'Deck e sides' };
function show(view) {
  for (const v of ['library', 'form', 'deck']) $('v-' + v).classList.toggle('hidden', v !== view);
  window.scrollTo(0, 0);
  track('page_view', { page_title: VIEW_TITLES[view], page_location: location.origin + '/' + (view === 'library' ? '' : '#' + view) });
}

/* ---------- Biblioteca ---------- */
function renderLibrary() {
  const decks = [...state.decks].sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.createdAt - a.createdAt);
  $('deck-list').innerHTML = decks.length ? decks.map(d => {
    const done = d.matchups.filter(m => m.done).length;
    const rev = d.matchups.filter(needsReview).length;
    return `<div class="card deckitem">
      <div class="info">
        <div class="name">${esc(d.name || 'Sem nome')}</div>
        <div class="meta">${esc(fmtOf(d).id === 'other' ? 'Outro formato' : fmtOf(d).name)} · ${fmtDate(d.date)} · ${total(d.main)} + ${total(d.side)} cartas · ${d.matchups.length} partida${d.matchups.length === 1 ? '' : 's'}${d.matchups.length ? ` (${done} confirmada${done === 1 ? '' : 's'})` : ''}${rev ? ` · <span class="warn-txt">⚠ ${rev} pra revisar</span>` : ''}</div>
      </div>
      <button class="primary" data-act="open" data-id="${d.id}">Abrir</button>
      <button data-act="dup" data-id="${d.id}">Duplicar</button>
      <button class="danger ghost" data-act="del-deck" data-id="${d.id}">Excluir</button>
    </div>`;
  }).join('') : `<div class="card empty">Nenhum deck ainda. Clique em <b>+ Novo deck</b> e cole a lista.</div>`;
}

const fmtOptions = sel => FORMATS.map(f => `<option value="${f.id}" ${f.id === sel ? 'selected' : ''}>${esc(f.name)}</option>`).join('');
// Formato sugerido pra um deck novo: o do deck mais recente
const lastFormat = () => ([...state.decks].sort((a, b) => b.createdAt - a.createdAt)[0] || {}).format || 'pauper';

function openForm(mode) {
  formMode = mode;
  const d = mode === 'edit' ? deck() : null;
  $('form-title').textContent = d ? 'Editar lista' : 'Novo deck';
  $('f-name').value = d ? d.name : '';
  $('f-date').value = d ? d.date : today();
  $('f-format').innerHTML = fmtOptions(d ? d.format : lastFormat());
  $('f-list').value = d ? listToText(d) : '';
  $('f-link').value = ''; $('f-link-status').innerHTML = '';
  $('form-save').textContent = d ? 'Salvar nesta versão' : 'Salvar';
  $('form-save-copy').classList.toggle('hidden', !d);
  $('f-edit-hint').classList.toggle('hidden', !(d && d.matchups.length));
  updateFormPreview();
  show('form');
  (d ? $('f-list') : $('f-name')).focus();
}

function updateFormPreview() {
  const p = parseList($('f-list').value);
  const t = $('f-list').value.trim();
  let html = t
    ? `Reconhecido: <b>${total(p.main)}</b> no main (${p.main.length} cartas diferentes) · <b>${total(p.side)}</b> no side (${p.side.length} diferentes)`
    : '';
  const d = formMode === 'edit' ? deck() : null;
  if (d && t) {
    const ch = listChanges(d, p);
    const fmt = (arr, zone) => arr.map(e => `<span class="${e.now > e.old ? 'add' : 'rem'}">${e.now > e.old ? '+' : '−'}${Math.abs(e.now - e.old)} ${esc(e.name)} <small>(${zone})</small></span>`);
    const items = [...fmt(ch.main, 'main'), ...fmt(ch.side, 'side')];
    const affected = d.matchups.filter(mu => reviewReasons(mu, ch).length).length;
    html += items.length
      ? `<div class="diff">Mudanças: ${items.join(' ')}</div>` +
        (d.matchups.length ? `<div class="diff-note">${affected ? `⚠ ${affected} de ${d.matchups.length} side${d.matchups.length === 1 ? '' : 's'} ${affected === 1 ? 'vai ficar marcado' : 'vão ficar marcados'} pra revisar.` : 'Nenhum side salvo é afetado.'}</div>` : '')
      : '<div class="diff muted">Nenhuma carta mudou.</div>';
  }
  $('f-preview').innerHTML = html;
}

/* ---------- Mudança de lista → o que revisar nos sides ---------- */
function diffZone(oldArr, newArr) {
  const m = new Map();
  for (const c of oldArr) m.set(c.name.toLowerCase(), { name: c.name, old: c.qty, now: 0 });
  for (const c of newArr) {
    const k = c.name.toLowerCase(), e = m.get(k) || { name: c.name, old: 0, now: 0 };
    e.now = c.qty; e.name = c.name; m.set(k, e);
  }
  return [...m.values()].filter(e => e.old !== e.now);
}
const listChanges = (oldD, p) => ({ main: diffZone(oldD.main, p.main), side: diffZone(oldD.side, p.side) });
const qtyIn = (obj, name) => { const k = Object.keys(obj).find(n => n.toLowerCase() === name.toLowerCase()); return k ? obj[k] : 0; };

// Por que este side precisa de revisão depois da troca de lista
function reviewReasons(mu, ch) {
  const r = [];
  const zone = (arr, obj, verb, label) => {
    for (const e of arr) {
      const chosen = qtyIn(obj, e.name);
      if (chosen && e.now < chosen) r.push(e.now ? `${e.name}: ${verb} ${chosen}, agora o ${label} só tem ${e.now}` : `${e.name} saiu da lista (${verb} ${chosen})`);
      else if (e.now > e.old) r.push(`Nova no ${label}: ${e.now - e.old} ${e.name} — vale ${label === 'side' ? 'colocar' : 'tirar'} aqui?`);
    }
  };
  zone(ch.side, mu.ins, 'entrava', 'side');
  zone(ch.main, mu.outs, 'saía', 'main');
  return r;
}
const needsReview = mu => Array.isArray(mu.review) && mu.review.length > 0;

// Ajusta os nomes (maiúsculas) e as quantidades dos sides à lista nova e marca o que precisa de revisão
function applyListToMatchups(matchups, ch, d) {
  let flagged = 0;
  for (const mu of matchups) {
    const reasons = reviewReasons(mu, ch);
    const fix = (obj, arr) => {
      const out = {};
      for (const c of arr) { const v = Math.min(qtyIn(obj, c.name), c.qty); if (v) out[c.name] = v; }
      return out;
    };
    mu.ins = fix(mu.ins, d.side);
    mu.outs = fix(mu.outs, d.main);
    if (reasons.length) {
      mu.review = [...new Set([...(mu.review || []), ...reasons])];
      flagged++;
    }
  }
  return flagged;
}

function saveForm(asCopy) {
  const p = parseList($('f-list').value);
  if (!p.main.length) { alert('Não reconheci nenhuma carta. Use o formato "4 Nome da Carta" por linha.'); return; }
  let name = $('f-name').value.trim() || 'Deck sem nome';
  const date = $('f-date').value || today();
  const format = $('f-format').value;
  if (formMode === 'edit') {
    const d = deck();
    const ch = listChanges(d, p);
    const target = asCopy ? JSON.parse(JSON.stringify(d)) : d;
    if (asCopy) {
      if (name === d.name) name = `${d.name} (nova versão)`;
      Object.assign(target, { id: uid(), createdAt: Date.now() });
      target.matchups.forEach(m => m.id = uid());
      state.decks.push(target);
      currentId = target.id;
    }
    Object.assign(target, { name, date, format, main: p.main, side: p.side });
    const flagged = applyListToMatchups(target.matchups, ch, target);
    track('deck_list_edit', { mode: asCopy ? 'copy' : 'same', format, cards_changed: ch.main.length + ch.side.length, sides_flagged: flagged, sides_total: target.matchups.length });
  } else {
    const d = { id: uid(), name, date, format, createdAt: Date.now(), main: p.main, side: p.side, matchups: [] };
    state.decks.push(d);
    currentId = d.id;
    track('deck_create', { format, main_count: total(p.main), side_count: total(p.side), deck_number: state.decks.length });
  }
  save();
  openDeck(currentId);
}

function duplicateDeck(id) {
  const src = state.decks.find(d => d.id === id);
  const copy = JSON.parse(JSON.stringify(src));
  copy.id = uid();
  copy.date = today();
  copy.createdAt = Date.now();
  copy.matchups.forEach(m => m.id = uid());
  state.decks.push(copy);
  track('deck_duplicate', { format: copy.format, sides_total: copy.matchups.length });
  save();
  openDeck(copy.id);
}

/* ---------- Deck ---------- */
function openDeck(id) {
  currentId = id;
  openMuId = null;
  selected = [];
  const d = deck();
  $('d-name').value = d.name;
  $('d-date').value = d.date;
  $('d-format').innerHTML = fmtOptions(d.format);
  showAllMeta = false;
  renderDeckList();
  renderMatchups();
  show('deck');
}

function renderDeckList() {
  const d = deck();
  $('d-summary').textContent = `Ver lista — ${total(d.main)} main · ${total(d.side)} side`;
  const col = (title, arr) => `<div><h3>${title} (${total(arr)})</h3><ul>${arr.map(c => `<li><span class="q">${c.qty}</span>${esc(c.name)}</li>`).join('')}</ul></div>`;
  $('d-list').innerHTML = col('Main deck', d.main) + col('Sideboard', d.side);
}

// Quantidade válida (limitada ao que existe na lista atual)
function eff(mu, d) {
  const lim = (obj, arr) => {
    const out = {};
    for (const c of arr) { const v = Math.min(obj[c.name] || 0, c.qty); if (v) out[c.name] = v; }
    return out;
  };
  return { ins: lim(mu.ins, d.side), outs: lim(mu.outs, d.main) };
}
function orphans(mu, d) {
  return [...Object.keys(mu.ins).filter(n => !d.side.some(c => c.name === n)),
          ...Object.keys(mu.outs).filter(n => !d.main.some(c => c.name === n))];
}

function renderPicker() {
  const d = deck();
  const usedBy = name => d.matchups.find(m => m.opps.some(o => o.toLowerCase() === name.toLowerCase()));
  const isSel = name => selected.some(o => o.toLowerCase() === name.toLowerCase());
  const META = metaOf(d);
  const shown = showAllMeta ? META : META.slice(0, META_TOP);
  // seleções fora da lista visível (personalizadas ou do fim do meta) continuam aparecendo
  const extra = selected.filter(n => !shown.some(m => m.name.toLowerCase() === n.toLowerCase()));
  const chip = (name, pct) => {
    const u = usedBy(name);
    return `<button class="chip ${isSel(name) ? 'sel' : u ? 'used' : ''}" data-act="sel-meta" data-name="${esc(name)}"
      title="${u ? 'Já está em: ' + esc(label(u)) : ''}">${esc(name)}${pct != null ? `<span class="pct">${pct}%</span>` : ''}</button>`;
  };
  $('meta-chips').innerHTML = shown.map(m => chip(m.name, m.pct)).join('') + extra.map(n => chip(n, metaPct(n))).join('');
  $('toggle-all-meta').textContent = showAllMeta ? 'Mostrar só o top ' + META_TOP : `Mostrar todos (${META.length})`;
  const pct = selected.reduce((n, o) => n + (metaPct(o) || 0), 0);
  $('sel-summary').innerHTML = selected.length
    ? `<b>${selected.length}</b> selecionado${selected.length === 1 ? '' : 's'} · ${pct.toFixed(1)}% do meta — vira um side só`
    : '<span class="muted">Toque nos arquétipos que usam o mesmo side.</span>';
  $('add-mu').disabled = $('clear-sel').disabled = !selected.length;
  $('add-mu').textContent = selected.length > 1 ? `Criar side p/ ${selected.length} arquétipos` : 'Criar side';
  $('meta-dl').innerHTML = META.map(m => `<option value="${esc(m.name)}">`).join('');
  const f = fmtOf(d);
  $('meta-label').textContent = META.length
    ? `Escolha um ou mais arquétipos pra montar um side · meta ${f.name} (MTGGoldfish, ${META_UPDATED})`
    : 'Digite o nome dos arquétipos que você espera enfrentar';
  $('toggle-all-meta').classList.toggle('hidden', META.length <= META_TOP);
  // cobertura: % do meta com side confirmado e sem revisão pendente
  const covered = new Set(d.matchups.filter(m => m.done && !needsReview(m)).flatMap(m => m.opps.map(o => o.toLowerCase())));
  const cov = META.filter(m => covered.has(m.name.toLowerCase())).reduce((n, m) => n + m.pct, 0);
  $('coverage').textContent = META.length ? `Meta coberto: ${cov.toFixed(1)}%` : '';
}

function toggleSel(name) {
  name = name.trim();
  if (!name) return;
  const known = metaOf(deck()).find(m => m.name.toLowerCase() === name.toLowerCase());
  if (known) name = known.name;
  const i = selected.findIndex(o => o.toLowerCase() === name.toLowerCase());
  if (i >= 0) selected.splice(i, 1); else selected.push(name);
  renderPicker();
}

function renderMatchups() {
  const d = deck();
  renderPicker();
  const rev = d.matchups.filter(needsReview);
  $('review-banner').classList.toggle('hidden', !rev.length);
  if (rev.length) $('review-banner').innerHTML = `<span class="grow">⚠ A lista mudou: <b>${rev.length}</b> side${rev.length === 1 ? '' : 's'} precisa${rev.length === 1 ? '' : 'm'} de revisão (${rev.map(m => esc(label(m))).join(', ')}).</span>
    <button class="primary" data-act="next-review">Revisar ${rev.length > 1 ? 'próximo' : ''}</button>`;
  if (!d.matchups.length) {
    $('mu-list').innerHTML = `<div class="card empty">Escolha um ou mais arquétipos acima e clique em <b>Criar side</b>.</div>`;
    return;
  }
  $('mu-list').innerHTML = d.matchups.map((mu, idx) => {
    const e = eff(mu, d);
    const nin = sumObj(e.ins), nout = sumObj(e.outs);
    const open = mu.id === openMuId;
    const status = needsReview(mu) ? `<span class="badge warn">⚠ revisar</span>` : mu.done
      ? (nin !== nout ? `<span class="badge warn">✓ ${nin}≠${nout}</span>` : `<span class="badge ok">✓ salvo</span>`)
      : `<span class="badge draft">rascunho</span>`;
    let html = `<div class="card mu ${needsReview(mu) ? 'review' : ''}" id="mu-${mu.id}">
      <div class="mu-head" data-act="toggle-mu" data-id="${mu.id}">
        <span class="title">${esc(label(mu))}</span>
        <span class="delta"><span class="in">+${nin}</span> / <span class="out">−${nout}</span></span>
        ${status}
        <button class="icon ghost" data-act="mu-up" data-id="${mu.id}" ${idx === 0 ? 'disabled' : ''} title="Subir">↑</button>
        <button class="icon ghost" data-act="mu-down" data-id="${mu.id}" ${idx === d.matchups.length - 1 ? 'disabled' : ''} title="Descer">↓</button>
      </div>`;
    if (open) html += renderMuBody(mu, d, e, nin, nout);
    return html + '</div>';
  }).join('');
}

function renderMuBody(mu, d, e, nin, nout) {
  const rows = (arr, zone, chosen) => arr.map((c, i) => {
    const n = chosen[c.name] || 0;
    return `<div class="pickrow ${n ? 'on' : ''}">
      <span class="have">${c.qty}</span>
      <span class="nm" data-act="pick" data-zone="${zone}" data-i="${i}">${esc(c.name)}</span>
      <button data-act="unpick" data-zone="${zone}" data-i="${i}" ${n ? '' : 'disabled'}>${zone === 'side' ? '▼' : '▲'}</button>
      <span class="cnt">${n || ''}</span>
      <button class="go" data-act="pick" data-zone="${zone}" data-i="${i}" ${n >= c.qty ? 'disabled' : ''}>${zone === 'side' ? '▲' : '▼'}</button>
    </div>`;
  }).join('');
  const orph = orphans(mu, d);
  const others = d.matchups.filter(m => m.id !== mu.id);
  const balance = nin === nout
    ? `<span class="muted small">Entram ${nin}, saem ${nout} — fechado em ${total(d.main)} cartas.</span>`
    : `<span class="small" style="color:var(--gold)">Entram ${nin}, saem ${nout} — o main fica com ${total(d.main) - nout + nin} cartas.</span>`;
  return `<div class="mu-body">
    ${needsReview(mu) ? `<div class="reviewbox"><b>A lista do deck mudou — confira este side:</b><ul>${mu.review.map(r => `<li>${esc(r)}</li>`).join('')}</ul>
      <span class="small">Ajuste o que precisar e clique em <b>Confirmar side</b> pra marcar como revisado.</span></div>` : ''}
    <div class="row">
      <div class="grow"><label class="field">Adversários com este side</label>
        <div class="opps">${mu.opps.map((o, i) => `<span class="opp">${esc(o)}${metaPct(o, d) != null ? ` <span class="pct">${metaPct(o, d)}%</span>` : ''}<button data-act="rm-opp" data-id="${mu.id}" data-i="${i}" title="Remover">✕</button></span>`).join('')}
          <input type="text" list="meta-dl" data-field="add-opp" data-id="${mu.id}" placeholder="+ adicionar arquétipo"></div></div>
      ${others.length ? `<div><label class="field">Copiar side de</label>
        <select data-field="copy" data-id="${mu.id}" style="width:auto"><option value="">—</option>${others.map(o => `<option value="${o.id}">${esc(label(o))}</option>`).join('')}</select></div>` : ''}
    </div>
    <div class="pickcols">
      <div class="pick side">
        <h4><span>▲ Entram (sideboard)</span><span>+${nin}</span></h4>
        ${d.side.length ? rows(d.side, 'side', e.ins) : '<div class="small muted">Lista sem sideboard.</div>'}
      </div>
      <div class="pick main">
        <h4><span>▼ Saem (main deck)</span><span>−${nout}</span></h4>
        ${rows(d.main, 'main', e.outs)}
      </div>
    </div>
    ${orph.length ? `<div class="orphan">⚠ Cartas salvas nesta partida que não estão mais na lista: ${orph.map(esc).join(', ')}. <a href="#" data-act="clear-orphans" data-id="${mu.id}" style="color:inherit">Remover</a></div>` : ''}
    <div style="margin-top:12px"><label class="field">Notas (plano de jogo, o que observar)</label>
      <textarea rows="2" data-field="notes" data-id="${mu.id}" placeholder="ex.: ser agressivo, segurar Thraben Charm pro Guardian…">${esc(mu.notes || '')}</textarea></div>
    <div class="mu-foot">
      <button class="primary" data-act="confirm-mu" data-id="${mu.id}">✓ Confirmar side</button>
      <button data-act="reset-mu" data-id="${mu.id}">Limpar</button>
      <span class="grow">${balance}</span>
      <button class="danger ghost" data-act="del-mu" data-id="${mu.id}">Excluir</button>
    </div>
  </div>`;
}

function addMatchup() {
  const inp = $('mu-new');
  if (inp.value.trim()) { toggleSel(inp.value); inp.value = ''; }
  if (!selected.length) { inp.focus(); return; }
  const mu = { id: uid(), opps: [...selected], ins: {}, outs: {}, notes: '', done: false };
  const META = metaOf(deck());
  track('matchup_create', { format: deck().format, archetypes: mu.opps.length, archetype: mu.opps[0].slice(0, 100),
    custom: mu.opps.filter(o => !META.some(m => m.name === o)).length, meta_pct: +mu.opps.reduce((n, o) => n + (metaPct(o) || 0), 0).toFixed(1) });
  deck().matchups.push(mu);
  openMuId = mu.id;
  selected = [];
  save();
  renderMatchups();
  document.getElementById('mu-' + mu.id).scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const findMu = id => deck().matchups.find(m => m.id === id);
const openMu = () => findMu(openMuId);

/* ---------- Impressão ---------- */
function renderSheet() {
  const d = deck();
  const withList = $('p-list').checked, withDrafts = $('p-drafts').checked;
  const mus = d.matchups.filter(m => m.done || withDrafts);
  const listCol = (title, arr) => `<b>${title} (${total(arr)})</b>${arr.map(c => `<div>${c.qty} ${esc(c.name)}</div>`).join('')}`;
  const io = obj => {
    const ks = Object.keys(obj);
    return ks.length ? ks.map(k => `<div>${obj[k]} ${esc(k)}</div>`).join('') : '<div class="none">—</div>';
  };
  $('sheet').innerHTML = `
    <div class="shead">
      <img src="assets/logo-wordmark-dark.png" alt="Mana no Pano">
      <div>
        <h1>${esc(d.name)}</h1>
        <div class="sub">Mana no Pano · Guia de sideboard · ${fmtDate(d.date)} · ${mus.length} partida${mus.length === 1 ? '' : 's'}</div>
      </div>
    </div>
    ${withList ? `<div class="plist">${listCol('Main', d.main)}${listCol('Side', d.side)}</div>` : ''}
    <div class="mus">${mus.map(m => {
      const e = eff(m, d);
      return `<div class="pmu">
        <h3>${esc(label(m))}${needsReview(m) ? ' <span class="rv">revisar</span>' : !m.done ? ' <span class="rv">rascunho</span>' : ''}</h3>
        <div class="io">
          <div class="in"><div class="lbl">ENTRA +${sumObj(e.ins)}</div>${io(e.ins)}</div>
          <div class="out"><div class="lbl">SAI −${sumObj(e.outs)}</div>${io(e.outs)}</div>
        </div>
        ${m.notes ? `<div class="note">${esc(m.notes)}</div>` : ''}
      </div>`;
    }).join('') || '<p class="none">Nenhuma partida confirmada ainda. Marque “Incluir rascunhos” ou confirme alguma partida.</p>'}</div>`;
}

/* ---------- Eventos ---------- */
document.addEventListener('click', ev => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act, id = el.dataset.id;
  if (el.tagName === 'A') ev.preventDefault();

  switch (act) {
    case 'new-deck': openForm('new'); break;
    case 'form-save': saveForm(false); break;
    case 'form-save-copy': saveForm(true); break;
    case 'import-link': importLink(); break;
    case 'form-cancel': formMode === 'edit' ? openDeck(currentId) : (renderLibrary(), show('library')); break;
    case 'open': openDeck(id); break;
    case 'dup': duplicateDeck(id); break;
    case 'dup-current': duplicateDeck(currentId); break;
    case 'del-deck': {
      const d = state.decks.find(x => x.id === id);
      if (confirm(`Excluir "${d.name}" (${fmtDate(d.date)}) e todas as partidas?`)) {
        track('deck_delete', { format: d.format, sides_total: d.matchups.length });
        state.decks = state.decks.filter(x => x.id !== id); save(); renderLibrary();
      }
      break;
    }
    case 'go-library': renderLibrary(); show('library'); break;
    case 'edit-list': openForm('edit'); break;
    case 'add-mu': addMatchup(); break;
    case 'sel-meta': toggleSel(el.dataset.name); break;
    case 'clear-sel': selected = []; renderPicker(); break;
    case 'toggle-all-meta':
      showAllMeta = !showAllMeta; renderPicker();
      if (showAllMeta) track('meta_show_all', { format: deck().format });
      break;
    case 'next-review': {
      const mu = deck().matchups.find(needsReview);
      if (!mu) return;
      openMuId = mu.id; renderMatchups();
      $('mu-' + mu.id).scrollIntoView({ behavior: 'smooth', block: 'start' });
      break;
    }
    case 'rm-opp': {
      const mu = findMu(id);
      mu.opps.splice(+el.dataset.i, 1);
      save(); renderMatchups();
      break;
    }

    case 'toggle-mu':
      if (ev.target.closest('button')) return; // ↑ ↓ têm ação própria
      openMuId = openMuId === id ? null : id;
      renderMatchups();
      break;
    case 'mu-up': case 'mu-down': {
      const ms = deck().matchups, i = ms.findIndex(m => m.id === id), j = act === 'mu-up' ? i - 1 : i + 1;
      if (j < 0 || j >= ms.length) return;
      [ms[i], ms[j]] = [ms[j], ms[i]];
      save(); renderMatchups();
      break;
    }
    case 'pick': case 'unpick': {
      const mu = openMu(); if (!mu) return;
      const d = deck(), zone = el.dataset.zone, card = d[zone][+el.dataset.i];
      const obj = zone === 'side' ? mu.ins : mu.outs;
      const cur = Math.min(obj[card.name] || 0, card.qty);
      const next = act === 'pick' ? Math.min(cur + 1, card.qty) : Math.max(cur - 1, 0);
      if (next) obj[card.name] = next; else delete obj[card.name];
      mu.done = false;
      save(); renderMatchups();
      break;
    }
    case 'confirm-mu': {
      const mu = findMu(id), d = deck(), e = eff(mu, d);
      track('matchup_confirm', { format: d.format, archetypes: mu.opps.length, cards_in: sumObj(e.ins), cards_out: sumObj(e.outs),
        balanced: sumObj(e.ins) === sumObj(e.outs) ? 'yes' : 'no', was_review: needsReview(mu) ? 'yes' : 'no', has_notes: mu.notes ? 'yes' : 'no' });
      mu.done = true; delete mu.review; openMuId = null;
      save(); renderMatchups();
      break;
    }
    case 'reset-mu': {
      const mu = findMu(id);
      mu.ins = {}; mu.outs = {}; mu.done = false;
      save(); renderMatchups();
      break;
    }
    case 'clear-orphans': {
      const mu = findMu(id), d = deck();
      mu.ins = eff(mu, d).ins; mu.outs = eff(mu, d).outs;
      save(); renderMatchups();
      break;
    }
    case 'del-mu': {
      const mu = findMu(id);
      if (confirm(`Excluir o side "${label(mu)}"?`)) {
        track('matchup_delete', { format: deck().format });
        deck().matchups = deck().matchups.filter(m => m.id !== id); openMuId = null;
        save(); renderMatchups();
      }
      break;
    }

    case 'print': {
      const d = deck();
      renderSheet(); $('preview').classList.remove('hidden');
      track('print_preview', { format: d.format, sides_total: d.matchups.length, sides_done: d.matchups.filter(m => m.done).length });
      break;
    }
    case 'do-print':
      track('print', { format: deck().format, with_list: $('p-list').checked ? 'yes' : 'no', with_drafts: $('p-drafts').checked ? 'yes' : 'no' });
      window.print();
      break;
    case 'close-preview': $('preview').classList.add('hidden'); break;

    case 'export': {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `side-builder-backup-${today()}.json`;
      a.click();
      track('backup_export', { decks: state.decks.length });
      URL.revokeObjectURL(a.href);
      break;
    }
    case 'import': $('import-file').click(); break;
    case 'login': window.cloudLogin && window.cloudLogin(); break;
    case 'logout': window.cloudLogout && window.cloudLogout(); break;
    case 'delete-account': window.cloudDeleteAccount && window.cloudDeleteAccount(); break;
    case 'feedback-open': openFeedback(); break;
    case 'feedback-close': $('feedback').classList.add('hidden'); break;
    case 'feedback-send': sendFeedback(); break;
    case 'consent-yes': case 'consent-no': setConsent(act === 'consent-yes' ? 'yes' : 'no'); break;
    case 'consent-open': $('consent').classList.remove('hidden'); break;
  }
});

document.addEventListener('input', ev => {
  const t = ev.target;
  if (t.id === 'f-list') {
    // Colou um link de deck em vez da lista
    const v = t.value.trim();
    if (/^\S+$/.test(v) && /archidekt\.com\/decks\/\d+/i.test(v)) { $('f-link').value = v; t.value = ''; importLink(); }
    else if (/^\S+$/.test(v) && /moxfield\.com\/decks\//i.test(v)) { t.value = ''; linkStatus(MOXFIELD_HINT, true); }
    return updateFormPreview();
  }
  if (t.id === 'd-name') { deck().name = t.value; return save(); }
  if (t.id === 'd-date') { deck().date = t.value; return save(); }
  const f = t.dataset.field;
  if (f === 'notes') { findMu(t.dataset.id).notes = t.value; save(); }
});

document.addEventListener('change', ev => {
  const t = ev.target;
  if (t.dataset.field === 'copy' && t.value) {
    const mu = findMu(t.dataset.id), src = findMu(t.value);
    mu.ins = { ...src.ins }; mu.outs = { ...src.outs }; mu.done = false;
    save(); renderMatchups();
  }
  if (t.dataset.field === 'add-opp' && t.value.trim()) addOpp(t);
  if (t.id === 'p-list' || t.id === 'p-drafts') renderSheet();
  if (t.id === 'd-format') {
    deck().format = t.value; selected = []; showAllMeta = false;
    track('format_change', { format: t.value });
    save(); renderMatchups();
  }
  if (t.id === 'import-file' && t.files[0]) {
    t.files[0].text().then(txt => {
      const s = JSON.parse(txt);
      if (!s || !Array.isArray(s.decks)) throw new Error();
      migrate(s);
      const ids = new Set(state.decks.map(d => d.id));
      const novos = s.decks.filter(d => !ids.has(d.id));
      state.decks.push(...novos);
      track('backup_import', { decks: novos.length });
      save(); renderLibrary();
      alert(`${novos.length} deck(s) importado(s).` + (s.decks.length > novos.length ? ` ${s.decks.length - novos.length} já existiam e foram mantidos.` : ''));
    }).catch(() => alert('Arquivo de backup inválido.')).finally(() => t.value = '');
  }
});

function addOpp(input) {
  const mu = findMu(input.dataset.id);
  let name = input.value.trim();
  const known = metaOf(deck()).find(m => m.name.toLowerCase() === name.toLowerCase());
  if (known) name = known.name;
  if (!mu.opps.some(o => o.toLowerCase() === name.toLowerCase())) mu.opps.push(name);
  input.value = '';
  save(); renderMatchups();
  const again = document.querySelector(`#mu-${mu.id} [data-field=add-opp]`);
  if (again) again.focus();
}

$('mu-new').addEventListener('keydown', ev => {
  if (ev.key === 'Enter' && ev.target.value.trim()) { toggleSel(ev.target.value); ev.target.value = ''; }
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Enter' && ev.target.dataset && ev.target.dataset.field === 'add-opp' && ev.target.value.trim()) addOpp(ev.target);
});
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') { $('preview').classList.add('hidden'); $('feedback').classList.add('hidden'); } });

/* ---------- Importar deck por link (Archidekt, via o mesmo Apps Script do feedback) ---------- */
const MOXFIELD_HINT = 'O Moxfield não permite importar pelo link. No Moxfield, clique em <b>Export</b> → <b>Copy for MTGO</b> (ou Arena) e cole a lista aqui embaixo.';
// Formatos do Archidekt (campo deckFormat) → formatos do Side Builder
const ARCHIDEKT_FORMATS = { 1: 'standard', 2: 'modern', 4: 'legacy', 5: 'vintage', 6: 'pauper', 15: 'pioneer' };
function linkStatus(html, warn) { $('f-link-status').innerHTML = html; $('f-link-status').style.color = warn ? 'var(--red)' : 'var(--green)'; }
async function importLink() {
  const url = $('f-link').value.trim();
  if (!url) { $('f-link').focus(); return; }
  if (/moxfield\.com/i.test(url)) { linkStatus(MOXFIELD_HINT, true); track('deck_import_link', { source: 'moxfield', result: 'unsupported' }); return; }
  const m = url.match(/archidekt\.com\/(?:api\/)?decks\/(\d+)/i);
  if (!m) { linkStatus('Não reconheci o link. Use o endereço do deck no Archidekt, tipo archidekt.com/decks/123456/nome.', true); return; }
  $('import-link').disabled = true;
  linkStatus('<span class="muted">Buscando o deck no Archidekt…</span>');
  try {
    const r = await fetch(FEEDBACK_URL + '?archidekt=' + m[1]);
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    if (!d.main || !d.main.length) throw new Error('o deck está vazio');
    const lines = arr => arr.map(([q, n]) => `${q} ${n}`).join('\n');
    $('f-list').value = lines(d.main) + (d.side.length ? '\n\nSideboard\n' + lines(d.side) : '');
    if (!$('f-name').value.trim() && d.name) $('f-name').value = d.name;
    const fmt = ARCHIDEKT_FORMATS[d.format];
    if (fmt && formMode !== 'edit') $('f-format').value = fmt;
    updateFormPreview();
    linkStatus(`✓ Importado: <b>${esc(d.name || 'deck')}</b>. Confira a lista e clique em Salvar.`);
    track('deck_import_link', { source: 'archidekt', result: 'ok', format: fmt || 'other' });
  } catch (e) {
    linkStatus(`Não consegui importar: ${esc(e.message)}. Se o deck for privado, deixe ele público no Archidekt ou cole a lista exportada.`, true);
    track('deck_import_link', { source: 'archidekt', result: 'error' });
  } finally {
    $('import-link').disabled = false;
  }
}
$('f-link').addEventListener('keydown', ev => { if (ev.key === 'Enter') importLink(); });

/* ---------- Feedback (vai por e-mail via Google Apps Script) ---------- */
const FEEDBACK_URL = 'https://script.google.com/macros/s/AKfycby7VyHOTl-Db7Whdd5_1aRTjTEdoeK-WhBc6PItMXroU5Pyods_XhB51X2k0wOpDVtN/exec';
function openFeedback() {
  $('fb-msg').value = ''; $('fb-status').textContent = ''; $('fb-send').disabled = false;
  if (!$('fb-email').value && window.cloudUserEmail) $('fb-email').value = window.cloudUserEmail();
  $('feedback').classList.remove('hidden');
  $('fb-msg').focus();
  track('feedback_open');
}
async function sendFeedback() {
  const msg = $('fb-msg').value.trim(), email = $('fb-email').value.trim(), type = $('fb-type').value;
  if (msg.length < 5) { $('fb-status').textContent = 'Escreve um pouquinho mais 🙂'; return; }
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { $('fb-status').textContent = 'Confere o e-mail (ou deixe em branco).'; return; }
  if ($('fb-hp').value) { $('feedback').classList.add('hidden'); return; } // robô preencheu o campo escondido
  $('fb-send').disabled = true; $('fb-status').textContent = 'Enviando…';
  const d = deck();
  try {
    if (!FEEDBACK_URL) throw new Error('sem endpoint');
    // no-cors: o Apps Script não devolve CORS, então a resposta é opaca; erro de rede ainda cai no catch
    await fetch(FEEDBACK_URL, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ type, message: msg.slice(0, 5000), email: email.slice(0, 200), format: d ? d.format : '', page: location.href.slice(0, 200), ua: navigator.userAgent.slice(0, 200) }) });
    track('feedback_submit', { type, has_email: email ? 'yes' : 'no' });
    $('fb-status').textContent = 'Valeu! Recebemos seu feedback.';
    setTimeout(() => $('feedback').classList.add('hidden'), 1800);
  } catch (e) {
    $('fb-send').disabled = false;
    $('fb-status').innerHTML = 'Não consegui enviar agora. Tente de novo ou escreva para <a href="mailto:contato@mananopano.com">contato@mananopano.com</a>.';
  }
}

/* ---------- Consentimento de métricas (LGPD) ---------- */
const CONSENT_KEY = 'sidebuilder.consent';
const getConsent = () => { try { return localStorage.getItem(CONSENT_KEY); } catch (e) { return null; } };
function setConsent(v) {
  try { localStorage.setItem(CONSENT_KEY, v); } catch (e) {}
  $('consent').classList.add('hidden');
  window.dispatchEvent(new CustomEvent('sb-consent', { detail: v }));
}
if (!getConsent()) $('consent').classList.remove('hidden');

renderLibrary();
track('page_view', { page_title: VIEW_TITLES.library, page_location: location.origin + '/' });
