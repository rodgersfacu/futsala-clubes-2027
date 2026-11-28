// Atiende un pedido y devuelve la respuesta, sin saber quién la transporta.
//
// Lo usan los dos lugares donde corre la aplicación: el servidor de Node de
// server/index.js y el Worker de Cloudflare de server/cloudflare/worker.js. Cada uno
// arma `req` con la misma forma que el pedido de node:http (method, headers en
// minúsculas, socket.remoteAddress) y escribe lo que esto devuelve.
import * as auth from './auth.js';
import { rutas } from './web/rutas.js';
import * as varias from './web/paginas/varias.js';
import {
  ErrorNegocio,
  ErrorConflictoVersion,
  ErrorNoEncontrado,
  traducirErrorSqlite,
} from './lib/errores.js';

const COOKIE_AVISO = 'futsala_aviso';
export const LIMITE_CUERPO = 1_000_000;

/**
 * @param {object} pedido
 * @param {{method: string, headers: object, socket?: object}} pedido.req
 * @param {URL} pedido.url
 * @param {() => Promise<string>} pedido.leerCuerpo  texto del formulario
 * @returns {Promise<{estado: number, cabeceras: [string, string][], cuerpo: string|Uint8Array}>}
 */
export async function atender({ req, url, leerCuerpo }) {
  const ruta = decodeURIComponent(url.pathname);

  const cookies = auth.leerCookies(req.headers.cookie);
  const usuario = auth.usuarioDeSesion(cookies);
  const csrf = auth.tokenCsrf(usuario?.id);
  const avisos = leerAviso(cookies);

  const coincidencia = buscarRuta(req.method, ruta);
  if (!coincidencia) {
    return responder(404, {
      html: varias.error({
        usuario,
        csrf,
        avisos,
        datos: { titulo: 'No encontramos esa pantalla', mensaje: `La dirección ${ruta} no existe.`, volverA: '/' },
      }),
    });
  }

  let cuerpo = {};
  if (req.method === 'POST') {
    cuerpo = formulario(await leerCuerpo());

    // Mismo origen: una petición POST desde otro sitio no se atiende.
    const sitio = req.headers['sec-fetch-site'];
    if (sitio && sitio !== 'same-origin' && sitio !== 'none') {
      return responder(403, { texto: 'Petición rechazada: origen distinto.' });
    }
    if (!auth.validarCsrf(usuario?.id, cuerpo.csrf)) {
      return responder(403, {
        html: varias.error({
          usuario,
          csrf,
          avisos,
          datos: {
            titulo: 'La sesión cambió',
            mensaje: 'El formulario venía de otra sesión. Volvé a cargar la pantalla e intentá de nuevo.',
            volverA: ruta,
          },
        }),
      });
    }
  }

  const ctx = {
    req,
    usuario,
    csrf,
    avisos,
    params: coincidencia.params,
    query: url.searchParams,
    cuerpo,
    ruta,
  };

  try {
    const resultado = await coincidencia.manejador(ctx);
    return responder(200, resultado);
  } catch (error) {
    return manejarError({ error, ctx });
  }
}

/** Respuesta para un error que se escapó de todo lo anterior. */
export function errorInterno() {
  return {
    estado: 500,
    cabeceras: [['content-type', 'text/plain; charset=utf-8']],
    cuerpo: 'Error interno del servidor.',
  };
}

function formulario(texto) {
  const datos = {};
  for (const [clave, valor] of new URLSearchParams(texto).entries()) datos[clave] = valor;
  return datos;
}

