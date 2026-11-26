import { sqlStr } from '../database/sql.util.js';
import type { Tenant } from './tenant.types.js';

/**
 * Que documentos pertenecen a una empresa: su RUC y, si los define, su establecimiento y punto
 * de emision (admiten lista separada por comas; vacio = todos). Las rutas por empresa aplican esto
 * en el servidor, sin confiar en los filtros que envia el navegador.
 */
const lista = (valor: string): string[] =>
  valor
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

const permite = (valores: string[], v: unknown): boolean =>
  valores.length === 0 || valores.includes(String(v));

/** Condiciones (con ` AND ` inicial) para limitar ce_comprobante a la empresa. */
export function condicionEmpresa(tenant: Tenant): string {
  let sql = ` AND ruc_emisor = ${sqlStr(tenant.ruc)}`;
  // numero_comprobante = EEE-PPP-SSSSSSSSS
  for (const [valor, desde] of [
    [tenant.estacion, 1],
    [tenant.punto, 5],
  ] as const) {
    const valores = lista(valor);
    if (valores.length > 0)
      sql += ` AND SUBSTR(numero_comprobante, ${desde}, 3) IN (${valores.map(sqlStr).join(',')})`;
  }
  return sql;
}

/** El RUC, establecimiento y punto (de un XML) son de la empresa. */
export function emisorDeEmpresa(
  tenant: Tenant,
  ruc: unknown,
  estab: unknown,
  punto: unknown,
): boolean {
  return (
    ruc === tenant.ruc &&
    permite(lista(tenant.estacion), estab) &&
    permite(lista(tenant.punto), punto)
  );
}

/**
 * La clave de acceso del SRI (49 digitos) es de la empresa: fecha(8) tipo(2) RUC(13) ambiente(1)
 * establecimiento(3) punto(3) ...
 */
export function claveDeEmpresa(tenant: Tenant, clave: unknown): boolean {
  const c = String(clave ?? '');
  return (
    /^\d{49}$/.test(c) &&
    emisorDeEmpresa(
      tenant,
      c.slice(10, 23),
      c.slice(24, 27),
      c.slice(27, 30),
    )
  );
}
