import { TenantRegistry } from './tenant-registry.service.js';
import type { Tenant } from './tenant.types.js';

const t = (slug: string, o: Partial<Tenant>): Tenant =>
  ({
    slug,
    enabled: true,
    ruc: '1790000000001',
    nombreComercial: slug,
    estacion: '',
    punto: '',
    db: { host: 'h', port: 1, db: slug, user: 'u', pass: 'p' },
    ...o,
  }) as Tenant;

function registry(list: Tenant[]) {
  const r = new TenantRegistry({ tenantsDir: '/x' } as never, {} as never);
  (r as any).tenants = new Map(list.map((x) => [x.slug, x]));
  return r;
}

describe('TenantRegistry.selectByRuc (utilities.getDatabaseInfoByRuc)', () => {
  it('prefiere la empresa que coincide en establecimiento y punto; vacio es comodin', () => {
    const r = registry([
      t('sucursal2', { estacion: '002', punto: '001' }),
      t('general', {}),
    ]);
    expect(r.selectByRuc('1790000000001', '002', '001')?.slug).toBe(
      'sucursal2',
    );
    expect(r.selectByRuc('1790000000001', '001', '001')?.slug).toBe('general');
  });
  it('sin coincidencia exacta usa la ultima con ese RUC; ignora deshabilitadas y RUC ajenos', () => {
    const r = registry([
      t('a', { estacion: '002' }),
      t('b', { estacion: '003' }),
      t('off', { enabled: false, estacion: '' }),
    ]);
    expect(r.selectByRuc('1790000000001', '009', '001')?.slug).toBe('b');
    expect(r.selectByRuc('1111111111111')).toBeUndefined();
  });
  it('distinctDatabases no repite host+bd', () => {
    const same = { host: 'h', port: 1, db: 'bd', user: 'u', pass: 'p' };
    const r = registry([
      t('x', { db: same }),
      t('y', { db: same, ruc: '1790000000002' }),
    ]);
    expect(r.distinctDatabases().map((d) => d.slug)).toEqual(['x']);
  });
});

describe('TenantRegistry rutas y grupos', () => {
  it('normaliza mayusculas y %-codificado al buscar por ruta', () => {
    const r = registry([t('a', { route: 'mi-ruta' })]);
    expect(r.findByRuta('Mi-Ruta')?.slug).toBe('a');
    expect(r.findByRuta('%6Di-ruta')?.slug).toBe('a');
  });
  it('findGrupo no publica a una empresa cuya route esta repetida', () => {
    const r = registry([
      t('p1', { group: 'prospero', route: 'ruta-uno' }),
      t('p2', { group: 'prospero', route: 'ruta-dos' }),
      t('p3', { group: 'prospero', route: 'ruta-dos' }),
      t('p4', { group: 'prospero' }),
    ]);
    expect(r.findGrupo('prospero')?.tenants.map((x) => x.slug)).toEqual(['p1']);
  });
  it('dos empresas del grupo con la misma BD fisica y distinto RUC salen las dos', () => {
    const db = { host: 'h', port: 1, db: 'bd', user: 'u', pass: 'p' };
    const r = registry([
      t('p1', {
        group: 'prospero',
        route: 'ruta-uno',
        db,
        ruc: '1303694937001',
      }),
      t('p2', {
        group: 'prospero',
        route: 'ruta-dos',
        db,
        ruc: '1303694938001',
      }),
    ]);
    expect(r.findGrupo('Prospero')?.tenants.map((x) => x.slug)).toEqual([
      'p1',
      'p2',
    ]);
  });
  it('findGrupo lista solo habilitadas con route; la ruta de una empresa gana al grupo', () => {
    const r = registry([
      t('p1', { group: 'prospero', route: 'ruta-uno' }),
      t('p2', { group: 'prospero', route: 'ruta-dos', ruc: '1790000000002' }),
      t('p3', { group: 'prospero' }),
      t('p4', { group: 'prospero', route: 'ruta-cuatro', enabled: false }),
      t('x', { route: 'otro-grupo' }),
      t('y', { group: 'otro-grupo', route: 'ruta-y' }),
    ]);
    expect(r.findGrupo('Prospero')?.tenants.map((x) => x.slug)).toEqual([
      'p1',
      'p2',
    ]);
    expect(r.findGrupo('otro-grupo')).toBeUndefined();
    expect(r.findGrupo('nada')).toBeUndefined();
  });
});
