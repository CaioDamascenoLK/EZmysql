// EZmysql - interface. JS puro, sem framework.

// ---------- utilidades ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const $ = (s) => document.querySelector(s);
// replaceChildren que aceita listas dentro de listas
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== ''));
}
const call = (m, ...a) => window.ez.call(m, ...a);

function toast(msg, err = false) {
  const t = h('div', { class: 'toast' + (err ? ' err' : '') }, msg);
  $('#toasts').append(t);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  setTimeout(() => t.remove(), err ? 6000 : 3000);
}
async function safe(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg);
    return r;
  } catch (e) {
    toast(e.message, true);
    throw e;
  }
}

// "Clientes da Loja" -> "clientes_da_loja"
function slugify(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
    .replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);
}
function randomPassword(n = 14) {
  const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const arr = crypto.getRandomValues(new Uint32Array(n));
  return Array.from(arr, (x) => chars[x % chars.length]).join('');
}
async function copy(text) {
  await navigator.clipboard.writeText(text);
  toast('Copiado!');
}

const KINDS = {
  texto: { label: 'Texto', ico: 'Aa' },
  texto_longo: { label: 'Texto longo', ico: '¶' },
  inteiro: { label: 'Número inteiro', ico: '#' },
  decimal: { label: 'Número com vírgula', ico: '0,0' },
  data: { label: 'Data', ico: '📅' },
  data_hora: { label: 'Data e hora', ico: '🕒' },
  sim_nao: { label: 'Sim / Não', ico: '☑' }
};

// ---------- estado ----------
const S = {
  server: null,
  mode: localStorage.getItem('ez-mode') || 'simples',
  view: 'home',
  db: null,
  table: null,
  page: 0,
  dbs: [],
  logs: [],
  progress: null,
  busy: false,
  sqlDb: '',
  sqlText: 'SELECT NOW() AS agora;',
  sqlResult: null
};
const online = () => S.server && S.server.state === 'running';
const dev = () => S.mode === 'dev';

// ---------- modais ----------
function modal({ title, body, actions }) {
  const close = () => back.remove();
  const btns = actions.map((a) =>
    h('button', { class: 'btn ' + (a.class || ''), onclick: async () => {
      if (a.onClick) {
        const r = await a.onClick();
        if (r === false) return;
      }
      close();
    } }, a.label)
  );
  const box = h('div', { class: 'modal' }, h('h2', {}, title), body, h('div', { class: 'actions' }, btns));
  const back = h('div', { class: 'backdrop', onmousedown: (e) => { if (e.target === back) close(); } }, box);
  $('#modal-root').append(back);
  const first = box.querySelector('input, select, textarea');
  if (first) first.focus();
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') btns[btns.length - 1].click();
  });
  return close;
}
function confirmBox(title, text, label = 'Apagar') {
  return new Promise((res) => {
    modal({
      title,
      body: h('p', { class: 'sub', style: 'margin:0' }, text),
      actions: [
        { label: 'Cancelar', class: 'ghost', onClick: () => res(false) },
        { label, class: 'danger solid', onClick: () => res(true) }
      ]
    });
  });
}
// pede um nome e mostra como ele vai ficar no banco
function nameField(label, placeholder) {
  const input = h('input', { class: 'input', placeholder });
  const preview = h('div', { class: 'slug' });
  const upd = () => {
    const s = slugify(input.value);
    fill(preview, s && s !== input.value ? h('span', {}, 'Vai ficar como ', h('code', {}, s)) : '');
  };
  input.addEventListener('input', upd);
  return { el: h('div', { class: 'field' }, h('label', {}, label), input, preview), get: () => slugify(input.value) };
}
function typeSelect(value = 'texto') {
  return h('select', { class: 'input' }, Object.entries(KINDS).map(([k, v]) => h('option', { value: k, selected: k === value }, v.label)));
}

// ---------- ações ----------
async function refreshState() {
  S.server = await call('getState');
}
async function refreshDbs() {
  if (!online()) { S.dbs = []; return; }
  S.dbs = await call('listDatabases');
}
async function go(view, extra = {}) {
  Object.assign(S, { view }, extra);
  render();
}
async function togglePower() {
  if (S.busy) return;
  S.busy = true;
  render();
  try {
    if (online()) await safe(() => call('stop'), 'Servidor desligado');
    else {
      await safe(() => call('start'), 'Servidor online! 🎉');
      await refreshDbs();
    }
  } catch {}
  S.busy = false;
  await refreshState();
  render();
}

function newDatabase() {
  const name = nameField('Nome do banco', 'ex: loja, meu_site, escola');
  modal({
    title: 'Novo banco',
    body: h('div', {}, name.el, h('p', { class: 'sub', style: 'margin:0' }, 'Um banco é tipo uma pasta que guarda tabelas. Normalmente é um por projeto.')),
    actions: [
      { label: 'Cancelar', class: 'ghost' },
      { label: 'Criar banco', class: 'primary', onClick: async () => {
        const n = name.get();
        if (!n) { toast('Dá um nome pro banco.', true); return false; }
        try { await safe(() => call('createDatabase', n), `Banco "${n}" criado`); } catch { return false; }
        await refreshDbs();
        go('db', { db: n });
      } }
    ]
  });
}

