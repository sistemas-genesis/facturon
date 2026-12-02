import { Controller, Get, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  PublicGrupo,
  type PublicRequest,
} from '../public-access/public-gateway.js';
import type { Tenant } from '../tenants/tenant.types.js';
import { ParamsService } from './params.service.js';

@ApiTags('Params')
@Controller('api/params')
export class ParamsController {
  constructor(private readonly params: ParamsService) {}

  @Get('empresas')
  empresas(@PublicGrupo() grupo?: Tenant[], @Req() req?: PublicRequest) {
    // aqui no se usa PublicTenant: bajo un grupo no hay una sola empresa y se listan todas
    if (grupo) return this.params.empresasGrupo(grupo);
    return req?.publicTenant
      ? this.params.empresaPublica(req.publicTenant)
      : this.params.empresas();
  }

  /** Config que muestra el panel /config (solo lectura, uso local; contrasenas enmascaradas). */
  @Get('config')
  config() {
    return this.params.panelConfig();
  }

  @Get('publicip')
  publicip() {
    return this.params.publicip();
  }
}
