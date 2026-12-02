import {
  createParamDecorator,
  ExecutionContext,
  NotFoundException,
} from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { createServer, type IncomingMessage, type Server } from 'http';
import {
  normalizarRuta,
  type TenantRegistry,
} from '../tenants/tenant-registry.service.js';
import type { Tenant } from '../tenants/tenant.types.js';

/**
 * Acceso por empresa: `host/<route>/...` limita la pantalla y las consultas a esa empresa, tanto en
 * el puerto local como en el publico (server.publicPort).
 *
 * Bajo la ruta de una empresa solo pasa lo que esta en PERMITIDAS; lo demas es 404. Fuera de una
 * ruta de empresa el puerto local sigue completo (todas las empresas) y el publico responde 404.
 * Los puertos se distinguen por el de entrada y no por la IP: detras de un proxy toda peticion
 * parece local.
 */
export type PublicRequest = IncomingMessage & {
  /** Llego por el puerto publico (lo marca createPublicServer; el cliente no puede fijarlo). */
  esPublico?: boolean;
  /** Empresa de la ruta (en cualquier puerto); las consultas se limitan a sus documentos. */
  publicTenant?: Tenant;
  /**
   * Empresas del grupo cuando la peticion entro por `host/<group>/`. Nunca limita por si sola: cada
   * consulta debe nombrar UNA empresa del grupo (`?empresa=<slug>`), que pasa a ser `publicTenant`.
   */
  publicGrupo?: Tenant[];
};

/** Nombre del parametro de consulta con el que el front elige la empresa dentro de un grupo. */
export const PARAM_EMPRESA = 'empresa';

/**
 * Empresa a la que se limita la peticion: la de su ruta o, bajo la ruta de un grupo, la empresa del
 * grupo que nombra `?empresa=<slug>` (solo miembros publicados; cualquier otro valor, o ninguno,
 * es 404). undefined si la peticion no entro por una ruta de empresa ni de grupo.
 */
export function alcanceDe(
  req: PublicRequest & { query?: Record<string, unknown> },
): Tenant | undefined {
  if (req.publicTenant) return req.publicTenant;
  if (!req.publicGrupo) return undefined;
  const slug = req.query?.[PARAM_EMPRESA];
  const elegida =
    typeof slug === 'string'
      ? req.publicGrupo.find((t) => t.slug === slug)
      : undefined;
  if (!elegida) throw new NotFoundException('Empresa no encontrada');
  req.publicTenant = elegida;
  return elegida;
}

/** Empresa de la ruta, o undefined si la peticion no entro por la ruta de una empresa. */
export const PublicTenant = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Tenant | undefined =>
    alcanceDe(ctx.switchToHttp().getRequest()),
);

/** Empresas del grupo si la peticion entro por `host/<group>/`. */
export const PublicGrupo = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Tenant[] | undefined =>
    ctx.switchToHttp().getRequest<PublicRequest>().publicGrupo,
);

/**
 * Primeros segmentos que la app usa en la raiz (controladores, Swagger y carpetas de `public/`).
 * En el puerto local mandan sobre una `route` igual; en el publico no hay conflicto.
 */
export const RESERVADAS: ReadonlySet<string> = new Set([
  'api',
  'config',
  'health',
  'docs',
  'docs-json',
  'docs-yaml',
  'css',
  'js',
  'img',
  'fonts',
]);

/** Lo unico accesible bajo la ruta de una empresa (lo que usa el front). */
const PERMITIDAS: ReadonlyArray<readonly ['GET' | 'POST', RegExp]> = [
  ['GET', /^\/(index\.html|main\.js)?$/],
  ['GET', /^\/(css|js|img|fonts)\/.+$/],
  ['GET', /^\/api\/params\/empresas$/],
  ['GET', /^\/api\/getXmlById\/[^/]+\/[^/]+$/],
  ['GET', /^\/api\/pdf\/[^/]+$/],
  ['GET', /^\/api\/mail\/[^/]+\/[^/]+\/[^/]+$/],
  ['GET', /^\/api\/whatsapp\/[^/]+\/[^/]+$/],
  [
    'POST',
    /^\/api\/documento\/ride\/(factura|retencion|retencion2|credito|debito|remision|liquidacion)\/[^/]+$/,
  ],
  ['POST', /^\/api\/documento\/[^/&]+&[^/&]+&[^/&]+&[^/&]+$/],
  ['POST', /^\/api\/documentoLike\/[^/&]+&[^/&]+&[^/&]+$/],
];

