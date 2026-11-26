import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { createServer, type IncomingMessage, type Server } from 'http';
import type { TenantRegistry } from '../tenants/tenant-registry.service.js';
import type { Tenant } from '../tenants/tenant.types.js';

/**
 * Acceso publico por empresa: `host/<route>/...` en un puerto aparte (server.publicPort).
 *
 * El puerto local sigue igual (todas las empresas). Por el puerto publico solo pasa lo que esta en
 * PERMITIDAS, bajo la ruta de una empresa; todo lo demas es 404. La distincion se hace por el
 * puerto de entrada y no por la IP: detras de un proxy toda peticion parece local.
 */
export type PublicRequest = IncomingMessage & {
  /** Llego por el puerto publico (lo marca createPublicServer; el cliente no puede fijarlo). */
  esPublico?: boolean;
  /** Empresa de la ruta publica; las consultas se limitan a sus documentos. */
  publicTenant?: Tenant;
};

/** Empresa de la ruta publica, o undefined en el puerto local. */
export const PublicTenant = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Tenant | undefined =>
    ctx.switchToHttp().getRequest<PublicRequest>().publicTenant,
);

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
    if (!req.esPublico) return next();

    const noEncontrado = () => {
      res.status(404).type('text/plain').send('No encontrado');
    };
    const corte = req.url.indexOf('?');
    const path = corte < 0 ? req.url : req.url.slice(0, corte);
    const query = corte < 0 ? '' : req.url.slice(corte);

    const partes = /^\/([a-z0-9_-]+)(\/.*)?$/.exec(path);
    const tenant = partes ? registry.findByRuta(partes[1]) : undefined;
    if (!partes || !tenant) return noEncontrado();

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
