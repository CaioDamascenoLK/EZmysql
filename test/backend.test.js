// Teste do backend sem Electron: liga um MariaDB de verdade e passa por tudo.
// Uso: npm test   (precisa do MariaDB instalado no sistema ou baixado pelo app)

const path = require('path');
const fs = require('fs');
const assert = require('assert');
const mysql = require('mysql2/promise');
const { ServerManager } = require('../src/server');
const { Db } = require('../src/db');

const base = path.join(__dirname, '..', '.test-data');
fs.rmSync(base, { recursive: true, force: true });

(async () => {
  const server = new ServerManager(base);
  server.config.port = 3399;
  const db = new Db(server);
  const step = (s) => console.log('✔', s);
  try {
    assert.ok(server.isInstalled(), 'MariaDB não encontrado');
    await server.start();
    assert.equal(server.state, 'running');
    step('servidor ligou na porta ' + server.config.port);

    await db.createDatabase('loja');
    await assert.rejects(db.createDatabase('loja'), /Já existe/);
    await assert.rejects(db.createDatabase('nome com espaço'), /não vale/);
    const dbs = await db.listDatabases();
    assert.deepEqual(dbs.map((d) => d.name), ['loja']);
    step('criar/listar banco + erros amigáveis');

    await db.createTable('loja', 'produtos', [
      { name: 'nome', type: 'texto' },
      { name: 'preco', type: 'decimal' },
      { name: 'ativo', type: 'sim_nao' },
      { name: 'criado', type: 'data' }
    ]);
    const { insertId } = await db.insertRow('loja', 'produtos', { nome: 'Teclado', preco: '149.90', ativo: 1, criado: '2026-12-17' });
    await db.insertRow('loja', 'produtos', {});
    await db.updateCell('loja', 'produtos', { id: insertId }, 'nome', 'Teclado Mecânico ção');
    let t = await db.getTable('loja', 'produtos');
    assert.equal(t.total, 2);
    assert.deepEqual(t.pk, ['id']);
    assert.equal(t.rows[0].nome, 'Teclado Mecânico ção');
    assert.equal(t.rows[0].preco, '149.90');
    assert.equal(t.rows[0].criado, '2026-12-17');
    assert.equal(t.columns.find((c) => c.name === 'ativo').kind, 'sim_nao');
    await db.deleteRow('loja', 'produtos', { id: t.rows[1].id });
    await db.addColumn('loja', 'produtos', 'estoque', 'inteiro');
    t = await db.getTable('loja', 'produtos');
    assert.equal(t.total, 1);
    assert.ok(t.columns.some((c) => c.name === 'estoque'));
    const tables = await db.listTables('loja');
    assert.deepEqual(tables, [{ name: 'produtos', rows: 1 }]);
    step('tabela: criar, inserir, editar célula, apagar linha, nova coluna');

    await db.createUser({ name: 'amigo', password: 'segredo123', host: 'localhost', db: 'loja', level: 'ler' });
    const users = await db.listUsers();
    assert.equal(users.length, 1);
    assert.deepEqual(users[0].summary, ['Só ver · loja']);
    const c = await mysql.createConnection({ host: '127.0.0.1', port: server.config.port, user: 'amigo', password: 'segredo123', database: 'loja' });
    const [rows] = await c.query('SELECT nome FROM produtos');
    assert.equal(rows[0].nome, 'Teclado Mecânico ção');
    await assert.rejects(c.query("INSERT INTO produtos (nome) VALUES ('x')"), /denied/);
    await c.end();
    step('usuário só-leitura consegue ler e não consegue escrever');

    let r = await db.runSql('SELECT 1 AS um, 2 AS dois', 'loja');
    assert.equal(r.results.length, 1);
    assert.deepEqual(r.results[0].rows, [[1, 2]]);
    r = await db.runSql("UPDATE produtos SET estoque = 5; SELECT nome, estoque FROM produtos; SELECT COUNT(*) n FROM produtos", 'loja');
    assert.equal(r.results.length, 3);
    assert.equal(r.results[0].type, 'ok');
    assert.equal(r.results[0].affectedRows, 1);
    assert.deepEqual(r.results[1].columns, ['nome', 'estoque']);
    r = await db.runSql('SELECT * FROM produtos WHERE id = -1', 'loja');
    assert.equal(r.results[0].type, 'rows');
    assert.equal(r.results[0].rows.length, 0);
    step('console SQL com uma e várias instruções');

    // usuário "de outros PCs" + usuário anônimo = Access denied com senha certa. O app tem que resolver.
    await db.createUser({ name: 'remoto', password: 'outrasenha1', host: '%', db: 'loja', level: 'editar' });
    await db.q("CREATE USER ''@'localhost'");
    await assert.rejects(mysql.createConnection({ host: '127.0.0.1', port: server.config.port, user: 'remoto', password: 'outrasenha1' }), /Access denied/);
    await db.close();
    await server.restart();
    const c3 = await mysql.createConnection({ host: '127.0.0.1', port: server.config.port, user: 'remoto', password: 'outrasenha1' });
    await c3.end();
    await db.dropUser('remoto', '%');
    step('usuário anônimo é removido ao ligar (senão "De outros PCs" falha no próprio PC)');

    await db.dropUser('amigo', 'localhost');
    await db.dropTable('loja', 'produtos');
    await db.dropDatabase('loja');
    assert.equal((await db.listDatabases()).length, 0);
    step('apagar usuário, tabela e banco');

    await db.close();
    await server.stop();
    assert.equal(server.state, 'stopped');
    step('desligou');

    await server.start();
    assert.equal(server.state, 'running');
    step('religou com a mesma senha do root');
    await server.stop();

    console.log('\nTudo certo 🎉');
  } catch (e) {
    console.error('\n✘ FALHOU:', e);
    console.error(server.logs.slice(-20).join('\n'));
    await db.close();
    await server.stop().catch(() => {});
    process.exit(1);
  }
})();
