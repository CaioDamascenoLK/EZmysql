// EZmysql - cuida do processo do MariaDB: baixar, preparar, ligar e desligar.
// Não depende do Electron, então dá pra testar com Node puro.

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const crypto = require('crypto');
const EventEmitter = require('events');
const mysql = require('mysql2/promise');
const { Upnp, localIps } = require('./upnp');

const IS_WIN = process.platform === 'win32';
const MARIADB_VERSION = '11.4.9'; // LTS
const ZIP_NAME = `mariadb-${MARIADB_VERSION}-winx64.zip`;
const MIRRORS = [
  `https://archive.mariadb.org/mariadb-${MARIADB_VERSION}/winx64-packages/${ZIP_NAME}`,
  `https://ftp.nl.freebsd.org/pub/db/mariadb/mariadb-${MARIADB_VERSION}/winx64-packages/${ZIP_NAME}`
];

const exe = (name) => (IS_WIN ? name + '.exe' : name);
const fwd = (p) => p.replace(/\\/g, '/'); // caminhos no .cnf com barra normal
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 10 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.message += '\n' + (stderr || stdout || '');
        return reject(err);
      }
      resolve({ stdout, stderr });
    });
  });
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '0.0.0.0');
  });
}

class ServerManager extends EventEmitter {
  constructor(baseDir) {
    super();
    this.baseDir = baseDir;
    this.paths = {
      config: path.join(baseDir, 'config.json'),
      engine: path.join(baseDir, 'mariadb'),
      data: path.join(baseDir, 'data'),
      cnf: path.join(baseDir, 'ezmysql.cnf'),
      tmp: path.join(baseDir, 'tmp')
    };
    fs.mkdirSync(baseDir, { recursive: true });
    this.config = this._loadConfig();
    this.proc = null;
    this.state = 'stopped'; // stopped | starting | running | stopping | error
    this.logs = [];
    this.upnp = new Upnp();
    this.upnpState = { status: 'off' }; // off | opening | open | error
    this.renewTimer = null;
  }

  // ---------- config ----------
  _loadConfig() {
    const defaults = {
      port: 3306,
      rootPassword: crypto.randomBytes(12).toString('base64url'),
      network: false,
      upnp: false,
      binDir: null,
      initialized: false,
      rootPasswordSet: false
    };
    try {
      return { ...defaults, ...JSON.parse(fs.readFileSync(this.paths.config, 'utf8')) };
    } catch {
      fs.writeFileSync(this.paths.config, JSON.stringify(defaults, null, 2));
      return defaults;
    }
  }
  _saveConfig() {
    fs.writeFileSync(this.paths.config, JSON.stringify(this.config, null, 2));
  }

  log(line) {
    const entry = `[${new Date().toLocaleTimeString('pt-BR')}] ${line}`;
    this.logs.push(entry);
    if (this.logs.length > 1000) this.logs.shift();
    this.emit('log', entry);
  }
  _setState(s, error) {
    this.state = s;
    this.lastError = error || null;
    this.emit('state', this.getState());
  }

  // ---------- onde tá o MariaDB ----------
  _serverBinIn(dir) {
    for (const n of ['mariadbd', 'mysqld']) {
      const p = path.join(dir, exe(n));
      if (fs.existsSync(p)) return p;
    }
    return null;
  }
  findBinDir() {
    const candidates = [];
    if (this.config.binDir) candidates.push(this.config.binDir);
    if (fs.existsSync(this.paths.engine)) {
      for (const d of fs.readdirSync(this.paths.engine)) candidates.push(path.join(this.paths.engine, d, 'bin'));
    }
    if (!IS_WIN) candidates.push('/usr/sbin', '/usr/bin', '/usr/local/mysql/bin', '/opt/homebrew/bin', '/usr/local/bin');
    return candidates.find((d) => this._serverBinIn(d)) || null;
  }
  _tool(name) {
    // install-db fica em bin/ no Windows e em /usr/bin no Linux
    const bin = this.findBinDir();
    const dirs = [bin, path.dirname(bin), '/usr/bin', '/usr/local/bin'].filter(Boolean);
    for (const d of dirs) {
      for (const n of [`mariadb-${name}`, `mysql_${name.replace(/-/g, '_')}`]) {
        const p = path.join(d, exe(n));
        if (fs.existsSync(p)) return p;
      }
    }
    return null;
  }
  isInstalled() {
    return !!this.findBinDir();
  }