function newTable() {
  const name = nameField('Nome da tabela', 'ex: clientes, produtos, pedidos');
  const cols = h('div');
  const addCol = (n = '', t = 'texto', focus = true) => {
    const inp = h('input', { class: 'input', placeholder: 'nome da coluna', value: n });
    const sel = typeSelect(t);
    const row = h('div', { class: 'colrow' }, inp, sel, h('button', { class: 'btn ghost sm', onclick: () => row.remove(), title: 'Tirar' }, '✕'));
    row._get = () => ({ name: slugify(inp.value), type: sel.value });
    cols.append(row);
    if (focus) inp.focus();
  };
  addCol('nome', 'texto', false);
  modal({
    title: `Nova tabela em "${S.db}"`,
    body: h('div', {},
      name.el,
      h('div', { class: 'field' },
        h('label', {}, 'Colunas'),
        h('div', { class: 'hint' }, 'A coluna "id" (número que conta sozinho) já vem de brinde.'),
        cols,
        h('button', { class: 'btn ghost sm', onclick: () => addCol() }, '+ coluna')
      )
    ),
    actions: [
      { label: 'Cancelar', class: 'ghost' },
      { label: 'Criar tabela', class: 'primary', onClick: async () => {
        const n = name.get();
        if (!n) { toast('Dá um nome pra tabela.', true); return false; }
        const c = [...cols.children].map((r) => r._get()).filter((x) => x.name);
        try { await safe(() => call('createTable', S.db, n, c), `Tabela "${n}" criada`); } catch { return false; }
        await refreshDbs();
        go('table', { table: n, page: 0 });
      } }
    ]
  });
}

function newColumn() {
  const name = nameField('Nome da coluna', 'ex: telefone');
  const sel = typeSelect();
  modal({
    title: 'Nova coluna',
    body: h('div', {}, name.el, h('div', { class: 'field' }, h('label', {}, 'Tipo'), sel)),
    actions: [
      { label: 'Cancelar', class: 'ghost' },
      { label: 'Adicionar', class: 'primary', onClick: async () => {
        const n = name.get();
        if (!n) return false;
        try { await safe(() => call('addColumn', S.db, S.table, n, sel.value), 'Coluna adicionada'); } catch { return false; }
        render();
      } }
    ]
  });
}

// ---------- topo e menu ----------
function renderTop() {
  const s = S.server;
  const st = $('#status');
  const labels = { running: 'Online', stopped: 'Desligado', starting: 'Ligando...', stopping: 'Desligando...', error: 'Deu ruim' };
  const state = S.busy && s.state !== 'running' && s.state !== 'stopped' ? s.state : s.state;
  st.className = 'status ' + state;
  fill(st,
    h('span', { class: 'dot' }),
    s.installed ? labels[state] : 'Não instalado',
    online() ? h('code', {}, `127.0.0.1:${s.port}`) : ''
  );
  const p = $('#power');
  p.className = 'power' + (online() ? ' on' : '');
  p.disabled = S.busy || !s.installed;
  p.title = online() ? 'Desligar servidor' : 'Ligar servidor';
  document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
}

function navItem(ico, label, view, extra = {}, count) {
  const on = S.view === view && (extra.db === undefined || extra.db === S.db);
  return h('button', { class: 'nav-item' + (on ? ' on' : ''), onclick: () => go(view, extra) },
    h('span', { class: 'ico' }, ico), label, count !== undefined ? h('span', { class: 'count' }, count) : '');
}

function renderSide() {
  const side = $('#side');
  if (!online()) {
    fill(side,
      h('h4', {}, 'EZmysql'),
      navItem('🏠', 'Início', 'home'),
      navItem('⚙', 'Configurações', 'config'),
      dev() ? navItem('📜', 'Logs', 'logs') : ''
    );
    return;
  }
  fill(side, [
    navItem('🏠', 'Início', 'home'),
    h('h4', {}, 'Bancos'),
    S.dbs.map((d) => navItem('🗄', d.name, 'db', { db: d.name, table: null }, d.tables)),
    h('button', { class: 'nav-item add', onclick: newDatabase }, h('span', { class: 'ico' }, '+'), 'Novo banco'),
    h('h4', {}, 'Servidor'),
    navItem('👤', 'Usuários', 'users'),
    navItem('🔌', 'Como conectar', 'connect'),
    dev() ? navItem('⌨', 'Console SQL', 'sql') : '',
    dev() ? navItem('📜', 'Logs', 'logs') : '',
    navItem('⚙', 'Configurações', 'config')
  ]);
}

