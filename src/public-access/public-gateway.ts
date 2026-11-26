import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { createServer, type IncomingMessage, type Server } from 'http';
import type { TenantRegistry } from '../tenants/tenant-registry.service.js';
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
};

/** Empresa de la ruta, o undefined si la peticion no entro por la ruta de una empresa. */
export const PublicTenant = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Tenant | undefined =>
    ctx.switchToHttp().getRequest<PublicRequest>().publicTenant,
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

export function publicGateway(registry: TenantRegistry) {
  return (req: Request & PublicRequest, res: Response, next: NextFunction) => {
    const noEncontrado = () => {
      res.status(404).type('text/plain').send('No encontrado');
    };
    const corte = req.url.indexOf('?');
    const path = corte < 0 ? req.url : req.url.slice(0, corte);
    const query = corte < 0 ? '' : req.url.slice(corte);

    const partes = /^\/([a-z0-9_-]+)(\/.*)?$/.exec(path);
    const tenant =
      partes && (req.esPublico || !RESERVADAS.has(partes[1]))
        ? registry.findByRuta(partes[1])
        : undefined;
    if (!partes || !tenant) return req.esPublico ? noEncontrado() : next();

    // la ruta es la llave de acceso: que no viaje en el Referer ni se indexe
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    const metodo = req.method === 'HEAD' ? 'GET' : req.method;
    const resto = partes[2];
    // sin la barra final, las URL relativas del front apuntarian fuera de la ruta
    if (resto === undefined) {
      if (metodo !== 'GET') return noEncontrado();
      return res.redirect(302, `${partes[1]}/${query}`);
    }
    if (
      !rutaSegura(resto) ||
      !PERMITIDAS.some(([m, re]) => m === metodo && re.test(resto))
    )
      return noEncontrado();

    req.publicTenant = tenant;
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
