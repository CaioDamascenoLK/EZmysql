// EZmysql - tudo que mexe dentro do banco (bancos, tabelas, linhas, usuários, SQL).

const mysql = require('mysql2/promise');

const SYSTEM_DBS = ['information_schema', 'mysql', 'performance_schema', 'sys'];
const SYSTEM_USERS = ['root', 'mariadb.sys', 'mysql', 'PUBLIC', ''];

// tipos "de gente" -> tipos do MySQL
const TYPES = {
  texto: 'VARCHAR(255)',
  texto_longo: 'TEXT',
  inteiro: 'INT',
  decimal: 'DECIMAL(12,2)',
  data: 'DATE',
  data_hora: 'DATETIME',
  sim_nao: 'TINYINT(1)'
};

const LEVELS = {
  ler: 'SELECT',
  editar: 'SELECT, INSERT, UPDATE, DELETE',
  tudo: 'ALL PRIVILEGES'
};

const NAME_RE = /^[A-Za-z0-9_]{1,64}$/;
function checkName(n, what = 'nome') {
  if (!NAME_RE.test(n || '')) throw new Error(`O ${what} "${n}" não vale. Usa só letras sem acento, números e _ (até 64).`);
  return n;
}
const id = (n) => mysql.escapeId(n);

const FRIENDLY = {
  ER_DB_CREATE_EXISTS: 'Já existe um banco com esse nome.',
  ER_TABLE_EXISTS_ERROR: 'Já existe uma tabela com esse nome.',
  ER_DUP_ENTRY: 'Já existe uma linha com esse valor (ele precisa ser único).',
  ER_DUP_FIELDNAME: 'Já existe uma coluna com esse nome.',
  ER_CANNOT_USER: 'Não deu pra criar/apagar esse usuário (talvez ele já exista).',
  ER_TRUNCATED_WRONG_VALUE: 'Esse valor não combina com o tipo da coluna.',
  ER_TRUNCATED_WRONG_VALUE_FOR_FIELD: 'Esse valor não combina com o tipo da coluna.',
  WARN_DATA_TRUNCATED: 'Esse valor não combina com o tipo da coluna.',
  ER_BAD_NULL_ERROR: 'Essa coluna não pode ficar vazia.',
  ECONNREFUSED: 'O servidor tá desligado.'
};
function friendly(e) {
  const msg = FRIENDLY[e.code];
  if (msg) {
    const err = new Error(msg);
    err.detail = e.message;
    return err;
  }
  return e;
}

class Db {
  constructor(server) {
    this.server = server;
    this.pool = null;
    this.poolPort = null;
  }

  _pool() {
    const port = this.server.config.port;
    if (!this.pool || this.poolPort !== port) {
      if (this.pool) this.pool.end().catch(() => {});
      this.pool = mysql.createPool({ ...this.server.connOptions(), connectionLimit: 4 });
      this.poolPort = port;
    }
    return this.pool;
  }
  async close() {
    if (this.pool) await this.pool.end().catch(() => {});
    this.pool = null;
  }
  async q(sql, params) {
    try {
      const [rows] = await this._pool().query(sql, params);
      return rows;
    } catch (e) {
      throw friendly(e);
    }
  }