// ---------- telas ----------
function viewSetup() {
  const s = S.server;
  const p = S.progress;
  let progressEl = '';
  if (p) {
    const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
    const label = p.phase === 'download'
      ? `Baixando... ${(p.done / 1048576).toFixed(0)} MB${p.total ? ` de ${(p.total / 1048576).toFixed(0)} MB` : ''}`
      : p.phase === 'extract' ? 'Desempacotando...' : 'Pronto!';
    progressEl = h('div', {}, h('div', { class: 'bar' }, h('div', { style: `width:${p.phase === 'download' ? pct : 100}%` })), h('div', { class: 'sub' }, label));
  }
  return h('div', { class: 'hero' },
    h('div', { class: 'big' , style: 'font-size:64px' }, '🗄'),
    h('h1', {}, 'Bora preparar teu servidor'),
    h('p', {}, 'O EZmysql usa o MariaDB por baixo dos panos (é o MySQL de código aberto, funciona igualzinho). Ele fica guardado só dentro do app, não bagunça teu PC.'),
    s.canDownload
      ? h('button', { class: 'btn primary', disabled: !!p, onclick: async () => {
          S.progress = { phase: 'download', done: 0, total: 0 };
          render();
          try {
            await safe(() => call('download'), 'MariaDB instalado!');
            await refreshState();
          } catch {}
          S.progress = null;
          render();
        } }, `Baixar e preparar (MariaDB ${s.version}, ~90 MB)`)
      : h('div', { class: 'note' }, 'No Linux/Mac, instala o MariaDB pelo gerenciador de pacotes (ex: sudo apt install mariadb-server) e reabre o app. Ou escolhe a pasta abaixo.'),
    progressEl,
    h('p', {}, h('button', { class: 'btn ghost', onclick: async () => {
      await safe(async () => { S.server = await call('pickFolder'); });
      render();
    } }, 'Já tenho MariaDB/MySQL numa pasta'))
  );
}

function viewOffline() {
  const s = S.server;
  const busy = S.busy || s.state === 'starting';
  return h('div', { class: 'hero' },
    h('button', { class: 'big-power' + (busy ? ' busy' : ''), onclick: togglePower, title: 'Ligar' }, '⏻'),
    h('h1', {}, busy ? 'Ligando...' : 'Teu servidor tá desligado'),
    h('p', {}, busy ? 'Na primeira vez demora um pouquinho mais, ele prepara tudo.' : 'Clica no botão pra ligar. Enquanto ele tiver ligado, teus projetos conseguem usar o banco.'),
    s.error ? h('div', { class: 'note err' }, s.error, dev() ? '' : h('div', { style: 'margin-top:6px' }, 'Troca pro modo Dev e olha os Logs pra ver o detalhe.')) : ''
  );
}

function viewHome() {
  const s = S.server;
  return h('div', {},
    h('h1', {}, 'Tá tudo no ar 🟢'),
    h('p', { class: 'sub' }, `Teu servidor MySQL tá rodando em 127.0.0.1, porta ${s.port}.` + (s.network && s.lanIp ? ` Na rede: ${s.lanIp}:${s.port}.` : '')),
    h('div', { class: 'cards' },
      h('div', { class: 'card click', onclick: newDatabase }, h('div', { class: 'big' }, '🗄'), h('div', { class: 'title' }, 'Criar um banco'), h('div', { class: 'meta' }, 'Um por projeto, tipo uma pasta')),
      h('div', { class: 'card click', onclick: () => go('users') }, h('div', { class: 'big' }, '👤'), h('div', { class: 'title' }, 'Criar um usuário'), h('div', { class: 'meta' }, 'Pra um projeto ou um amigo acessar')),
      h('div', { class: 'card click', onclick: () => go('connect') }, h('div', { class: 'big' }, '🔌'), h('div', { class: 'title' }, 'Conectar meu projeto'), h('div', { class: 'meta' }, 'Código pronto pra copiar'))
    ),
    h('div', { class: 'section' },
      h('h3', {}, 'Teus bancos'),
      S.dbs.length
        ? h('div', { class: 'cards' }, S.dbs.map((d) => h('div', { class: 'card click', onclick: () => go('db', { db: d.name }) },
            h('div', { class: 'title' }, '🗄 ' + d.name), h('div', { class: 'meta' }, `${d.tables} ${d.tables === 1 ? 'tabela' : 'tabelas'}`))))
        : h('div', { class: 'card empty' }, 'Nenhum banco ainda. Cria o primeiro ali em cima!')
    )
  );
}

async function viewDb() {
  const tables = await call('listTables', S.db);
  return h('div', {},
    h('div', { class: 'row' },
      h('div', {}, h('h1', {}, '🗄 ' + S.db), h('p', { class: 'sub' }, `${tables.length} ${tables.length === 1 ? 'tabela' : 'tabelas'}`)),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn ghost', onclick: () => go('connect', { connectDb: S.db }) }, '🔌 Conectar'),
      h('button', { class: 'btn danger', onclick: async () => {
        if (!(await confirmBox(`Apagar o banco "${S.db}"?`, 'Todas as tabelas e dados dele vão sumir pra sempre. Não tem como desfazer.'))) return;
        await safe(() => call('dropDatabase', S.db), 'Banco apagado');
        await refreshDbs();
        go('home', { db: null });
      } }, 'Apagar banco')
    ),
    h('div', { class: 'cards' },
      tables.map((t) => h('div', { class: 'card click', onclick: () => go('table', { table: t.name, page: 0 }) },
        h('div', { class: 'big' }, '▦'), h('div', { class: 'title' }, t.name), h('div', { class: 'meta' }, `${t.rows} ${t.rows === 1 ? 'linha' : 'linhas'}`))),
      h('div', { class: 'card click new', onclick: newTable }, '+ Nova tabela')
    )
  );
}

