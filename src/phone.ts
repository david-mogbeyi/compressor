import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import QRCode from 'qrcode';
import { UserError } from './exec.ts';

const COOKIE = 'compressor_key';

export interface PhoneLink {
  url: string;
  qrSvg: string;
}

/** A second way in, for phones on the same Wi-Fi. Closed until asked for, and only open to the link's key. */
export class Phone {
  readonly #app: RequestListener;
  readonly #findAddress: () => string | undefined;
  #server?: Server;
  #link?: Promise<PhoneLink>;
  /** The address phones use, while phone access is on. */
  host?: string;

  constructor(app: RequestListener, findAddress = wifiAddress) {
    this.#app = app;
    this.#findAddress = findAddress;
  }

  async open(): Promise<PhoneLink> {
    // On a different network the old link leads nowhere, so start again.
    if (this.host && this.host !== this.#findAddress()) await this.close();
    this.#link ??= this.#listen().catch((error: unknown) => {
      this.#link = undefined;
      throw error;
    });
    return this.#link;
  }

  async close(): Promise<void> {
    const server = this.#server;
    this.#server = this.#link = this.host = undefined;
    if (!server) return;
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  }

  async #listen(): Promise<PhoneLink> {
    const address = this.#findAddress();
    if (!address) throw new UserError('Connect this Mac to Wi-Fi first, then try again.');

    const key = randomBytes(16).toString('hex');
    // Large videos can take a while over Wi-Fi, so uploads have no time limit.
    const server = createServer({ requestTimeout: 0 }, (req, res) => {
      // Anyone on the network can send anything here, so this must cope with malformed addresses.
      const query = new URLSearchParams(req.url?.split('?')[1]);
      if (matches(query.get('key'), key)) {
        res.writeHead(303, { location: '/', 'set-cookie': `${COOKIE}=${key}; Path=/; HttpOnly; SameSite=Lax` }).end();
      } else if (matches(readCookie(req.headers.cookie), key)) {
        this.#app(req, res);
      } else {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
          .end('This link has expired. Scan the code on your Mac again.');
      }
    });
    server.listen(0, address);
    await once(server, 'listening');
    this.#server = server;
    this.host = address;

    const url = `http://${address}:${(server.address() as AddressInfo).port}/?key=${key}`;
    return { url, qrSvg: await QRCode.toString(url, { type: 'svg', margin: 2 }) };
  }
}

function matches(given: string | null | undefined, key: string): boolean {
  return given?.length === key.length && Buffer.byteLength(given) === key.length
    && timingSafeEqual(Buffer.from(given), Buffer.from(key));
}

function readCookie(header = ''): string | undefined {
  return header.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
}

/** This Mac's home network address. Skips VPNs and anything public. */
function wifiAddress(): string | undefined {
  return Object.entries(networkInterfaces())
    .filter(([name]) => name.startsWith('en'))
    .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .flatMap(([, addresses]) => addresses ?? [])
    .find((a) => a.family === 'IPv4' && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))
    ?.address;
}
