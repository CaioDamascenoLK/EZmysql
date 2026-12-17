// EZmysql - conversa com o roteador via UPnP pra abrir a porta sozinho.
// Sem dependências: SSDP (UDP multicast) pra achar o roteador + SOAP (HTTP) pra pedir as coisas.

const dgram = require('dgram');
const http = require('http');
const os = require('os');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const SEARCH_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANPPPConnection:1'
];

// ---------- IPs ----------
function isPrivateIp(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return false;
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
}

// todos os IPv4 do PC, os de rede privada primeiro
function localIps() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) out.push({ name, address: i.address });
    }
  }
  const virtual = /virtual|vmware|vbox|hyper-v|vethernet|docker|wsl|tailscale|zerotier|vpn|loopback/i;
  return out.sort((a, b) => (virtual.test(a.name) - virtual.test(b.name)) || (isPrivateIp(b.address) - isPrivateIp(a.address)));
}

// ---------- SSDP ----------
function discover(timeout = 3000) {
  return new Promise((resolve) => {
    const found = new Set();
    const sockets = [];
    const ips = localIps().map((i) => i.address);
    if (!ips.length) ips.push('0.0.0.0');
    for (const ip of ips) {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sockets.push(sock);
      sock.on('error', () => {});
      sock.on('message', (msg) => {
        const m = msg.toString().match(/^location:\s*(.+)$/im);
        if (m) found.add(m[1].trim());
      });
      sock.bind(0, ip, () => {
        for (const st of SEARCH_TARGETS) {
          const req = [
            'M-SEARCH * HTTP/1.1',
            `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
            'MAN: "ssdp:discover"',
            'MX: 2',
            `ST: ${st}`,
            '', ''
          ].join('\r\n');
          sock.send(req, SSDP_PORT, SSDP_ADDR, () => {});
        }
      });
    }
    setTimeout(() => {
      sockets.forEach((s) => { try { s.close(); } catch {} });
      resolve([...found]);
    }, timeout);
  });
}

// ---------- HTTP simples (roteador é sempre http) ----------
function request(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request(
      { hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, method, headers, timeout: 5000 },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data, localAddress: req.socket && req.socket.localAddress }));
      }
    );
    req.on('timeout', () => req.destroy(new Error('O roteador demorou demais pra responder.')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${name}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i'));
  return m ? m[1].trim() : null;
};
const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// lê a descrição do roteador e acha o serviço que abre portas
async function readGateway(location) {
  const res = await request(location);
  if (res.status !== 200) throw new Error(`Descrição do roteador respondeu ${res.status}`);
  const base = tag(res.body, 'URLBase') || location;
  const services = res.body.match(/<service>[\s\S]*?<\/service>/gi) || [];
  for (const s of services) {
    const type = tag(s, 'serviceType') || '';
    if (/WANIPConnection|WANPPPConnection/.test(type)) {
      return {
        location,
        serviceType: type,
        controlUrl: new URL(tag(s, 'controlURL'), base).toString(),
        localAddress: res.localAddress
      };
    }
  }
  throw new Error('Achei o roteador, mas ele não oferece abrir portas.');
}

async function soap(gw, action, args = {}) {
  const body =
    '<?xml version="1.0"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${gw.serviceType}">` +
    Object.entries(args).map(([k, v]) => `<${k}>${xmlEscape(v)}</${k}>`).join('') +
    `</u:${action}></s:Body></s:Envelope>`;
  const res = await request(gw.controlUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset="utf-8"',
      'Content-Length': Buffer.byteLength(body),
      SOAPAction: `"${gw.serviceType}#${action}"`
    },
    body
  });
  if (res.status !== 200) {
    const code = tag(res.body, 'errorCode');
    const desc = tag(res.body, 'errorDescription');
    const err = new Error(`O roteador recusou (${action}${code ? ` ${code}` : ''}${desc ? `: ${desc}` : ''})`);
    err.upnpCode = code ? Number(code) : null;
    throw err;
  }
  return res.body;
}

// ---------- o que o app usa ----------
class Upnp {
  constructor() {
    this.gw = null;
    this.mapping = null; // { port, lease }
  }

  async findGateway() {
    if (this.gw) return this.gw;
    const locations = process.env.EZ_UPNP_LOCATION ? [process.env.EZ_UPNP_LOCATION] : await discover();
    if (!locations.length) {
      throw new Error('Nenhum roteador respondeu. O UPnP pode estar desligado no painel do roteador.');
    }
    let lastErr;
    for (const loc of locations) {
      try {
        this.gw = await readGateway(loc);
        return this.gw;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr;
  }

  async externalIp() {
    const gw = await this.findGateway();
    return tag(await soap(gw, 'GetExternalIPAddress'), 'NewExternalIPAddress');
  }

  // abre a porta e devolve o IP pelo qual os outros PCs entram
  async open(port, description = 'EZmysql') {
    const gw = await this.findGateway();
    const ext = await this.externalIp();
    if (!ext || !isPrivateIp(ext)) {
      const err = new Error(
        `O roteador tá ligado direto na internet (IP ${ext || 'desconhecido'}). Abrir a porta aqui deixaria teu banco aberto pro mundo inteiro, então eu não abri.`
      );
      err.publicIp = true;
      throw err;
    }
    const internalClient = gw.localAddress;
    const add = (lease) =>
      soap(gw, 'AddPortMapping', {
        NewRemoteHost: '',
        NewExternalPort: port,
        NewProtocol: 'TCP',
        NewInternalPort: port,
        NewInternalClient: internalClient,
        NewEnabled: 1,
        NewPortMappingDescription: description,
        NewLeaseDuration: lease
      });
    let lease = 0;
    try {
      await add(0);
    } catch (e) {
      // alguns roteadores não aceitam "pra sempre", aí vai de 1h e o app renova
      if (e.upnpCode === 718) throw new Error(`A porta ${port} já tá aberta no roteador pra outro aparelho. Troca a porta nas Configurações.`);
      lease = 3600;
      await add(lease);
    }
    this.mapping = { port, lease };
    return { externalIp: ext, localIp: internalClient, lease, gateway: new URL(gw.location).hostname };
  }

  async close() {
    if (!this.mapping || !this.gw) return;
    const { port } = this.mapping;
    this.mapping = null;
    await soap(this.gw, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'TCP' });
  }

  reset() {
    this.gw = null;
  }
}

module.exports = { Upnp, localIps, isPrivateIp, discover };