/** Sin `.`/`..` ni barras invertidas (tampoco codificadas): no se puede salir de lo permitido. */
function rutaSegura(path: string): boolean {
  let decodificada: string;
  try {
    decodificada = decodeURIComponent(path);
  } catch {
    return false;
  }
  if (decodificada.includes('\\') || decodificada.includes('\0')) return false;
  return !decodificada.split('/').some((s) => s === '.' || s === '..');
}

const esc = (v: string) =>
  v.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  );

/** Listado de las empresas de un grupo (/<grupo>/lista); cada una enlaza a su propia ruta (relativa: /<grupo>/lista -> /<route>/). */
function paginaGrupo(tenants: Tenant[]): string {
  const items = tenants
    .map(
      (t) =>
        `<li><a href="../${esc(t.route!)}/">${esc(t.nombreComercial)}</a> <small>RUC ${esc(t.ruc)}</small></li>`,
    )
    .join('');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Seleccione la empresa</title><style>body{font-family:sans-serif;max-width:480px;margin:10vh auto;padding:0 1rem}li{margin:.8rem 0;font-size:1.2rem}small{color:#666;font-size:.8rem}</style></head><body><h1>Seleccione la empresa</h1><ul>${items}</ul></body></html>`;
}

export function publicGateway(registry: TenantRegistry) {
  return (req: Request & PublicRequest, res: Response, next: NextFunction) => {
    const noEncontrado = () => {
      res.status(404).type('text/plain').send('No encontrado');
    };
    const corte = req.url.indexOf('?');
    const path = corte < 0 ? req.url : req.url.slice(0, corte);
    const query = corte < 0 ? '' : req.url.slice(corte);

    const partes = /^\/([A-Za-z0-9_-]+)(\/.*)?$/.exec(path);
    // las rutas son minusculas: /Mi-Ruta/ y /mi-ruta/ son la misma
    const segmento = partes ? normalizarRuta(partes[1]) : '';
    const consultable = partes && (req.esPublico || !RESERVADAS.has(segmento));
    const tenant = consultable ? registry.findByRuta(segmento) : undefined;
    // la ruta de una empresa manda sobre un grupo con el mismo nombre
    const grupo =
      consultable && !tenant ? registry.findGrupo(segmento) : undefined;
    if (!partes || (!tenant && !grupo))
      return req.esPublico ? noEncontrado() : next();
    req.publicTenant = undefined;
    req.publicGrupo = undefined;

    // la ruta es la llave de acceso: que no viaje en el Referer ni se indexe
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    const metodo = req.method === 'HEAD' ? 'GET' : req.method;
    const resto = partes[2];
    // sin la barra final, las URL relativas del front apuntarian fuera de la ruta
    if (resto === undefined) {
      if (metodo !== 'GET') return noEncontrado();
      return res.redirect(302, `${segmento}/${query}`);
    }
    // listado de empresas del grupo (alternativa a elegirlas en el front)
    if (grupo && resto === '/lista' && metodo === 'GET') {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).type('html').send(paginaGrupo(grupo.tenants));
    }
    if (
      !rutaSegura(resto) ||
      !PERMITIDAS.some(([m, re]) => m === metodo && re.test(resto))
    )
      return noEncontrado();

    if (tenant) req.publicTenant = tenant;
    else req.publicGrupo = grupo!.tenants;
    // el resto de la app (estaticos, controladores y logs) ve la URL sin la ruta
    req.url = resto + query;
    req.originalUrl = req.url;
    next();
  };
}

/** Servidor HTTP del puerto publico: la misma app, marcando cada peticion como publica. */
export function createPublicServer(app: NestExpressApplication): Server {
  const express = app.getHttpAdapter().getInstance();
  return createServer((req, res) => {
    (req as PublicRequest).esPublico = true;
    express(req, res);
  });
}
