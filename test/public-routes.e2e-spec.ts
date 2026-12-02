import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { request as httpRequest, type Server } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock('nodemailer', () => ({
  createTransport: vi.fn(() => ({ sendMail })),
}));

const root = mkdtempSync(join(tmpdir(), 'facturon-publico-'));
const tenantsDir = join(root, 'tenants');
process.env.TENANTS_DIR = tenantsDir;
process.env.LOGS_DIR = join(root, 'logs');
process.env.PDF_DIR = join(root, 'pdf');
process.env.NODE_ENV = 'test';
process.env.APP_CONFIG_FILE = join(
  process.cwd(),
  'config/app.config.example.json',
);

/** BD falsa: guarda cada SQL y responde segun el texto. */
const queries: string[] = [];
let respond: (sql: string) => any[] = () => [];
const fakeDriver = {
  connect: async () => ({
    query: async (sql: string) => {
      queries.push(sql);
      return respond(sql);
    },
    close: () => undefined,
  }),
};

const RUC = '1490826722001';
const RUC_AJENO = '1790000000001';
const RUTA = 'alfa-x7k2m9q4';
const factura = readFileSync(
  join(process.cwd(), 'test/fixtures/factura.xml'),
  'utf8',
);
const CLAVE = /<claveAcceso>(\d+)</.exec(factura)![1];
const CLAVE_AJENA = CLAVE.replace(RUC, RUC_AJENO);

const empresa = (slug: string, extra: object) => ({
  slug,
  ruc: RUC,
  nombreComercial: slug.toUpperCase(),
  db: {
    host: 'servidor-interno',
    port: 4011,
    db: 'compartida',
    user: 'dba',
    pass: 'secreto',
  },
  ...extra,
});

/** Segmentos que usa la app: como `route` no deben tapar nada en el puerto local. */
const OCUPADAS = [
  'api',
  'config',
  'health',
  'docs',
  'docs-json',
  'css',
  'img',
  'fonts',
];