function cellInput(col, value, onSave) {
  const td = h('td', { class: value === null ? 'null' : '' });
  if (col.kind === 'sim_nao') {
    td.className = 'chk';
    td.append(h('input', { type: 'checkbox', checked: value === 1 || value === '1', onchange: (e) => onSave(e.target.checked ? 1 : 0, e.target) }));
    return td;
  }
  const type = col.kind === 'data' ? 'date' : 'text';
  const original = value === null ? '' : String(value);
  const inp = h('input', { type, value: original, placeholder: value === null ? 'vazio' : '' });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') inp.blur();
    if (e.key === 'Escape') { inp.value = original; inp.blur(); }
  });
  inp.addEventListener('change', () => onSave(inp.value, inp));
  td.append(inp);
  return td;
}

async function viewTable() {
  const pageSize = 100;
  const t = await call('getTable', S.db, S.table, S.page, pageSize);
  const canEdit = t.pk.length > 0;
  const pkOf = (row) => Object.fromEntries(t.pk.map((k) => [k, row[k]]));

  const head = h('tr', {},
    t.columns.map((c) => h('th', {},
      h('span', { class: 'kind' }, KINDS[c.kind].ico), c.name, c.primary ? ' 🔑' : '',
      dev() ? h('span', { class: 't' }, c.type) : ''
    )),
    h('th', { class: 'act' })
  );

  const body = t.rows.map((row) => h('tr', {},
    t.columns.map((c) => {
      if (!canEdit || c.auto) return h('td', { class: 'ro' }, row[c.name] === null ? '—' : String(row[c.name]));
      return cellInput(c, row[c.name], async (v, el) => {
        try {
          await safe(() => call('updateCell', S.db, S.table, pkOf(row), c.name, v));
          row[c.name] = v;
          el.classList.remove('saved'); void el.offsetWidth; el.classList.add('saved');
        } catch { render(); }
      });
    }),
    h('td', { class: 'act' }, canEdit ? h('button', { class: 'btn ghost sm del', title: 'Apagar linha', onclick: async () => {
      await safe(() => call('deleteRow', S.db, S.table, pkOf(row)), 'Linha apagada');
      render();
    } }, '🗑') : '')
  ));

  // linha pra adicionar
  const newVals = {};
  for (const c of t.columns) if (c.kind === 'sim_nao') newVals[c.name] = 0;
  const newRow = h('tr', { class: 'newrow' },
    t.columns.map((c) => {
      if (c.auto) return h('td', { class: 'ro' }, 'auto');
      if (c.kind === 'sim_nao') {
        const cb = h('input', { type: 'checkbox', onchange: () => (newVals[c.name] = cb.checked ? 1 : 0) });
        return h('td', { class: 'chk' }, cb);
      }
      const inp = h('input', { type: c.kind === 'data' ? 'date' : 'text', placeholder: '+ ' + c.name, oninput: () => (newVals[c.name] = inp.value) });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') addBtn.click(); });
      return h('td', {}, inp);
    }),
    h('td', { class: 'act' })
  );
  const addBtn = h('button', { class: 'btn primary sm', onclick: async () => {
    await safe(() => call('insertRow', S.db, S.table, newVals), 'Linha adicionada');
    const last = Math.max(0, Math.ceil((t.total + 1) / pageSize) - 1);
    S.page = last;
    render();
  } }, '+ Adicionar linha');

  const pages = Math.max(1, Math.ceil(t.total / pageSize));
  return h('div', {},
    h('div', { class: 'row', style: 'margin-bottom:16px' },
      h('button', { class: 'btn ghost', onclick: () => go('db', { table: null }) }, '← ' + S.db),
      h('h1', { style: 'margin:0' }, S.table),
      h('span', { class: 'chip' }, `${t.total} ${t.total === 1 ? 'linha' : 'linhas'}`),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: newColumn }, '+ Coluna'),
      h('button', { class: 'btn danger', onclick: async () => {
        if (!(await confirmBox(`Apagar a tabela "${S.table}"?`, 'Todos os dados dela vão sumir pra sempre.'))) return;
        await safe(() => call('dropTable', S.db, S.table), 'Tabela apagada');
        await refreshDbs();
        go('db', { table: null });
      } }, 'Apagar tabela')
    ),
    !canEdit ? h('div', { class: 'note warn', style: 'margin-bottom:12px' }, 'Essa tabela não tem chave primária, então ela fica só pra ver. Dá pra mexer pelo Console SQL no modo Dev.') : '',
    h('div', { class: 'grid-wrap' }, h('table', { class: 'grid' }, h('thead', {}, head), h('tbody', {}, body, canEdit ? newRow : ''))),
    h('div', { class: 'row', style: 'margin-top:14px' },
      canEdit ? addBtn : '',
      h('span', { class: 'sub', style: 'margin:0' }, canEdit ? 'Clica numa célula pra editar. Salva sozinho quando tu sai dela.' : ''),
      h('div', { class: 'spacer' }),
      pages > 1 ? h('div', { class: 'row' },
        h('button', { class: 'btn sm', disabled: S.page === 0, onclick: () => go('table', { page: S.page - 1 }) }, '‹'),
        h('span', { class: 'chip' }, `Página ${S.page + 1} de ${pages}`),
        h('button', { class: 'btn sm', disabled: S.page >= pages - 1, onclick: () => go('table', { page: S.page + 1 }) }, '›')
      ) : ''
    )
  );
}