  // ---------- bancos ----------
  async listDatabases() {
    const rows = await this.q(
      `SELECT s.SCHEMA_NAME AS name,
              (SELECT COUNT(*) FROM information_schema.TABLES t WHERE t.TABLE_SCHEMA = s.SCHEMA_NAME) AS tables
       FROM information_schema.SCHEMATA s ORDER BY s.SCHEMA_NAME`
    );
    return rows.filter((r) => !SYSTEM_DBS.includes(r.name)).map((r) => ({ name: r.name, tables: Number(r.tables) }));
  }
  async createDatabase(name) {
    await this.q(`CREATE DATABASE ${id(checkName(name, 'nome do banco'))} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  }
  async dropDatabase(name) {
    if (SYSTEM_DBS.includes(name)) throw new Error('Esse banco é do sistema, não dá pra apagar.');
    await this.q(`DROP DATABASE ${id(name)}`);
  }

  // ---------- tabelas ----------
  async listTables(db) {
    const rows = await this.q(
      `SELECT TABLE_NAME AS name, TABLE_ROWS AS approxRows
       FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
      [db]
    );
    const out = [];
    for (const r of rows) {
      const [c] = await this.q(`SELECT COUNT(*) AS n FROM ${id(db)}.${id(r.name)}`);
      out.push({ name: r.name, rows: Number(c.n) });
    }
    return out;
  }
  async createTable(db, name, columns = []) {
    checkName(name, 'nome da tabela');
    const defs = ['`id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY'];
    for (const c of columns) {
      checkName(c.name, 'nome da coluna');
      if (c.name.toLowerCase() === 'id') throw new Error('A coluna "id" já é criada sozinha.');
      const t = TYPES[c.type];
      if (!t) throw new Error(`Tipo desconhecido: ${c.type}`);
      defs.push(`${id(c.name)} ${t} ${c.type === 'sim_nao' ? 'NOT NULL DEFAULT 0' : 'NULL'}`);
    }
    await this.q(`CREATE TABLE ${id(db)}.${id(name)} (${defs.join(', ')}) CHARACTER SET utf8mb4`);
  }
  async dropTable(db, table) {
    await this.q(`DROP TABLE ${id(db)}.${id(table)}`);
  }
  async addColumn(db, table, name, type) {
    checkName(name, 'nome da coluna');
    const t = TYPES[type];
    if (!t) throw new Error(`Tipo desconhecido: ${type}`);
    await this.q(`ALTER TABLE ${id(db)}.${id(table)} ADD COLUMN ${id(name)} ${t} ${type === 'sim_nao' ? 'NOT NULL DEFAULT 0' : 'NULL'}`);
  }
  async dropColumn(db, table, name) {
    await this.q(`ALTER TABLE ${id(db)}.${id(table)} DROP COLUMN ${id(name)}`);
  }

