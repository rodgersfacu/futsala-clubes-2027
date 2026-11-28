// La aplicación publicada en Cloudflare, sin depender de ninguna computadora.
//
// - Los archivos de public/ los sirve Cloudflare directamente (ver wrangler.toml).
// - Todo lo demás pasa por un único Durable Object, "futsala", que guarda la base en su
//   propio SQLite y atiende los pedidos de a uno, como el servidor de Node.
// - La aplicación es la misma de siempre: server/aplicacion.js y server/db.js.
import { DurableObject } from 'cloudflare:workers';
import esquema from '../esquema.sql';
import { usarMotorExterno, abrirBase } from '../db.js';
import { atender, errorInterno, LIMITE_CUERPO } from '../aplicacion.js';
import { ErrorNegocio } from '../lib/errores.js';
import { conexionDurable } from './motor.js';
import { atenderSistema } from './sistema.js';

export class BaseFutsala extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // La aplicación lee su configuración de process.env, como en una computadora.
    for (const [clave, valor] of Object.entries(env)) {
      if (typeof valor === 'string' && process.env[clave] === undefined) process.env[clave] = valor;
    }
    usarMotorExterno({ abrir: () => conexionDurable(ctx.storage), esquema });
    ctx.blockConcurrencyWhile(async () => {
      abrirBase();
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/_sistema/')) {
        return await atenderSistema({ request, url, env: this.env, storage: this.ctx.storage, esquema });
      }
      return aRespuesta(await atender({ req: comoNode(request, url), url, leerCuerpo: () => leerCuerpo(request) }));
    } catch (error) {
      console.error('Error no controlado:', error);
      return aRespuesta(errorInterno());
    }
  }
}

/** El pedido con la forma del de node:http, que es la que esperan auth.js y rutas.js. */
function comoNode(request, url) {
  const headers = {};
  for (const [clave, valor] of request.headers) headers[clave] = valor;
  // El HTTPS lo pone Cloudflare: estos datos salen de la dirección real del pedido y
  // pisan lo que haya mandado el navegador.
  headers['x-forwarded-proto'] = url.protocol.replace(':', '');
  headers['x-forwarded-host'] = url.host;
  headers.host = url.host;
  return {
    method: request.method,
    headers,
    socket: { remoteAddress: headers['cf-connecting-ip'] || 'desconocida', encrypted: url.protocol === 'https:' },
  };
}

async function leerCuerpo(request) {
  if (Number(request.headers.get('content-length') || 0) > LIMITE_CUERPO) {
    throw new ErrorNegocio('El contenido enviado es demasiado grande.');
  }
  const texto = await request.text();
  if (texto.length > LIMITE_CUERPO) throw new ErrorNegocio('El contenido enviado es demasiado grande.');
  return texto;
}

function aRespuesta({ estado, cabeceras, cuerpo }) {
  const headers = new Headers();
  for (const [clave, valor] of cabeceras) headers.append(clave, valor);
  const sinCuerpo = estado === 303 || estado === 204;
  return new Response(sinCuerpo ? null : cuerpo, { status: estado, headers });
}

export default {
  async fetch(request, env) {
    // ensayo.futsalagestion.com.ar tiene su propia base, separada de la real, para
    // probar sin tocar nada de lo que usa el equipo.
    const nombre = new URL(request.url).hostname.startsWith('ensayo.') ? 'ensayo' : 'futsala';
    const base = env.BASE.get(env.BASE.idFromName(nombre));
    return base.fetch(request);
  },
};