async function viewUsers() {
  const users = await call('listUsers');
  const s = S.server;

  // formulário
  const f = { level: 'editar', host: 'localhost' };
  const name = nameField('Nome do usuário', 'ex: site_da_loja, joao');
  const pass = h('input', { class: 'input', value: randomPassword() });
  const dbSel = h('select', { class: 'input' }, h('option', { value: '*' }, 'Todos os bancos'), S.dbs.map((d) => h('option', { value: d.name, selected: d.name === S.db }, d.name)));
  const choiceGroup = (key, opts) => {
    const wrap = h('div', { class: 'choices' });
    const draw = () => fill(wrap, ...opts.map(([v, b, sp]) =>
      h('button', { class: 'choice' + (f[key] === v ? ' on' : ''), onclick: () => { f[key] = v; draw(); } }, h('b', {}, b), h('span', {}, sp))));
    draw();
    return wrap;
  };
  const form = h('div', { class: 'card' },
    h('h3', { style: 'margin-top:0' }, 'Novo usuário'),
    name.el,
    h('div', { class: 'field' }, h('label', {}, 'Senha'),
      h('div', { class: 'row', style: 'flex-wrap:nowrap' }, pass,
        h('button', { class: 'btn', title: 'Gerar outra', onclick: () => (pass.value = randomPassword()) }, '🎲'),
        h('button', { class: 'btn', title: 'Copiar', onclick: () => copy(pass.value) }, '📋')),
      h('div', { class: 'hint' }, 'Essa é a senha do usuário que tu vai criar agora. Depois de criar, copia ela no aviso azul lá em cima.')),
    h('div', { class: 'field' }, h('label', {}, 'Pode mexer em qual banco?'), dbSel),
    h('div', { class: 'field' }, h('label', {}, 'O que ele pode fazer?'), choiceGroup('level', [
      ['ler', 'Só ver', 'Lê os dados'],
      ['editar', 'Ver e editar', 'Lê, cria, muda e apaga linhas'],
      ['tudo', 'Tudo', 'Também cria e apaga tabelas']
    ])),
    h('div', { class: 'field' }, h('label', {}, 'De onde ele pode entrar?'), choiceGroup('host', [
      ['localhost', 'Só deste PC', 'Projetos rodando aqui'],
      ['%', 'De outros PCs também', 'Rede ou internet']
    ])),
    !s.network ? h('div', { class: 'note', style: 'margin-bottom:14px' }, 'Dica: pra outros PCs conseguirem entrar, liga também "Aceitar conexões da rede" nas Configurações.') : '',
    h('button', { class: 'btn primary', onclick: async () => {
      const n = name.get();
      if (!n) { toast('Dá um nome pro usuário.', true); return; }
      await safe(() => call('createUser', { name: n, password: pass.value, host: f.host, db: dbSel.value, level: f.level }), `Usuário "${n}" criado`);
      S.lastCreated = { name: n, password: pass.value, db: dbSel.value };
      render();
    } }, 'Criar usuário')
  );

  const list = users.length
    ? h('div', { class: 'list' }, users.map((u) => h('div', { class: 'user' },
        h('div', { class: 'avatar' }, u.name[0]),
        h('div', { style: 'flex:1;min-width:0' },
          h('div', { style: 'font-weight:600' }, u.name, ' ', h('span', { class: 'chip ' + (u.host === 'localhost' ? 'green' : 'amber') }, u.host === 'localhost' ? 'Só deste PC' : u.host === '%' ? 'De qualquer lugar' : u.host)),
          h('div', { class: 'row', style: 'margin-top:6px;gap:6px' }, u.summary.map((x) => h('span', { class: 'chip' }, x))),
          dev() ? h('pre', { class: 'code', style: 'margin-top:8px;font-size:11px' }, u.grants.join('\n')) : ''
        ),
        h('button', { class: 'btn ghost sm', title: 'Trocar senha', onclick: () => {
          const np = h('input', { class: 'input', value: randomPassword() });
          modal({ title: `Nova senha pra ${u.name}`, body: h('div', { class: 'field' }, np), actions: [
            { label: 'Cancelar', class: 'ghost' },
            { label: 'Copiar e trocar', class: 'primary', onClick: async () => {
              try { await safe(() => call('setUserPassword', u.name, u.host, np.value), 'Senha trocada'); await copy(np.value); } catch { return false; }
            } }
          ] });
        } }, '🔑'),
        h('button', { class: 'btn ghost sm', title: 'Apagar', onclick: async () => {
          if (!(await confirmBox(`Apagar "${u.name}"?`, 'Quem usa esse usuário perde o acesso na hora.'))) return;
          await safe(() => call('dropUser', u.name, u.host), 'Usuário apagado');
          render();
        } }, '🗑')
      )))
    : h('div', { class: 'card empty' }, 'Nenhum usuário ainda. Cria um pra cada projeto, é mais seguro que usar o root.');

  const created = S.lastCreated;
  S.lastCreated = null;
  return h('div', {},
    h('h1', {}, 'Usuários'),
    h('p', { class: 'sub' }, 'Cada projeto ou pessoa ganha seu login, com acesso só ao que precisa.'),
    created ? h('div', { class: 'note', style: 'margin-bottom:18px' },
      `Pronto! Usuário "${created.name}" criado com a senha `, h('b', { style: 'font-family:Consolas,monospace;font-size:15px' }, created.password), ' ',
      h('button', { class: 'btn sm', onclick: () => copy(created.password) }, '📋 Copiar senha'), ' ',
      h('button', { class: 'btn sm', onclick: () => go('connect', { connectUser: created.name, connectDb: created.db === '*' ? null : created.db, connectPass: created.password }) }, 'Ver como conectar →')) : '',
    h('div', { class: 'two' }, list, form)
  );
}

