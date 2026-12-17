// EZmysql - processo principal do Electron.

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const { ServerManager } = require('./server');
const { Db } = require('./db');

let win;
let server;
let db;
let quitting = false;

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0e121b',
    title: 'EZmysql',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

// tudo que a interface pode chamar
const api = {
  getState: () => server.getState(),
  getLogs: () => server.logs,
  download: () => server.download((p) => send('progress', p)),
  pickFolder: async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Escolhe a pasta do MariaDB ou MySQL', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return server.getState();
    return server.useExistingFolder(r.filePaths[0]);
  },
  start: () => server.start(),
  stop: async () => {
    await db.close();
    return server.stop();
  },
  setPort: async (p) => {
    await db.close();
    return server.setPort(p);
  },
  setNetwork: async (on) => {
    await db.close();
    return server.setNetwork(on);
  },
  setUpnp: async (on) => {
    if (!on || !server.config.network) await db.close();
    return server.setUpnp(on);
  },
  retryUpnp: () => server.retryUpnp(),
  allowFirewall: () => server.allowFirewall(),
  openDataFolder: () => shell.openPath(server.paths.data),

  listDatabases: () => db.listDatabases(),
  createDatabase: (n) => db.createDatabase(n),
  dropDatabase: (n) => db.dropDatabase(n),
  listTables: (d) => db.listTables(d),
  createTable: (d, n, cols) => db.createTable(d, n, cols),
  dropTable: (d, t) => db.dropTable(d, t),
  addColumn: (d, t, n, type) => db.addColumn(d, t, n, type),
  dropColumn: (d, t, n) => db.dropColumn(d, t, n),
  getTable: (d, t, page, size) => db.getTable(d, t, page, size),
  updateCell: (d, t, pk, c, v) => db.updateCell(d, t, pk, c, v),
  insertRow: (d, t, v) => db.insertRow(d, t, v),
  deleteRow: (d, t, pk) => db.deleteRow(d, t, pk),
  listUsers: () => db.listUsers(),
  createUser: (u) => db.createUser(u),
  dropUser: (n, h) => db.dropUser(n, h),
  setUserPassword: (n, h, p) => db.setUserPassword(n, h, p),
  runSql: (sql, d) => db.runSql(sql, d)
};

ipcMain.handle('ez', async (_e, method, args) => {
  const fn = api[method];
  if (!fn) return { ok: false, error: `Método desconhecido: ${method}` };
  try {
    return { ok: true, data: await fn(...(args || [])) };
  } catch (e) {
    return { ok: false, error: e.message, detail: e.detail || null };
  }
});

app.whenReady().then(() => {
  // EZ_DATA_DIR deixa rodar com uma pasta separada (testes, pendrive...)
  server = new ServerManager(process.env.EZ_DATA_DIR || path.join(app.getPath('userData'), 'ezmysql'));
  db = new Db(server);
  server.on('state', (s) => send('state', s));
  server.on('log', (l) => send('log', l));
  createWindow();
});

// desliga o MariaDB direitinho antes de fechar
app.on('before-quit', async (e) => {
  if (quitting || !server || server.state === 'stopped') return;
  e.preventDefault();
  quitting = true;
  try {
    await db.close();
    await server.stop();
  } finally {
    app.quit();
  }
});

app.on('window-all-closed', () => app.quit());
