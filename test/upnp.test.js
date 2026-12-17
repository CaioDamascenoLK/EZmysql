// Testa o UPnP contra um roteador falso (HTTP + SOAP, e SSDP se a rede deixar).
// Uso: node test/upnp.test.js

const http = require('http');
const dgram = require('dgram');
const path = require('path');
const fs = require('fs');
const assert = require('assert');

// ---------- roteador falso ----------
const router = {
  externalIp: '192.168.0.50',
  rejectPermanent: false,
  mappings: new Map(),
  calls: []
};
const SERVICE = 'urn:schemas-upnp-org:service:WANIPConnection:1';
const description = (port) => `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <device>
    <deviceType>urn:schemas-upnp-org:device:InternetGatewayDevice:1</deviceType>
    <friendlyName>Roteador Falso</friendlyName>
    <deviceList><device><deviceList><device>
      <serviceList>
        <service>
          <serviceType>urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1</serviceType>
          <controlURL>/ctl/common</controlURL>
        </service>
        <service>
          <serviceType>${SERVICE}</serviceType>
          <serviceId>urn:upnp-org:serviceId:WANIPConn1</serviceId>
          <controlURL>/ctl/IPConn</controlURL>
        </service>
      </serviceList>
    </device></deviceList></device></deviceList>
  </device>
</root>`;
const val = (xml, name) => (xml.match(new RegExp(`<${name}>([^<]*)</${name}>`)) || [])[1];
const fault = (res, code, desc) => {
  res.writeHead(500, { 'Content-Type': 'text/xml' });
  res.end(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>${code}</errorCode><errorDescription>${desc}</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>`);
};
const ok = (res, action, inner = '') => {
  res.writeHead(200, { 'Content-Type': 'text/xml' });
  res.end(`<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${action}Response xmlns:u="${SERVICE}">${inner}</u:${action}Response></s:Body></s:Envelope>`);
};
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.method === 'GET' && req.url === '/rootDesc.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      return res.end(description());
    }
    if (req.method === 'POST' && req.url === '/ctl/IPConn') {
      const action = (req.headers.soapaction || '').replace(/"/g, '').split('#')[1];
      router.calls.push(action);
      if (action === 'GetExternalIPAddress') return ok(res, action, `<NewExternalIPAddress>${router.externalIp}</NewExternalIPAddress>`);
      if (action === 'AddPortMapping') {
        const lease = Number(val(body, 'NewLeaseDuration'));
        if (lease === 0 && router.rejectPermanent) return fault(res, 725, 'OnlyPermanentLeasesSupported');
        const port = Number(val(body, 'NewExternalPort'));
        router.mappings.set(port, { internalClient: val(body, 'NewInternalClient'), internalPort: Number(val(body, 'NewInternalPort')), lease, desc: val(body, 'NewPortMappingDescription') });
        return ok(res, action);
      }
      if (action === 'DeletePortMapping') {
        const port = Number(val(body, 'NewExternalPort'));
        if (!router.mappings.delete(port)) return fault(res, 714, 'NoSuchEntryInArray');
        return ok(res, action);
      }
      return fault(res, 401, 'Invalid Action');
    }
    res.writeHead(404).end();
  });
});

(async () => {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const location = `http://127.0.0.1:${fake.address().port}/rootDesc.xml`;
  process.env.EZ_UPNP_LOCATION = location;
  const { Upnp, isPrivateIp, localIps } = require('../src/upnp');
  const step = (s) => console.log('✔', s);

  try {
    assert.ok(isPrivateIp('192.168.0.5') && isPrivateIp('10.1.2.3') && isPrivateIp('172.20.0.1'));
    assert.ok(!isPrivateIp('8.8.8.8') && !isPrivateIp('172.32.0.1') && !isPrivateIp('100.64.1.1'));
    assert.ok(Array.isArray(localIps()));
    step('detecção de IP privado/público');

    let u = new Upnp();
    let r = await u.open(3306);
    assert.equal(r.externalIp, '192.168.0.50');
    assert.equal(r.lease, 0);
    let m = router.mappings.get(3306);
    assert.equal(m.internalClient, '127.0.0.1');
    assert.equal(m.internalPort, 3306);
    assert.equal(m.desc, 'EZmysql');
    await u.close();
    assert.equal(router.mappings.size, 0);
    step('abre porta permanente, aponta pro IP certo e fecha');

    router.rejectPermanent = true;
    u = new Upnp();
    r = await u.open(3307);
    assert.equal(r.lease, 3600);
    assert.equal(router.mappings.get(3307).lease, 3600);
    await u.close();
    router.rejectPermanent = false;
    step('roteador que não aceita porta permanente: usa 1h');

    router.externalIp = '177.45.10.20';
    u = new Upnp();
    await assert.rejects(u.open(3306), /direto na internet/);
    assert.equal(router.mappings.size, 0);
    assert.ok(!router.calls.slice(-1).includes('AddPortMapping'));
    router.externalIp = '192.168.0.50';
    step('roteador direto na internet: se recusa a abrir (segurança)');

    // integração com o servidor de verdade
    const { ServerManager } = require('../src/server');
    const base = path.join(__dirname, '..', '.test-data-upnp');
    fs.rmSync(base, { recursive: true, force: true });
    const server = new ServerManager(base);
    server.config.port = 3398;
    try {
      await server.start();
      await server.setUpnp(true);
      assert.equal(server.config.network, true);
      assert.equal(server.getState().upnp.status, 'open');
      assert.equal(server.getState().upnp.externalIp, '192.168.0.50');
      assert.ok(router.mappings.has(3398));
      step('ligar o UPnP no app liga a rede e abre a porta');

      await server.stop();
      assert.ok(!router.mappings.has(3398));
      step('desligar o servidor fecha a porta no roteador');

      await server.start();
      assert.ok(router.mappings.has(3398));
      step('religar abre de novo sozinho');

      await server.setUpnp(false);
      assert.ok(!router.mappings.has(3398));
      assert.equal(server.getState().upnp.status, 'off');
      step('desligar o UPnP fecha a porta');
    } finally {
      await server.stop().catch(() => {});
      fs.rmSync(base, { recursive: true, force: true });
    }

    // SSDP de verdade (multicast). Algumas redes/containers não deixam, aí só avisa.
    delete process.env.EZ_UPNP_LOCATION;
    const ssdp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let ssdpOk = false;
    try {
      await new Promise((res, rej) => {
        ssdp.once('error', rej);
        ssdp.bind(1900, () => {
          try {
            ssdp.addMembership('239.255.255.250');
            ssdp.setMulticastLoopback(true);
            res();
          } catch (e) { rej(e); }
        });
      });
      ssdp.on('message', (msg, rinfo) => {
        if (/M-SEARCH/.test(msg)) {
          const reply = `HTTP/1.1 200 OK\r\nST: upnp:rootdevice\r\nLOCATION: ${location}\r\nUSN: uuid:fake\r\n\r\n`;
          ssdp.send(reply, rinfo.port, rinfo.address);
        }
      });
      const { discover } = require('../src/upnp');
      const found = await discover(1500);
      ssdpOk = found.includes(location);
    } catch {}
    try { ssdp.close(); } catch {}
    console.log(ssdpOk ? '✔ SSDP: achou o roteador falso pela rede' : '⚠ SSDP: multicast não disponível aqui, pulei esse');

    console.log('\nUPnP tudo certo 🎉');
    fake.close();
  } catch (e) {
    console.error('\n✘ FALHOU:', e);
    fake.close();
    process.exit(1);
  }
})();