function manejarError({ error, ctx }) {
  const { usuario, csrf, avisos, ruta } = ctx;

  if (error instanceof ErrorConflictoVersion) {
    return responder(409, {
      html: varias.conflictoVersion({ usuario, csrf, avisos, datos: { error } }),
    });
  }

  if (error instanceof ErrorNegocio) {
    // En un POST se vuelve a la pantalla anterior con el mensaje; en un GET se muestra la página.
    if (ctx.req.method === 'POST') {
      const volver = destinoDeRetorno(ctx);
      return responder(303, {
        redirect: volver,
        aviso: { tono: error.estado === 403 ? 'alerta' : 'aviso', texto: error.message, ayuda: error.ayuda },
      });
    }
    const esFaltante = error instanceof ErrorNoEncontrado;
    return responder(error.estado, {
      html: varias.error({
        usuario,
        csrf,
        avisos,
        datos: {
          titulo: esFaltante ? 'No encontramos ese registro' : error.estado === 403 ? 'Sin permiso' : 'No se pudo continuar',
          mensaje: error.message,
          ayuda: error.ayuda || (error.estado === 403 && !usuario ? 'Elegí una identidad en la pantalla de acceso.' : null),
          volverA: error.estado === 403 && !usuario ? '/sesion' : '/',
        },
      }),
    });
  }

  const traducido = traducirErrorSqlite(error);
  if (traducido) {
    console.warn('Restricción de base:', error.message);
    if (ctx.req.method === 'POST') {
      return responder(303, {
        redirect: destinoDeRetorno(ctx),
        aviso: {
          tono: 'alerta',
          texto: traducido,
          ayuda: 'La regla la aplicó la base de datos, no solo la pantalla.',
        },
      });
    }
  }

  console.error('Error inesperado:', error);
  return responder(500, {
    html: varias.error({
      usuario,
      csrf,
      avisos,
      datos: {
        titulo: 'Algo falló',
        mensaje: traducido || 'Ocurrió un error inesperado. El cambio no se guardó.',
        volverA: ruta,
      },
    }),
  });
}

function destinoDeRetorno(ctx) {
  const referer = ctx.req.headers.referer;
  if (referer) {
    try {
      const url = new URL(referer);
      if (url.host === (ctx.req.headers.host || url.host)) return `${url.pathname}${url.search}${url.hash}`;
    } catch {
      // referer inválido: se usa el destino por defecto
    }
  }
  return '/';
}

function buscarRuta(metodo, ruta) {
  const partes = ruta.replace(/\/+$/, '').split('/').filter(Boolean);
  for (const [metodoRuta, patron, manejador] of rutas) {
    if (metodoRuta !== metodo) continue;
    const partesPatron = patron.split('/').filter(Boolean);
    if (partesPatron.length !== partes.length) continue;
    const params = {};
    let coincide = true;
    for (let i = 0; i < partesPatron.length; i += 1) {
      const esperado = partesPatron[i];
      if (esperado.startsWith(':')) {
        params[esperado.slice(1)] = partes[i];
      } else if (esperado !== partes[i]) {
        coincide = false;
        break;
      }
    }
    if (coincide) return { manejador, params };
  }
  return null;
}

function responder(estado, resultado = {}) {
  const cookies = [...(resultado.cookies || [])];

  if (resultado.aviso) {
    cookies.push(
      `${COOKIE_AVISO}=${encodeURIComponent(JSON.stringify(resultado.aviso))}; Path=/; SameSite=Lax; Max-Age=30`,
    );
  }

  if (resultado.redirect) {
    return {
      estado: 303,
      cabeceras: [['location', resultado.redirect], ...cookies.map((c) => ['set-cookie', c])],
      cuerpo: '',
    };
  }

  if (resultado.archivo) {
    return {
      estado,
      cabeceras: [
        ['content-type', resultado.archivo.tipo],
        ['content-disposition', `attachment; filename="${resultado.archivo.nombre}"`],
        ['cache-control', 'no-store'],
      ],
      cuerpo: resultado.archivo.contenido,
    };
  }

  // Se limpia el aviso ya mostrado.
  cookies.push(`${COOKIE_AVISO}=; Path=/; SameSite=Lax; Max-Age=0`);
  return {
    estado,
    cabeceras: [
      ['content-type', resultado.texto ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8'],
      ['cache-control', 'no-store'],
      ['x-content-type-options', 'nosniff'],
      ['referrer-policy', 'same-origin'],
      ...cookies.map((c) => ['set-cookie', c]),
    ],
    cuerpo: resultado.texto || resultado.html || '',
  };
}

function leerAviso(cookies) {
  const bruto = cookies[COOKIE_AVISO];
  if (!bruto) return [];
  try {
    const aviso = JSON.parse(bruto);
    if (aviso && typeof aviso.texto === 'string') {
      return [{ tono: aviso.tono || 'info', texto: aviso.texto, ayuda: aviso.ayuda || null }];
    }
  } catch {
    // aviso corrupto: se descarta
  }
  return [];
}
