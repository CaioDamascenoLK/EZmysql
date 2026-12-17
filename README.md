# EZmysql

Transforma teu PC num servidor MySQL com um clique. Feito pra quem programa, mas simples o bastante pra qualquer pessoa entender.

Por baixo dos panos ele usa o **MariaDB** (o MySQL de código aberto, compatível com tudo que fala MySQL). O app baixa e guarda o MariaDB dentro da própria pasta dele, então não instala serviço nenhum no Windows nem bagunça o PC.

## O que ele faz

- **Liga e desliga** o servidor com um botão (e desliga direitinho quando tu fecha o app)
- **Bancos e tabelas** criados pela interface, com tipos "de gente": Texto, Número, Data, Sim/Não...
- **Tabelas como planilha**: clica na célula, edita, salva sozinho
- **Usuários com permissão fácil**: "Só ver", "Ver e editar" ou "Tudo", só deste PC ou da rede
- **Como conectar**: código pronto pra copiar (.env, Node, PHP, Python, Java, URL)
- **Modo Dev**: console SQL, logs do servidor, senha do root, tipos reais das colunas
- **Acesso pela rede** com um toggle, mostrando todos os IPs do PC
- **Abrir pro resto da casa (UPnP)**: pede pro roteador abrir a porta sozinho, pra quando o PC tá atrás de um segundo roteador (double NAT). Fecha a porta quando o servidor desliga. Se o roteador estiver direto na internet, ele se recusa a abrir, pra não expor o banco pro mundo
- **Liberar o firewall do Windows** com um botão

## Rodando

```bash
npm install
npm start
```

Na primeira vez, no Windows, ele baixa o MariaDB 11.4 LTS (~90 MB) e prepara tudo. No Linux/Mac ele usa o MariaDB instalado no sistema (ou tu aponta a pasta).

Pra gerar o instalador do Windows:

```bash
npm run dist
```

## Testes

```bash
npm test
```

O `test/upnp.test.js` sobe um roteador UPnP falso e testa abrir/fechar porta, roteador que não aceita porta permanente e a trava de segurança.

O backend liga um MariaDB de verdade numa pasta temporária e testa banco, tabela, linhas, usuários (inclusive se o "Só ver" realmente não consegue escrever), console SQL e liga/desliga.

## Onde ficam as coisas

Tudo fica em `%APPDATA%/EZmysql/ezmysql/`:

- `mariadb/` o motor
- `data/` teus dados
- `config.json` porta, senha do root, etc.

Dá pra usar outra pasta com a variável `EZ_DATA_DIR` (bom pra rodar de um pendrive).

## Estrutura

```
src/
  main.js     processo do Electron + ponte com a interface
  preload.js  expõe window.ez pra interface
  server.js   baixa, prepara, liga e desliga o MariaDB
  db.js       bancos, tabelas, linhas, usuários, SQL
renderer/
  index.html, style.css, app.js   interface em HTML/CSS/JS puro
test/
  backend.test.js
```

## Lançar versão nova

Tem um robô (GitHub Actions) que faz a release sozinho. É só rodar:

```bash
npm run release         # 0.1.0 -> 0.1.1 (correção)
npm run release:minor   # 0.1.0 -> 0.2.0 (coisa nova)
npm run release:major   # 0.1.0 -> 1.0.0 (mudança grande)
```

Isso sobe a versão no `package.json`, cria a tag e dá push. Aí o robô roda os testes, gera o instalador `EZmysql-Setup-x.y.z.exe` e publica na aba Releases do GitHub.