describe('rutas por empresa (e2e)', () => {
  let app: NestExpressApplication;
  let publico: Server;
  const fuera = () => request(publico);
  const local = () => request(app.getHttpServer());

  const guardar = (slug: string, extra: object) =>
    writeFileSync(
      join(tenantsDir, `${slug}.json`),
      JSON.stringify(empresa(slug, extra)),
    );

  /** GET sin que el cliente normalice la URL (para probar `..`). */
  const getCrudo = (server: Server, path: string) =>
    new Promise<number>((resolve, reject) => {
      const { port } = server.address() as AddressInfo;
      httpRequest({ host: '127.0.0.1', port, path }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      })
        .on('error', reject)
        .end();
    });

  beforeAll(async () => {
    mkdirSync(tenantsDir, { recursive: true });
    guardar('alfa', {
      route: RUTA,
      estacion: '001',
      punto: '001',
      mail: {
        host: 'smtp.example.com',
        port: 25,
        auth: { user: 'a@example.com', pass: 'x' },
      },
    });
    // misma BD que alfa y sin ruta: nunca debe salir
    guardar('beta', { ruc: RUC_AJENO });
    guardar('rep1', { route: 'repetida' });
    guardar('rep2', { route: 'repetida' });
    guardar('gr1', {
      group: 'grupo-x',
      route: 'gr1-ruta',
      nombreComercial: 'UNO <SA>',
    });
    guardar('gr2', { group: 'grupo-x', route: 'gr2-ruta', ruc: RUC_AJENO });
    // la route de una empresa gana al grupo con el mismo nombre
    guardar('gr3', { group: 'alfa-x7k2m9q4', route: 'gr3-ruta' });
    guardar('apagada', { route: 'apagada-123', enabled: false });

    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const { createPublicServer } =
      await import('../src/public-access/public-gateway.js');
    const { DbDriver } = await import('../src/database/sybase.service.js');
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DbDriver)
      .useValue(fakeDriver)
      .compile();
    app = mod.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    publico = createPublicServer(app);
    await new Promise<void>((r) => publico.listen(0, '127.0.0.1', r));
  });

  afterAll(async () => {
    publico.close();
    await app.close();
  });

  beforeEach(() => {
    queries.length = 0;
    respond = () => [];
    sendMail.mockReset();
    sendMail.mockResolvedValue({ messageId: '<abc@x>' });
  });

  it('en el puerto publico la raiz y las rutas globales no existen', async () => {
    for (const path of [
      '/',
      '/index.html',
      '/main.js',
      '/config',
      '/config.html',
      '/db.sql',
      '/health',
      '/docs',
      '/api/params/empresas',
      '/api/params/config',
      '/api/getXmlById/compartida/1',
    ])
      await fuera().get(path).expect(404);
  });

  it('el listado de empresas del grupo queda en /<grupo>/lista y enlaza a sus rutas', async () => {
    for (const servidor of [fuera(), local()]) {
      const res = await servidor.get('/grupo-x/lista').expect(200);
      expect(res.text).toContain('href="../gr1-ruta/"');
      expect(res.text).toContain('href="../gr2-ruta/"');
      expect(res.text).toContain('UNO &lt;SA&gt;');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    }
    const sinBarra = await fuera().get('/Grupo-X').expect(302);
    expect(sinBarra.headers.location).toBe('grupo-x/');
    await fuera().post('/grupo-x/').expect(404);
    await fuera().get('/grupo-x/lista/x').expect(404);
  });

  describe.each([
    ['publico', () => publico],
    ['local', () => app.getHttpServer() as Server],
  ])('bajo /<grupo>/ en el puerto %s', (_, servidor) => {
    const cliente = () => request(servidor());
    const base = '/grupo-x';
    const body = {
      empresas: `,${RUC},${RUC_AJENO},`,
      estacion: ',',
      punto: ',',
      tipos: ',FV,',
    };

    it('entrega el front y el selector ofrece todas las empresas del grupo', async () => {
      const res = await cliente().get(`${base}/`).expect(200);
      expect(res.text).toContain('FacturON');
      await cliente().get(`${base}/main.js`).expect(200);
      const lista = await cliente()
        .get(`${base}/api/params/empresas`)
        .expect(200);
      expect(lista.body.map((e: any) => e.slug)).toEqual(['gr1', 'gr2']);
      expect(lista.body.every((e: any) => e.grupo === true)).toBe(true);
      expect(lista.body.map((e: any) => e.ruc)).toEqual([RUC, RUC_AJENO]);
      const txt = JSON.stringify(lista.body);
      // nada del servidor ni de empresas ajenas al grupo
      expect(txt).not.toContain('servidor-interno');
      expect(txt).not.toContain('ALFA');
      expect(txt).not.toContain('"slug":"beta"');
    });

    it('cada consulta se limita a la empresa elegida, aunque el body pida otra', async () => {
      for (const [slug, ruc] of [
        ['gr1', RUC],
        ['gr2', RUC_AJENO],
      ]) {
        queries.length = 0;
        await cliente()
          .post(
            `${base}/api/documentoLike/2024-10-01&2024-10-31&compartida?empresa=${slug}`,
          )
          .send(body)
          .expect(200);
        await cliente()
          .post(
            `${base}/api/documento/0102030405&2024-10-01&2024-10-31&compartida?empresa=${slug}`,
          )
          .send(body)
          .expect(200);
        expect(queries).toHaveLength(2);
        for (const sql of queries) {
          expect(sql).toContain(`AND ruc_emisor = '${ruc}'`);
          expect(sql).not.toContain(
            `AND ruc_emisor = '${ruc === RUC ? RUC_AJENO : RUC}'`,
          );
        }
      }
    });

    it('sin empresa, con una ajena al grupo o inexistente: 404 y sin consultas', async () => {
      queries.length = 0;
      const url = `${base}/api/documentoLike/2024-10-01&2024-10-31&compartida`;
      await cliente().post(url).send(body).expect(404);
      for (const e of ['alfa', 'beta', 'gr3', 'apagada', 'otra', '', 'gr1,gr2'])
        await cliente().post(`${url}?empresa=${e}`).send(body).expect(404);
      await cliente()
        .post(`${url}?empresa=gr1&empresa=gr2`)
        .send(body)
        .expect(404);
      await cliente().get(`${base}/api/getXmlById/compartida/7`).expect(404);
      await cliente().get(`${base}/api/mail/compartida/7/x@y.com`).expect(404);
      await cliente().get(`${base}/api/pdf/${CLAVE}.pdf`).expect(404);
      expect(queries).toHaveLength(0);
    });

    it('XML, correo, WhatsApp y :db respetan la empresa elegida', async () => {
      await cliente()
        .get(`${base}/api/getXmlById/compartida/7?empresa=gr2`)
        .expect(404);
      expect(queries).toHaveLength(1);
      expect(queries[0]).toContain(`ruc_emisor = '${RUC_AJENO}'`);
      queries.length = 0;
      await cliente()
        .get(`${base}/api/getXmlById/otra_bd/7?empresa=gr1`)
        .expect(404);
      expect(queries).toHaveLength(0);
      await cliente()
        .get(`${base}/api/mail/compartida/7/x@y.com?empresa=gr1`)
        .expect(404);
      expect(queries[0]).toContain(`ruc_emisor = '${RUC}'`);
      expect(sendMail).not.toHaveBeenCalled();
    });

    it('RIDE y PDF solo de la empresa elegida', async () => {
      const ruta = `${base}/api/documento/ride/factura/2024-10-01T10:00:00`;
      await cliente().post(ruta).send({ xml: factura }).expect(404); // sin empresa
      await cliente()
        .post(`${ruta}?empresa=gr2`)
        .send({ xml: factura })
        .expect(404);
      const res = await cliente()
        .post(`${ruta}?empresa=gr1`)
        .send({ xml: factura })
        .expect(200);
      await cliente()
        .get(`${base}/api/pdf/${res.text}?empresa=gr1`)
        .expect(200);
      await cliente()
        .get(`${base}/api/pdf/${res.text}?empresa=gr2`)
        .expect(404);
    });

    it('no se llega a nada fuera de lo permitido', async () => {
      for (const path of ['config', 'db.sql', 'health', 'api/params/config'])
        await cliente().get(`${base}/${path}?empresa=gr1`).expect(404);
    });
  });

  it('si el grupo coincide con la route de una empresa, gana la empresa', async () => {
    const res = await fuera().get(`/${RUTA}/`).expect(200);
    expect(res.text).not.toContain('href="../gr3-ruta/"');
  });

  it('las mayusculas en la ruta resuelven a la misma empresa', async () => {
    await fuera().get(`/${RUTA.toUpperCase()}/`).expect(200);
  });

  it('solo se publican empresas habilitadas con una ruta propia y unica', async () => {
    for (const ruta of ['alfa', 'beta', 'repetida', 'apagada-123', 'otra'])
      await fuera().get(`/${ruta}/`).expect(404);
  });

  describe.each([
    ['publico', () => publico],
    ['local', () => app.getHttpServer() as Server],
  ])('bajo /<route>/ en el puerto %s', (_, servidor) => {
    const cliente = () => request(servidor());

    it('la ruta de la empresa entrega el front', async () => {
      const res = await cliente().get(`/${RUTA}/`).expect(200);
      expect(res.text).toContain('FacturON');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      await cliente().get(`/${RUTA}/main.js`).expect(200);
      await cliente().get(`/${RUTA}/css/index.css`).expect(200);
      const sinBarra = await cliente().get(`/${RUTA}`).expect(302);
      expect(sinBarra.headers.location).toBe(`${RUTA}/`);
    });

    it('bajo la ruta no se llega a nada fuera de lo permitido', async () => {
      for (const path of [
        'config',
        'config.html',
        'db.sql',
        'health',
        'api/params/config',
        'api/params/publicip',
        'api/persona/compartida/0102030405',
        'api/getFacturaCompra/compartida/1',
        'api/genesis/ride/compartida/1',
      ])
        await cliente().get(`/${RUTA}/${path}`).expect(404);
      for (const path of [
        'css/../db.sql',
        'css/%2e%2e/db.sql',
        'css/..%2fdb.sql',
        'css/..%5cdb.sql',
      ])
        expect(await getCrudo(servidor(), `/${RUTA}/${path}`)).toBe(404);
      expect(queries).toHaveLength(0);
    });

    it('solo lista su empresa y sin datos del servidor', async () => {
      const res = await cliente()
        .get(`/${RUTA}/api/params/empresas`)
        .expect(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0]).toMatchObject({ slug: 'alfa', rutaPublica: true });
      expect(JSON.stringify(res.body)).not.toContain('servidor-interno');
      expect(JSON.stringify(res.body)).not.toContain(RUC_AJENO);
    });

    it('la busqueda se limita a la empresa aunque el body pida otra', async () => {
      const body = {
        empresas: `,${RUC_AJENO},`,
        estacion: ',',
        punto: ',',
        tipos: ',FV,',
      };
      await cliente()
        .post(`/${RUTA}/api/documentoLike/2024-10-01&2024-10-31&compartida`)
        .send(body)
        .expect(200);
      await cliente()
        .post(
          `/${RUTA}/api/documento/0102030405&2024-10-01&2024-10-31&compartida`,
        )
        .send(body)
        .expect(200);
      expect(queries).toHaveLength(2);
      for (const sql of queries) {
        expect(sql).toContain(`AND ruc_emisor = '${RUC}'`);
        expect(sql).toContain("SUBSTR(numero_comprobante, 1, 3) IN ('001')");
        expect(sql).toContain("SUBSTR(numero_comprobante, 5, 3) IN ('001')");
      }
    });

    it('XML, correo y WhatsApp filtran por la empresa: lo ajeno no aparece', async () => {
      await cliente().get(`/${RUTA}/api/getXmlById/compartida/7`).expect(404);
      await cliente().get(`/${RUTA}/api/mail/compartida/7/x@y.com`).expect(404);
      await cliente()
        .get(`/${RUTA}/api/whatsapp/compartida/7?phone=0999999999`)
        .expect(404);
      expect(queries).toHaveLength(3);
      for (const sql of queries) expect(sql).toContain(`ruc_emisor = '${RUC}'`);
      expect(sendMail).not.toHaveBeenCalled();
    });

    it('no se puede pedir otra base de datos', async () => {
      await cliente().get(`/${RUTA}/api/getXmlById/otra_bd/7`).expect(404);
      expect(queries).toHaveLength(0);
    });

    it('genera y descarga el RIDE propio', async () => {
      const res = await cliente()
        .post(`/${RUTA}/api/documento/ride/factura/2024-10-01T10:00:00`)
        .send({ xml: factura })
        .expect(200);
      expect(res.text).toBe(`${CLAVE}.pdf`);
      await cliente().get(`/${RUTA}/api/pdf/${res.text}`).expect(200);
    });

    it('rechaza el RIDE y el PDF de otra empresa', async () => {
      const ruta = `/${RUTA}/api/documento/ride/factura/2024-10-01T10:00:00`;
      // emisor ajeno
      await cliente()
        .post(ruta)
        .send({ xml: factura.replaceAll(RUC, RUC_AJENO) })
        .expect(404);
      // emisor propio pero con la clave (nombre del PDF) de otra
      await cliente()
        .post(ruta)
        .send({ xml: factura.replace(CLAVE, CLAVE_AJENA) })
        .expect(404);
      await cliente().get(`/${RUTA}/api/pdf/${CLAVE_AJENA}.pdf`).expect(404);
    });
  });

  it('el puerto local sigue completo y sin limitar', async () => {
    await local().get('/').expect(200);
    const res = await local().get('/api/params/empresas').expect(200);
    expect(res.body).toHaveLength(7); // todas las habilitadas
    await local()
      .post('/api/documentoLike/2024-10-01&2024-10-31&compartida')
      .send({ empresas: `,${RUC},`, estacion: ',', punto: ',', tipos: ',FV,' })
      .expect(200);
    expect(queries[0]).not.toContain('AND ruc_emisor =');
  });

  it('en local, lo que no es ruta de una empresa cae en el front como siempre', async () => {
    for (const path of [
      '/alfa',
      '/beta/',
      '/repetida',
      '/apagada-123',
      '/otra/ruta',
      `/${RUTA.toUpperCase()}/`,
    ]) {
      const res = await local().get(path).expect(200);
      expect(res.text).toContain('FacturON');
    }
    const res = await local().get('/otra/api/params/empresas').expect(200);
    expect(res.text).toContain('<html');
  });

  it('en local, una route igual a un segmento de la app no la tapa', async () => {
    const { TenantRegistry } =
      await import('../src/tenants/tenant-registry.service.js');
    const registry = app.get(TenantRegistry);
    const archivos = OCUPADAS.map((r) => join(tenantsDir, `ocupa-${r}.json`));
    try {
      for (const route of OCUPADAS)
        guardar(`ocupa-${route}`, { route, ruc: RUC_AJENO });
      registry.reload();
      for (const route of OCUPADAS)
        expect(registry.findByRuta(route)).toBeDefined();

      const empresas = await local().get('/api/params/empresas').expect(200);
      expect(empresas.body).toHaveLength(7 + OCUPADAS.length);
      await local().get('/api/params/config').expect(200);
      const config = await local().get('/config').expect(200);
      expect(config.text).toContain("ng-controller='config'");
      const health = await local().get('/health').expect(200);
      expect(health.body).toHaveProperty('status', 'ok');
      await local().get('/docs').expect(200);
      const doc = await local().get('/docs-json').expect(200);
      expect(doc.body).toHaveProperty('openapi');
      await local().get('/css/index.css').expect(200);
      await local().get('/img/favicon.ico').expect(200);
      await local().get('/fonts/roboto/Roboto-Regular.woff2').expect(200);
      // en el publico no hay nada que tapar: sigue siendo la ruta de esa empresa
      const publica = await fuera()
        .get('/config/api/params/empresas')
        .expect(200);
      expect(publica.body).toMatchObject([{ slug: 'ocupa-config' }]);
    } finally {
      for (const archivo of archivos) rmSync(archivo, { force: true });
      registry.reload();
    }
  });

  it('toda carpeta del front que pueda ser una route esta reservada', async () => {
    const { RESERVADAS } =
      await import('../src/public-access/public-gateway.js');
    const carpetas = readdirSync(join(process.cwd(), 'public'), {
      withFileTypes: true,
    }).filter((e) => e.isDirectory());
    for (const { name } of carpetas) expect(RESERVADAS).toContain(name);
    for (const name of OCUPADAS) expect(RESERVADAS).toContain(name);
  });
});
