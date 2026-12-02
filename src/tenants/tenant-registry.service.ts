import {
  Inject,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  existsSync,
  FSWatcher,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  watch,
} from 'fs';
import { join, resolve } from 'path';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import {
  SYSTEM_SLUG,
  TenantLoggerService,
} from '../logger/tenant-logger.service.js';
import { RESERVADAS } from '../public-access/public-gateway.js';
import { Tenant, tenantSchema } from './tenant.types.js';

/** Las rutas son minusculas: se normaliza lo que llega en la URL (mayusculas, espacios, %-codificado). */
export function normalizarRuta(ruta: string): string {
  let r = ruta;
  try {
    r = decodeURIComponent(r);
  } catch {
    // se usa tal cual
  }
  return r.trim().toLowerCase();
}

/** Intervalo del respaldo que detecta cambios cuando fs.watch no avisa (ms). */
const RESCAN_MS = 10_000;

/**
 * Registro unico de empresas: un JSON por empresa en TENANTS_DIR.
 * Se recarga solo al cambiar la carpeta, asi se suma una empresa sin reiniciar el proceso.
 * Un archivo invalido NO tumba a las demas empresas ni reemplaza la version valida anterior.
 */
@Injectable()
export class TenantRegistry implements OnModuleInit, OnModuleDestroy {
  private tenants = new Map<string, Tenant>();
  private readonly dir: string;
  private watcher?: FSWatcher;
  private timer?: NodeJS.Timeout;
  private rescan?: NodeJS.Timeout;
  private firma = '';

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly logger: TenantLoggerService,
  ) {
    this.dir = resolve(config.tenantsDir);
  }

  onModuleInit() {
    mkdirSync(this.dir, { recursive: true });
    this.reload();
    this.watch();
    // fs.watch pierde eventos (guardado atomico, volumenes de red, editores que renombran) y un
    // archivo leido a medio escribir queda fuera hasta el siguiente cambio: este respaldo lo corrige
    this.rescan = setInterval(() => {
      if (this.firmaCarpeta() !== this.firma) this.reload();
    }, RESCAN_MS);
    this.rescan.unref();
  }

  onModuleDestroy() {
    clearTimeout(this.timer);
    clearInterval(this.rescan);
    this.watcher?.close();
  }

  private watch() {
    this.watcher?.close();
    try {
      this.watcher = watch(this.dir, () => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.reload(), 300); // debounce: los editores escriben varias veces
      });
      // sin handler, un error del watcher (p. ej. carpeta borrada) tumbaria todo el proceso
      this.watcher.on('error', (e) => {
        this.logger
          .forTenant(SYSTEM_SLUG)
          .error(
            { event: 'tenant.watch_failed', err: e },
            'Fallo el watcher de empresas, se reintenta; mientras tanto se revisa cada 10 s',
          );
        this.watcher?.close();
        setTimeout(() => this.watch(), RESCAN_MS).unref();
      });
    } catch (e) {
      this.logger
        .forTenant(SYSTEM_SLUG)
        .error(
          { event: 'tenant.watch_failed', err: e },
          'No se pudo vigilar la carpeta de empresas, se revisa cada 10 s',
        );
    }
  }

  /** Nombre, tamano y fecha de cada .json: cambia si cambia cualquier empresa. */
  private firmaCarpeta(): string {
    try {
      return readdirSync(this.dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => {
          const st = statSync(join(this.dir, f));
          return `${f}:${st.size}:${st.mtimeMs}`;
        })
        .join('|');
    } catch {
      return '';
    }
  }

  list(): Tenant[] {
    return [...this.tenants.values()];
  }

  getBySlug(slug: string): Tenant | undefined {
    return this.tenants.get(slug);
  }

  /**
   * Empresa publicada en esa ruta. Solo habilitadas; si dos comparten la ruta no se publica
   * ninguna (no se adivina cual).
   */
  findByRuta(ruta: string): Tenant | undefined {
    const r = normalizarRuta(ruta);
    const found = this.list().filter((t) => t.enabled && t.route === r);
    return found.length === 1 ? found[0] : undefined;
  }

  /**
   * Empresas publicadas bajo un grupo: habilitadas, con ese `group` y con `route` propia y unica
   * (la misma regla de findByRuta: una ruta repetida no se publica, ni sola ni dentro de un grupo).
   * Si el texto es tambien la `route` de una empresa habilitada, gana la empresa (las URL que ya
   * funcionan no cambian) y no hay grupo.
   */
  findGrupo(ruta: string): { group: string; tenants: Tenant[] } | undefined {
    const g = normalizarRuta(ruta);
    if (this.list().some((t) => t.enabled && t.route === g)) return undefined;
    const tenants = this.list()
      .filter(
        (t) =>
          t.enabled && t.group === g && t.route && this.findByRuta(t.route),
      )
      .sort((a, b) => a.slug.localeCompare(b.slug));
    return tenants.length > 0 ? { group: g, tenants } : undefined;
  }

  /** Puede haber mas de una empresa con el mismo nombre de BD en hosts distintos: el llamador decide. */
  findByDb(db: string): Tenant[] {
    return this.list().filter((t) => t.db.db === db);
  }

  findByRuc(ruc: string): Tenant[] {
    return this.list().filter((t) => t.ruc === ruc);
  }

  /**
   * Misma regla que utilities.getDatabaseInfoByRuc del legacy: entre las empresas con ese RUC elige
   * la que coincide en establecimiento y punto de emision (vacio = comodin); si ninguna coincide
   * exactamente, la ultima con ese RUC. Solo considera empresas habilitadas.
   */
  selectByRuc(
    ruc: string,
    estab?: string,
    ptoEmi?: string,
  ): Tenant | undefined {
    let fallback: Tenant | undefined;
    for (const t of this.list()) {
      if (!t.enabled || t.ruc !== ruc) continue;
      fallback = t;
      if (t.estacion === '' || t.estacion === estab)
        if (t.punto === '' || t.punto === ptoEmi) return t;
    }
    return fallback;
  }

  /** Empresas habilitadas sin repetir la misma BD en el mismo host (getDatabasesDistinct del legacy). */
  distinctDatabases(): Tenant[] {
    const out: Tenant[] = [];
    for (const t of this.list()) {
      if (!t.enabled) continue;
      if (!out.some((o) => o.db.db === t.db.db && o.db.host === t.db.host))
        out.push(t);
    }
    return out;
  }

  reload(): { loaded: number; errors: string[] } {
    this.firma = this.firmaCarpeta();
    const next = new Map<string, Tenant>();
    const errors: string[] = [];
    const sys = this.logger.forTenant(SYSTEM_SLUG);

    for (const file of existsSync(this.dir) ? readdirSync(this.dir) : []) {
      if (!file.endsWith('.json')) continue;
      try {
        let raw: unknown;
        try {
          raw = JSON.parse(readFileSync(join(this.dir, file), 'utf8'));
        } catch {
          // el mensaje nativo de JSON.parse puede citar un trozo del archivo (y ahi hay credenciales)
          throw new Error('JSON invalido');
        }
        const parsed = tenantSchema.safeParse(raw);
        if (!parsed.success) {
          throw new Error(
            parsed.error.issues
              .map((i) => `${i.path.join('.')}: ${i.message}`)
              .join('; '),
          );
        }
        const t = parsed.data;
        if (file !== `${t.slug}.json`)
          throw new Error(`el archivo debe llamarse ${t.slug}.json`);
        if (next.has(t.slug)) throw new Error(`slug duplicado '${t.slug}'`);
        next.set(t.slug, t);
      } catch (e) {
        const msg = `${file}: ${(e as Error).message}`;
        errors.push(msg);
        sys.error(
          { event: 'tenant.load_failed', file },
          `Config de empresa invalida, se conserva la version anterior si existia -> ${msg}`,
        );
        // conservar la version valida anterior de esa empresa
        const slug = file.replace(/\.json$/, '');
        const prev = this.tenants.get(slug);
        if (prev && !next.has(slug)) next.set(slug, prev);
      }
    }

    for (const slug of next.keys())
      if (!this.tenants.has(slug))
        sys.info({ event: 'tenant.added', slug }, `Empresa agregada: ${slug}`);
    for (const slug of this.tenants.keys())
      if (!next.has(slug))
        sys.warn(
          { event: 'tenant.removed', slug },
          `Empresa retirada: ${slug}`,
        );
    for (const t of next.values())
      if (t.logLevel) this.logger.setLevel(t.slug, t.logLevel);

    const rutas = new Map<string, string[]>();
    for (const t of next.values())
      if (t.enabled && t.route)
        rutas.set(t.route, [...(rutas.get(t.route) ?? []), t.slug]);
    for (const slugs of rutas.values())
      if (slugs.length > 1)
        sys.error(
          { event: 'tenant.ruta_duplicada', slugs },
          `Ruta repetida, no se publica ninguna de: ${slugs.join(', ')}`,
        );

    this.validarGrupos(next, sys);

    this.tenants = next;
    sys.info(
      { event: 'tenant.reloaded', count: next.size },
      `Empresas cargadas: ${next.size}`,
    );
    return { loaded: next.size, errors };
  }

  /** Avisos al cargar: grupos con una sola empresa, empresas sin ruta, choques con rutas o con la app. */
  private validarGrupos(
    next: Map<string, Tenant>,
    sys: ReturnType<TenantLoggerService['forTenant']>,
  ) {
    const grupos = new Map<string, Tenant[]>();
    for (const t of next.values())
      if (t.enabled && t.group)
        grupos.set(t.group, [...(grupos.get(t.group) ?? []), t]);
    for (const [g, miembros] of grupos) {
      const slugs = miembros.map((m) => m.slug);
      const sinRuta = miembros.filter((m) => !m.route).map((m) => m.slug);
      const rutaRepetida = miembros
        .filter(
          (m) =>
            m.route &&
            [...next.values()].filter((o) => o.enabled && o.route === m.route)
              .length > 1,
        )
        .map((m) => m.slug);
      if (rutaRepetida.length > 0)
        sys.warn(
          {
            event: 'tenant.grupo_ruta_repetida',
            group: g,
            slugs: rutaRepetida,
          },
          `Grupo '${g}': 'route' repetida, no aparecen en el grupo: ${rutaRepetida.join(', ')}`,
        );
      sys.info(
        { event: 'tenant.grupo_cargado', group: g, slugs },
        `Grupo '${g}': ${slugs.join(', ')}`,
      );
      if (sinRuta.length > 0)
        sys.warn(
          { event: 'tenant.grupo_sin_ruta', group: g, slugs: sinRuta },
          `Grupo '${g}': sin 'route' no aparecen en el listado: ${sinRuta.join(', ')}`,
        );
      if (miembros.length - sinRuta.length - rutaRepetida.length < 2)
        sys.warn(
          { event: 'tenant.grupo_incompleto', group: g, slugs },
          `Grupo '${g}': menos de 2 empresas publicadas (${slugs.join(', ')})`,
        );
      const choque = [...next.values()].filter(
        (t) => t.enabled && t.route === g,
      );
      if (choque.length > 0)
        sys.error(
          { event: 'tenant.grupo_choca_con_ruta', group: g, slugs },
          `Grupo '${g}' coincide con la route de ${choque.map((c) => c.slug).join(', ')}: gana la empresa, el grupo no se publica`,
        );
      if (RESERVADAS.has(g))
        sys.error(
          { event: 'tenant.grupo_reservado', group: g },
          `Grupo '${g}' es un nombre reservado de la app: en el puerto local no se publica`,
        );
    }
  }
}
