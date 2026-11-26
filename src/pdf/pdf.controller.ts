import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PublicTenant } from '../public-access/public-gateway.js';
import { RideService } from '../ride/ride.service.js';
import { claveDeEmpresa } from '../tenants/tenant-scope.js';
import type { Tenant } from '../tenants/tenant.types.js';

/** GET /api/pdf/:file: descarga un RIDE generado (<claveAcceso>.pdf). Solo sirve archivos de la carpeta de PDF. */
@ApiTags('PDF')
@Controller('api/pdf')
export class PdfController {
  constructor(private readonly ride: RideService) {}

  @Get(':file')
  download(
    @Param('file') file: string,
    @Res() res: Response,
    @PublicTenant() alcance?: Tenant,
  ) {
    const ajeno =
      alcance && !claveDeEmpresa(alcance, file.replace(/\.pdf$/, ''));
    const path = ajeno ? undefined : this.ride.resolvePdf(file);
    if (!path) throw new NotFoundException('PDF no disponible');
    res.download(path, file);
  }
}
