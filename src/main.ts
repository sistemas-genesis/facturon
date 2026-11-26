import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import {
  SYSTEM_SLUG,
  TenantLoggerService,
} from './logger/tenant-logger.service.js';
import { createPublicServer } from './public-access/public-gateway.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  const logger = app.get(TenantLoggerService);
  app.useLogger(logger);
  const config = configureApp(app);
  app.enableShutdownHooks();
  // solo local: escucha unicamente en config.host (127.0.0.1 por defecto)
  await app.listen(config.port, config.host);
  logger
    .forTenant(SYSTEM_SLUG)
    .info(
      { event: 'app.started', host: config.host, port: config.port },
      `FacturON API escuchando en ${config.host}:${config.port}`,
    );

  if (config.publicPort > 0) {
    const publico = createPublicServer(app);
    await new Promise<void>((resolve, reject) => {
      publico.once('error', reject);
      publico.listen(config.publicPort, config.publicHost, resolve);
    });
    logger
      .forTenant(SYSTEM_SLUG)
      .info(
        {
          event: 'app.public_started',
          host: config.publicHost,
          port: config.publicPort,
        },
        `Rutas publicas por empresa en ${config.publicHost}:${config.publicPort}`,
      );
  }
}

bootstrap().catch((err) => {
  console.error('Fallo al iniciar FacturON API:', err);
  process.exit(1);
});