async function viewConnect() {
  const s = S.server;
  const users = await call('listUsers');
  const userNames = [...new Set(users.map((u) => u.name))];
  const st = {
    user: S.connectUser && userNames.includes(S.connectUser) ? S.connectUser : userNames[0] || 'root',
    db: S.connectDb || (S.dbs[0] && S.dbs[0].name) || '',
    host: '127.0.0.1'
  };
  const out = h('div', { class: 'snip' });
  const pw = () => (st.user === 'root' ? s.rootPassword : st.user === S.connectUser && S.connectPass ? S.connectPass : 'SUA_SENHA');

  const draw = () => {
    const { user, db, host } = st;
    const port = s.port;
    const p = pw();
    const snippets = [
      ['.env', `DB_HOST=${host}\nDB_PORT=${port}\nDB_USER=${user}\nDB_PASSWORD=${p}\nDB_NAME=${db}`],
      ['Node.js (mysql2)', `const mysql = require('mysql2/promise');\n\nconst db = await mysql.createPool({\n  host: '${host}',\n  port: ${port},\n  user: '${user}',\n  password: '${p}',\n  database: '${db}'\n});\n\nconst [linhas] = await db.query('SELECT * FROM tabela');`],
      ['PHP (PDO)', `$pdo = new PDO(\n  'mysql:host=${host};port=${port};dbname=${db};charset=utf8mb4',\n  '${user}',\n  '${p}'\n);`],
      ['Python (mysql-connector)', `import mysql.connector\n\ndb = mysql.connector.connect(\n    host="${host}",\n    port=${port},\n    user="${user}",\n    password="${p}",\n    database="${db}"\n)`],
      ['Java (JDBC)', `jdbc:mysql://${host}:${port}/${db}?user=${user}&password=${encodeURIComponent(p)}`],
      ['URL de conexão', `mysql://${encodeURIComponent(user)}:${encodeURIComponent(p)}@${host}:${port}/${db}`]
    ];
    fill(out,
      user === 'root' && host !== '127.0.0.1'
        ? h('div', { class: 'note err' }, 'O root só consegue entrar deste PC, por segurança. Pra conectar de outro PC, cria um usuário marcado como "De outros PCs também" em "Usuários".')
        : user === 'root' ? h('div', { class: 'note warn' }, 'Tu tá usando o root, que manda em tudo. Pra projetos de verdade, cria um usuário próprio em "Usuários".') : '',
      p === 'SUA_SENHA' ? h('div', { class: 'note' }, 'Troca SUA_SENHA pela senha que tu criou pra esse usuário.') : '',
      snippets.map(([t, code]) => h('div', {}, h('h4', {}, t), h('pre', { class: 'code' }, code, h('button', { class: 'btn sm copy', onclick: () => copy(code) }, 'Copiar'))))
    );
  };
  const sel = (label, opts, key) => h('div', { class: 'field', style: 'flex:1;min-width:160px' }, h('label', {}, label),
    h('select', { class: 'input', onchange: (e) => { st[key] = e.target.value; if (key === 'host') S.connectHost = st.host; draw(); } }, opts.map(([v, l]) => h('option', { value: v, selected: v === st[key] }, l))));

  const hosts = [['127.0.0.1', 'Deste PC (127.0.0.1)']];
  if (s.upnp && s.upnp.status === 'open') hosts.push([s.upnp.externalIp, `Rede principal da casa (${s.upnp.externalIp})`]);
  if (s.network) for (const i of s.lanIps || []) hosts.push([i.address, `Mesma rede deste PC (${i.address})`]);
  if (S.connectHost && hosts.some((x) => x[0] === S.connectHost)) st.host = S.connectHost;
  draw();
  return h('div', {},
    h('h1', {}, 'Como conectar'),
    h('p', { class: 'sub' }, 'Escolhe o usuário e o banco que o código já vem pronto.'),
    h('div', { class: 'row', style: 'align-items:flex-start' },
      sel('Usuário', [...userNames.map((u) => [u, u]), ['root', 'root (administrador)']], 'user'),
      sel('Banco', S.dbs.length ? S.dbs.map((d) => [d.name, d.name]) : [['', '(nenhum)']], 'db'),
      sel('De onde', hosts, 'host')
    ),
    !s.network ? h('div', { class: 'hint sub', style: 'margin:-4px 0 0' }, 'Quer conectar de outro PC? Liga "Aceitar conexões da rede" nas Configurações.') : '',
    out
  );
}