  async getTable(db, table, page = 0, pageSize = 100) {
    const cols = await this.q(
      `SELECT COLUMN_NAME AS name, DATA_TYPE AS dataType, COLUMN_TYPE AS columnType,
              COLUMN_KEY AS keyType, EXTRA AS extra, IS_NULLABLE AS nullable
       FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
      [db, table]
    );
    const columns = cols.map((c) => ({
      name: c.name,
      type: c.columnType,
      kind: kindOf(c.dataType, c.columnType),
      primary: c.keyType === 'PRI',
      auto: /auto_increment/i.test(c.extra),
      nullable: c.nullable === 'YES'
    }));
    const pk = columns.filter((c) => c.primary).map((c) => c.name);
    const [{ n }] = await this.q(`SELECT COUNT(*) AS n FROM ${id(db)}.${id(table)}`);
    const order = pk.length ? ` ORDER BY ${pk.map(id).join(', ')}` : '';
    const rows = await this.q(`SELECT * FROM ${id(db)}.${id(table)}${order} LIMIT ? OFFSET ?`, [pageSize, page * pageSize]);
    return { columns, pk, total: Number(n), page, pageSize, rows: rows.map(cleanRow) };
  }

  _where(pk) {
    const keys = Object.keys(pk || {});
    if (!keys.length) throw new Error('Essa tabela não tem chave primária, então não dá pra editar por aqui. Usa o modo Dev.');
    return { sql: keys.map((k) => `${id(k)} = ?`).join(' AND '), params: keys.map((k) => pk[k]) };
  }
  async updateCell(db, table, pk, column, value) {
    const w = this._where(pk);
    const r = await this.q(`UPDATE ${id(db)}.${id(table)} SET ${id(column)} = ? WHERE ${w.sql} LIMIT 1`, [emptyToNull(value), ...w.params]);
    return r.affectedRows;
  }
  async insertRow(db, table, values = {}) {
    const keys = Object.keys(values).filter((k) => values[k] !== '' && values[k] !== undefined);
    const sql = keys.length
      ? `INSERT INTO ${id(db)}.${id(table)} (${keys.map(id).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`
      : `INSERT INTO ${id(db)}.${id(table)} () VALUES ()`;
    const r = await this.q(sql, keys.map((k) => values[k]));
    return { insertId: r.insertId };
  }
  async deleteRow(db, table, pk) {
    const w = this._where(pk);
    const r = await this.q(`DELETE FROM ${id(db)}.${id(table)} WHERE ${w.sql} LIMIT 1`, w.params);
    return r.affectedRows;
  }

  // ---------- usuários ----------
  async listUsers() {
    const rows = await this.q('SELECT User AS name, Host AS host FROM mysql.user ORDER BY User, Host');
    const users = rows.filter((u) => !SYSTEM_USERS.includes(u.name));
    for (const u of users) {
      const grants = await this.q('SHOW GRANTS FOR ?@?', [u.name, u.host]);
      u.grants = grants.map((g) => Object.values(g)[0]);
      u.summary = summarize(u.grants);
    }
    return users;
  }
  async createUser({ name, password, host = 'localhost', db = '*', level = 'editar' }) {
    checkName(name, 'nome do usuário');
    if (!password || password.length < 4) throw new Error('A senha precisa ter pelo menos 4 caracteres.');
    if (!['localhost', '%'].includes(host)) throw new Error('Acesso inválido.');
    const privs = LEVELS[level];
    if (!privs) throw new Error('Nível de permissão inválido.');
    const target = db === '*' ? '*.*' : `${id(db)}.*`;
    await this.q('CREATE USER ?@? IDENTIFIED BY ?', [name, host, password]);
    try {
      await this.q(`GRANT ${privs} ON ${target} TO ?@?`, [name, host]);
    } catch (e) {
      await this.q('DROP USER ?@?', [name, host]).catch(() => {});
      throw e;
    }
  }
  async dropUser(name, host) {
    if (SYSTEM_USERS.includes(name)) throw new Error('Esse usuário é do sistema.');
    await this.q('DROP USER ?@?', [name, host]);
  }
  async setUserPassword(name, host, password) {
    if (!password || password.length < 4) throw new Error('A senha precisa ter pelo menos 4 caracteres.');
    await this.q('ALTER USER ?@? IDENTIFIED BY ?', [name, host, password]);
  }

  // ---------- SQL livre (modo dev) ----------
  async runSql(sql, db) {
    let conn;
    try {
      conn = await mysql.createConnection({ ...this.server.connOptions(), multipleStatements: true, database: db || undefined });
      const started = Date.now();
      const [res, fields] = await conn.query(sql);
      const ms = Date.now() - started;
      // várias instruções voltam como lista de resultados
      const multi = Array.isArray(fields)
        ? fields.length > 0 && (fields[0] === undefined || Array.isArray(fields[0]))
        : Array.isArray(res);
      const results = [];
      if (multi) res.forEach((r, i) => results.push(normalize(r, fields ? fields[i] : null)));
      else results.push(normalize(res, fields));
      return { ms, results };
    } catch (e) {
      throw friendly(e);
    } finally {
      if (conn) await conn.end().catch(() => {});
    }
  }
}

function normalize(r, fields) {
  if (Array.isArray(r)) {
    const cols = fields ? fields.map((f) => f.name) : r[0] ? Object.keys(r[0]) : [];
    return { type: 'rows', columns: cols, rows: r.map((row) => cols.map((c) => cleanValue(row[c]))) };
  }
  return { type: 'ok', affectedRows: r.affectedRows, insertId: r.insertId, info: r.info || '' };
}
function cleanValue(v) {
  if (Buffer.isBuffer(v)) return `(binário, ${v.length} bytes)`;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return v.toString();
  return v;
}
function cleanRow(row) {
  const o = {};
  for (const k of Object.keys(row)) o[k] = cleanValue(row[k]);
  return o;
}
function emptyToNull(v) {
  return v === '' || v === undefined ? null : v;
}
function kindOf(dataType, columnType) {
  if (columnType === 'tinyint(1)') return 'sim_nao';
  if (['int', 'bigint', 'smallint', 'mediumint', 'tinyint'].includes(dataType)) return 'inteiro';
  if (['decimal', 'float', 'double'].includes(dataType)) return 'decimal';
  if (dataType === 'date') return 'data';
  if (['datetime', 'timestamp'].includes(dataType)) return 'data_hora';
  if (['text', 'mediumtext', 'longtext'].includes(dataType)) return 'texto_longo';
  return 'texto';
}
function summarize(grants) {
  // transforma GRANT ... em algo tipo "Ver e editar · loja"
  const out = [];
  for (const g of grants) {
    const m = g.match(/^GRANT (.+?) ON (.+?) TO/i);
    if (!m) continue;
    const [, privs, on] = m;
    if (/^USAGE$/i.test(privs.trim())) continue;
    let level = 'Personalizado';
    if (/ALL PRIVILEGES/i.test(privs)) level = 'Tudo';
    else if (/^SELECT$/i.test(privs.trim())) level = 'Só ver';
    else if (/SELECT/i.test(privs) && /INSERT/i.test(privs) && /UPDATE/i.test(privs) && /DELETE/i.test(privs)) level = 'Ver e editar';
    const where = on.trim() === '*.*' ? 'todos os bancos' : on.replace(/`/g, '').replace(/\.\*$/, '');
    out.push(`${level} · ${where}`);
  }
  return out.length ? out : ['Sem acesso a nenhum banco'];
}

module.exports = { Db, TYPES };