  async useExistingFolder(dir) {
    const tries = [dir, path.join(dir, 'bin')];
    const found = tries.find((d) => this._serverBinIn(d));
    if (!found) throw new Error('Não achei o mariadbd ou mysqld nessa pasta. Escolhe a pasta do MariaDB/MySQL (a que tem a pasta "bin").');
    this.config.binDir = found;
    this._saveConfig();
    this.log(`Usando MariaDB/MySQL de ${found}`);
    return this.getState();
  }

  // ---------- download (Windows) ----------
  async download(onProgress = () => {}) {
    if (!IS_WIN) throw new Error('O download automático é só pro Windows. No Linux/Mac, instala o MariaDB pelo gerenciador de pacotes.');
    fs.mkdirSync(this.paths.tmp, { recursive: true });
    const zipPath = path.join(this.paths.tmp, ZIP_NAME);
    let lastErr;
    for (const url of MIRRORS) {
      try {
        this.log(`Baixando ${url}`);
        const res = await fetch(url, { redirect: 'follow' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const total = Number(res.headers.get('content-length')) || 0;
        const out = fs.createWriteStream(zipPath);
        let done = 0;
        const reader = res.body.getReader();
        for (;;) {
          const { value, done: end } = await reader.read();
          if (end) break;
          done += value.length;
          if (!out.write(value)) await new Promise((r) => out.once('drain', r));
          onProgress({ phase: 'download', done, total });
        }
        await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        this.log(`Falhou (${e.message}), tentando outro espelho...`);
      }
    }
    if (lastErr) throw new Error('Não consegui baixar o MariaDB. Confere tua internet. (' + lastErr.message + ')');

    onProgress({ phase: 'extract' });
    this.log('Extraindo...');
    fs.mkdirSync(this.paths.engine, { recursive: true });
    // tar vem no Windows 10+ e abre .zip
    await run('tar', ['-xf', zipPath, '-C', this.paths.engine]);
    fs.rmSync(zipPath, { force: true });
    if (!this.isInstalled()) throw new Error('Extraí o arquivo mas não achei o servidor dentro dele.');
    this.log('MariaDB pronto!');
    onProgress({ phase: 'done' });
    return this.getState();
  }

  // ---------- preparar a pasta de dados ----------
  _rootArgs() {
    return !IS_WIN && process.getuid && process.getuid() === 0 ? ['--user=root'] : [];
  }
  async initialize() {
    if (fs.existsSync(path.join(this.paths.data, 'mysql'))) {
      this.config.initialized = true;
      this._saveConfig();
      return;
    }
    const tool = this._tool('install-db');
    if (!tool) throw new Error('Não achei o mariadb-install-db.');
    fs.mkdirSync(this.paths.data, { recursive: true });
    this.log('Preparando a pasta de dados (só na primeira vez)...');
    if (IS_WIN) {
      await run(tool, [`--datadir=${this.paths.data}`, `--password=${this.config.rootPassword}`, `--port=${this.config.port}`]);
      this.config.rootPasswordSet = true;
    } else {
      const bin = this.findBinDir();
      const basedir = path.dirname(bin);
      const args = ['--no-defaults', `--datadir=${this.paths.data}`, '--auth-root-authentication-method=normal', '--skip-test-db', ...this._rootArgs()];
      if (!['/usr', '/usr/local'].includes(basedir)) args.push(`--basedir=${basedir}`);
      await run(tool, args);
    }
    this.config.initialized = true;
    this._saveConfig();
    this.log('Pasta de dados pronta.');
  }

  _writeCnf() {
    const lines = [
      '[mysqld]',
      `datadir=${fwd(this.paths.data)}`,
      `port=${this.config.port}`,
      `bind-address=${this.config.network ? '0.0.0.0' : '127.0.0.1'}`,
      'character-set-server=utf8mb4',
      'collation-server=utf8mb4_unicode_ci',
      `pid-file=${fwd(path.join(this.paths.data, 'ezmysql.pid'))}`
    ];
    if (!IS_WIN) lines.push(`socket=${this.socketPath()}`);
    fs.writeFileSync(this.paths.cnf, lines.join('\n') + '\n');
  }
  socketPath() {
    return IS_WIN ? null : path.join(this.paths.data, 'mysql.sock');
  }

  connOptions(extra = {}) {
    return {
      host: '127.0.0.1',
      port: this.config.port,
      user: 'root',
      password: this.config.rootPassword,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      ...extra
    };
  }
  async _canConnect() {
    try {
      const c = await mysql.createConnection({ ...this.connOptions(), connectTimeout: 1500 });
      await c.end();
      return true;
    } catch {
      return false;
    }
  }

  // ---------- ligar / desligar ----------
  async start() {
    if (this.state === 'running' || this.state === 'starting') return this.getState();
    if (!this.isInstalled()) throw new Error('O MariaDB ainda não tá instalado.');
    this._setState('starting');
    try {
      if (!this.config.initialized) await this.initialize();

      // sobrou um servidor nosso ligado de outra vez? então adota ele
      if (this.config.rootPasswordSet && (await this._canConnect())) {
        this.log('O servidor já estava ligado, reconectei nele.');
        await this._removeAnonymousUsers();
        this._setState('running');
        if (this.config.upnp) await this._openUpnp();
        return this.getState();
      }

      if (!(await portFree(this.config.port))) {
        const old = this.config.port;
        let p = old + 1;
        while (!(await portFree(p)) && p < old + 50) p++;
        this.config.port = p;
        this._saveConfig();
        this.log(`A porta ${old} já tá em uso por outro programa, usando a ${p}.`);
      }

      this._writeCnf();
      const bin = this._serverBinIn(this.findBinDir());
      const args = [`--defaults-file=${this.paths.cnf}`, ...this._rootArgs()];
      if (IS_WIN) args.push('--console');
      this.log(`Ligando ${path.basename(bin)} na porta ${this.config.port}...`);
      const proc = spawn(bin, args, { windowsHide: true });
      this.proc = proc;
      const onData = (d) => d.toString().split(/\r?\n/).filter(Boolean).forEach((l) => this.log(l));
      proc.stdout.on('data', onData);
      proc.stderr.on('data', onData);
      let exited = false;
      proc.on('exit', (code) => {
        exited = true;
        this.proc = null;
        this.log(`Servidor parou (código ${code}).`);
        if (this.state === 'running') this._setState('error', 'O servidor fechou sozinho. Dá uma olhada nos logs.');
        else if (this.state !== 'starting') this._setState('stopped');
      });

      // espera aceitar conexão
      const deadline = Date.now() + 40000;
      let ok = false;
      while (Date.now() < deadline && !exited) {
        if (await this._tryFirstConnect()) { ok = true; break; }
        await sleep(400);
      }
      if (!ok) {
        if (!exited) proc.kill();
        throw new Error('O servidor não ligou. Olha os logs pra ver o motivo.');
      }
      await this._removeAnonymousUsers();
      this._setState('running');
      this.log('Servidor online!');
      if (this.config.upnp) await this._openUpnp();
      return this.getState();
    } catch (e) {
      this._setState('error', e.message);
      throw e;
    }
  }

  // O MariaDB pode nascer com usuários anônimos (sem nome). Além de ser brecha de segurança,
  // eles "roubam" o login de quem conecta pelo localhost com usuário criado pra '%'
  // (dá "Access denied" mesmo com a senha certa). Então some com eles.
  async _removeAnonymousUsers() {
    let c;
    try {
      c = await mysql.createConnection({ ...this.connOptions(), connectTimeout: 3000 });
      const [rows] = await c.query("SELECT Host FROM mysql.user WHERE User = ''");
      for (const r of rows) await c.query('DROP USER ?@?', ['', r.Host]);
      if (rows.length) this.log(`Removi ${rows.length} usuário(s) anônimo(s) (brecha de segurança do MariaDB).`);
    } catch (e) {
      this.log('Não consegui conferir usuários anônimos: ' + e.message);
    } finally {
      if (c) await c.end().catch(() => {});
    }
  }

  // No Linux o root nasce sem senha: entra pelo socket e coloca a senha.
  async _tryFirstConnect() {
    if (this.config.rootPasswordSet) return this._canConnect();
    try {
      const c = await mysql.createConnection({ socketPath: this.socketPath(), user: 'root', connectTimeout: 1500 });
      const [rows] = await c.query("SELECT Host FROM mysql.user WHERE User='root'");
      for (const r of rows) {
        await c.query('ALTER USER ?@? IDENTIFIED BY ?', ['root', r.Host, this.config.rootPassword]);
      }
      await c.end();
      this.config.rootPasswordSet = true;
      this._saveConfig();
      this.log('Senha do root configurada.');
      return this._canConnect();
    } catch {
      return false;
    }
  }

  async stop() {
    if (this.state === 'stopped') return this.getState();
    this._setState('stopping');
    await this._closeUpnp();
    this.log('Desligando...');
    try {
      const c = await mysql.createConnection({ ...this.connOptions(), connectTimeout: 2000 });
      await c.query('SHUTDOWN');
      await c.end().catch(() => {});
    } catch (e) {
      this.log('Não consegui pedir pra desligar com calma: ' + e.message);
    }
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (this.proc === null && !(await this._canConnect())) break;
      await sleep(300);
    }
    if (this.proc) {
      this.log('Forçando o fechamento...');
      this.proc.kill();
    }
    this._setState('stopped');
    return this.getState();
  }

  async restart() {
    await this.stop();
    return this.start();
  }

  async setPort(port) {
    port = Number(port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Porta tem que ser um número entre 1024 e 65535.');
    const wasRunning = this.state === 'running';
    if (wasRunning) await this.stop();
    this.config.port = port;
    this._saveConfig();
    if (wasRunning) await this.start();
    return this.getState();
  }

  async setNetwork(on) {
    const wasRunning = this.state === 'running';
    if (wasRunning) await this.stop();
    this.config.network = !!on;
    if (!on) this.config.upnp = false;
    this._saveConfig();
    if (wasRunning) await this.start();
    return this.getState();
  }

  lanIp() {
    const ips = localIps();
    return ips.length ? ips[0].address : null;
  }

  // ---------- UPnP: abrir a porta no roteador ----------
  async _openUpnp() {
    clearTimeout(this.renewTimer);
    this.upnpState = { status: 'opening' };
    this.emit('state', this.getState());
    this.log('Pedindo pro roteador abrir a porta (UPnP)...');
    try {
      const r = await this.upnp.open(this.config.port);
      this.upnpState = { status: 'open', ...r };
      this.log(`Porta ${this.config.port} aberta no roteador. Outros PCs entram por ${r.externalIp}:${this.config.port}`);
      if (r.lease) {
        // renova antes de vencer
        this.renewTimer = setTimeout(() => this.state === 'running' && this._openUpnp(), (r.lease - 300) * 1000);
      }
    } catch (e) {
      this.upnp.reset();
      this.upnpState = { status: 'error', error: e.message, publicIp: !!e.publicIp };
      this.log('UPnP: ' + e.message);
    }
    this.emit('state', this.getState());
  }

  async _closeUpnp() {
    clearTimeout(this.renewTimer);
    if (this.upnpState.status !== 'open') {
      this.upnpState = { status: 'off' };
      return;
    }
    try {
      await this.upnp.close();
      this.log('Porta fechada no roteador.');
    } catch (e) {
      this.log('Não consegui fechar a porta no roteador: ' + e.message);
    }
    this.upnpState = { status: 'off' };
  }

  async setUpnp(on) {
    on = !!on;
    if (on && !this.config.network) await this.setNetwork(true); // precisa aceitar conexões de fora do PC
    this.config.upnp = on;
    this._saveConfig();
    if (this.state === 'running') {
      if (on) await this._openUpnp();
      else await this._closeUpnp();
    }
    return this.getState();
  }

  async retryUpnp() {
    if (this.config.upnp && this.state === 'running') {
      this.upnp.reset();
      await this._openUpnp();
    }
    return this.getState();
  }

  // ---------- firewall do Windows ----------
  async allowFirewall() {
    if (!IS_WIN) throw new Error('Isso é só pro Windows.');
    const port = this.config.port;
    const netsh = `advfirewall firewall add rule name="EZmysql (porta ${port})" dir=in action=allow protocol=TCP localport=${port} profile=private,domain`;
    // pede permissão de admin (aquela janelinha do Windows)
    const ps = `Start-Process -FilePath netsh -ArgumentList '${netsh.replace(/'/g, "''")}' -Verb RunAs -Wait -WindowStyle Hidden`;
    try {
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
    } catch {
      throw new Error('O Windows não deixou (talvez tu tenha clicado em "Não" na janela de permissão).');
    }
    this.log(`Firewall do Windows liberado pra porta ${port} (redes privadas).`);
    return this.getState();
  }

  getState() {
    return {
      state: this.state,
      error: this.lastError || null,
      installed: this.isInstalled(),
      platform: process.platform,
      canDownload: IS_WIN,
      version: MARIADB_VERSION,
      port: this.config.port,
      network: this.config.network,
      lanIp: this.lanIp(),
      lanIps: localIps(),
      upnp: { enabled: this.config.upnp, ...this.upnpState },
      rootPassword: this.config.rootPassword,
      binDir: this.findBinDir(),
      dataDir: this.paths.data
    };
  }
}

module.exports = { ServerManager };