function viewSql() {
  const ta = h('textarea', { class: 'input sql', spellcheck: 'false', value: S.sqlText, oninput: () => (S.sqlText = ta.value) });
  const dbSel = h('select', { class: 'input', style: 'width:auto', onchange: () => (S.sqlDb = dbSel.value) },
    h('option', { value: '' }, '(nenhum banco)'), S.dbs.map((d) => h('option', { value: d.name, selected: d.name === S.sqlDb }, d.name)));
  if (!S.sqlDb && S.db) { S.sqlDb = S.db; dbSel.value = S.db; }
  const resBox = h('div');
  const showResult = () => {
    const r = S.sqlResult;
    if (!r) return fill(resBox);
    if (r.error) return fill(resBox, h('div', { class: 'note err result' }, r.error));
    fill(resBox, ...r.results.map((x, i) => h('div', { class: 'result' },
      h('div', { class: 'meta' }, `Resultado ${i + 1}` + (i === 0 ? ` · ${r.ms} ms` : '')),
      x.type === 'ok'
        ? h('div', { class: 'note' }, `${x.affectedRows} linha(s) afetada(s)` + (x.insertId ? ` · id inserido: ${x.insertId}` : ''))
        : h('div', { class: 'grid-wrap', style: 'max-height:400px' }, h('table', { class: 'grid' },
            h('thead', {}, h('tr', {}, x.columns.map((c) => h('th', {}, c)))),
            h('tbody', {}, x.rows.length ? x.rows.map((row) => h('tr', {}, row.map((v) => h('td', {}, v === null ? h('i', { style: 'color:var(--muted)' }, 'NULL') : String(v)))))
              : h('tr', {}, h('td', { class: 'empty', colspan: x.columns.length || 1 }, 'Nenhuma linha')))))
    )));
  };
  const runIt = async () => {
    try {
      S.sqlResult = await call('runSql', ta.value, S.sqlDb);
      await refreshDbs();
      renderSide();
    } catch (e) {
      S.sqlResult = { error: e.message };
    }
    showResult();
  };
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runIt(); } });
  showResult();
  return h('div', {},
    h('h1', {}, 'Console SQL'),
    h('p', { class: 'sub' }, 'Roda qualquer SQL como root. Ctrl+Enter executa. Dá pra mandar várias instruções separadas por ;'),
    h('div', { class: 'row', style: 'margin-bottom:10px' }, h('span', { class: 'sub', style: 'margin:0' }, 'Banco:'), dbSel, h('div', { class: 'spacer' }),
      h('button', { class: 'btn primary', onclick: runIt }, '▶ Executar')),
    ta,
    resBox
  );
}

async function viewLogs() {
  S.logs = await call('getLogs');
  const pre = h('pre', { class: 'logs', id: 'logbox' }, S.logs.join('\n') || 'Nada ainda.');
  setTimeout(() => (pre.scrollTop = pre.scrollHeight));
  return h('div', {}, h('h1', {}, 'Logs'), h('p', { class: 'sub' }, 'O que o MariaDB tá falando.'), pre);
}

async function busyCall(method, arg, okMsg) {
  S.busy = true; render();
  try { S.server = await safe(() => call(method, arg), okMsg); } catch {}
  S.busy = false; await refreshState(); render();
}

function upnpRow(s) {
  const u = s.upnp || { status: 'off' };
  let desc;
  if (!u.enabled) desc = 'Pede pro teu roteador abrir a porta, pra PCs ligados no modem principal ou em outro roteador também entrarem. Útil quando o PC tá atrás de um segundo roteador.';
  else if (u.status === 'opening') desc = 'Conversando com o roteador...';
  else if (u.status === 'open') desc = h('span', {}, 'Aberto! PCs da rede principal entram por ', h('code', { style: 'color:var(--green)' }, `${u.externalIp}:${s.port}`), '. A porta fecha sozinha quando tu desliga o servidor.');
  else if (u.status === 'error') desc = h('span', { style: 'color:#ffc0c0' }, u.error, u.publicIp ? '' : ' Confere se o UPnP tá ligado no painel do roteador.');
  else desc = 'Vai abrir assim que o servidor ligar.';
  return h('div', { class: 'user' },
    h('div', { style: 'flex:1' }, h('b', {}, 'Abrir pro resto da casa (UPnP) '), u.status === 'open' ? h('span', { class: 'chip green' }, 'aberto') : '',
      h('div', { class: 'sub', style: 'margin:4px 0 0' }, desc)),
    u.enabled && u.status === 'error' && !u.publicIp ? h('button', { class: 'btn sm', onclick: () => busyCall('retryUpnp') }, 'Tentar de novo') : '',
    h('input', { type: 'checkbox', checked: !!u.enabled, disabled: S.busy, onchange: (e) => busyCall('setUpnp', e.target.checked, e.target.checked ? null : 'Porta fechada no roteador') })
  );
}

function viewConfig() {
  const s = S.server;
  const port = h('input', { class: 'input', style: 'width:120px', value: s.port, type: 'number' });
  let showPw = false;
  const pwEl = h('code', {}, '••••••••••••');
  return h('div', {},
    h('h1', {}, 'Configurações'),
    h('p', { class: 'sub' }, 'Mudar essas coisas reinicia o servidor rapidinho.'),
    h('div', { class: 'list', style: 'max-width:720px' },
      h('div', { class: 'user' },
        h('div', { style: 'flex:1' }, h('b', {}, 'Aceitar conexões da rede'),
          h('div', { class: 'sub', style: 'margin:4px 0 0' }, s.network
            ? h('span', {}, 'Ligado. PCs na mesma rede que este entram por ',
                (s.lanIps || []).map((i, n) => h('span', {}, n ? ' ou ' : '', h('code', {}, `${i.address}:${s.port}`), dev() ? ` (${i.name})` : '')),
                '. Só usuários marcados como "De outros PCs" conseguem.')
            : 'Desligado. Só programas deste PC conseguem usar o banco (mais seguro).')),
        h('input', { type: 'checkbox', checked: s.network, disabled: S.busy, onchange: (e) => busyCall('setNetwork', e.target.checked, e.target.checked ? 'Agora aceita conexões da rede' : 'Só deste PC agora') })
      ),
      upnpRow(s),
      s.platform === 'win32' && s.network ? h('div', { class: 'user' },
        h('div', { style: 'flex:1' }, h('b', {}, 'Firewall do Windows'),
          h('div', { class: 'sub', style: 'margin:4px 0 0' }, 'Se outro PC não conseguir conectar, quase sempre é o firewall. Esse botão libera a porta (o Windows vai pedir permissão).')),
        h('button', { class: 'btn', onclick: () => busyCall('allowFirewall', undefined, 'Firewall liberado!') }, '🛡 Liberar porta')
      ) : '',
      h('div', { class: 'user' },
        h('div', { style: 'flex:1' }, h('b', {}, 'Porta'), h('div', { class: 'sub', style: 'margin:4px 0 0' }, 'A padrão do MySQL é 3306. Só muda se der conflito.')),
        port,
        h('button', { class: 'btn', onclick: async () => {
          S.busy = true; render();
          try { S.server = await safe(() => call('setPort', port.value), 'Porta alterada'); } catch {}
          S.busy = false; await refreshState(); render();
        } }, 'Salvar')
      ),
      dev() ? h('div', { class: 'user' },
        h('div', { style: 'flex:1' }, h('b', {}, 'Senha do root'), h('div', { class: 'sub', style: 'margin:4px 0 0' }, pwEl)),
        h('button', { class: 'btn ghost sm', onclick: () => { showPw = !showPw; pwEl.textContent = showPw ? s.rootPassword : '••••••••••••'; } }, '👁'),
        h('button', { class: 'btn ghost sm', onclick: () => copy(s.rootPassword) }, '📋')
      ) : '',
      h('div', { class: 'user' },
        h('div', { style: 'flex:1;min-width:0' }, h('b', {}, 'Onde ficam os dados'), h('div', { class: 'sub', style: 'margin:4px 0 0;word-break:break-all' }, s.dataDir)),
        h('button', { class: 'btn', onclick: () => call('openDataFolder') }, 'Abrir pasta')
      ),
      dev() ? h('div', { class: 'user' },
        h('div', { style: 'flex:1;min-width:0' }, h('b', {}, 'Motor'), h('div', { class: 'sub', style: 'margin:4px 0 0;word-break:break-all' }, s.binDir || 'não instalado'))
      ) : ''
    )
  );
}

// ---------- render ----------
let renderToken = 0;
async function render() {
  const token = ++renderToken;
  renderTop();
  renderSide();
  const main = $('#main');
  let content;
  try {
    const s = S.server;
    if (!s.installed) content = viewSetup();
    else if (!online() && !['config', 'logs'].includes(S.view)) content = viewOffline();
    else {
      const views = { home: viewHome, db: viewDb, table: viewTable, users: viewUsers, connect: viewConnect, sql: viewSql, logs: viewLogs, config: viewConfig };
      if (!dev() && ['sql', 'logs'].includes(S.view)) S.view = 'home';
      content = await (views[S.view] || viewHome)();
    }
  } catch (e) {
    content = h('div', { class: 'note err' }, e.message);
  }
  if (token !== renderToken) return; // chegou outro render no meio
  fill(main, content);
}

// ---------- início ----------
document.querySelectorAll('#mode button').forEach((b) => b.addEventListener('click', () => {
  S.mode = b.dataset.mode;
  localStorage.setItem('ez-mode', S.mode);
  render();
}));
$('#power').addEventListener('click', togglePower);

window.ez.on('state', async (s) => {
  const was = S.server && S.server.state;
  S.server = s;
  if (S.busy) return renderTop();
  if (was !== s.state) {
    if (s.state === 'running') await refreshDbs();
    render();
  } else if (['config', 'connect'].includes(S.view)) render(); // ex: UPnP abriu/falhou
});
window.ez.on('log', (l) => {
  S.logs.push(l);
  const box = document.getElementById('logbox');
  if (box) {
    box.textContent += (box.textContent ? '\n' : '') + l;
    box.scrollTop = box.scrollHeight;
  }
});
let lastProgressDraw = 0;
window.ez.on('progress', (p) => {
  S.progress = p;
  const now = Date.now();
  if (p.phase === 'download' && now - lastProgressDraw < 200) return; // não redesenha a cada pedacinho
  lastProgressDraw = now;
  if (!S.server.installed) render();
});

(async () => {
  await refreshState();
  render();
  // liga sozinho se já tá instalado
  if (S.server.installed && S.server.state === 'stopped') togglePower();
})();
