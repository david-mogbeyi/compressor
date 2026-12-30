import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Phone } from '../src/phone.ts';

let phone: Phone;
before(() => { phone = new Phone((_req, res) => { res.end('the app'); }, () => '127.0.0.1'); });
after(() => phone.close());

test('only phones with the key get in', async () => {
  assert.equal(phone.host, undefined);
  const { url, qrSvg } = await phone.open();
  assert.match(qrSvg, /^<svg/);
  assert.equal((await phone.open()).url, url, 'opening twice keeps the same link');

  const link = new URL(url);
  const get = (path: string, headers = {}) => fetch(link.origin + path, { headers, redirect: 'manual' });

  assert.equal((await get('/')).status, 403);
  assert.equal((await get('//')).status, 403, 'a malformed address must not crash the app');
  assert.equal((await get('/?key=wrong')).status, 403);
  assert.equal((await get('/', { cookie: 'compressor_key=wrong' })).status, 403);

  const welcome = await get(link.pathname + link.search);
  assert.equal(welcome.status, 303);
  assert.equal(welcome.headers.get('location'), '/');
  const cookie = welcome.headers.get('set-cookie')!;
  assert.match(cookie, /HttpOnly/);

  const page = await get('/', { cookie: `other=1; ${cookie.split(';')[0]}` });
  assert.equal(await page.text(), 'the app');

  await phone.close();
  await assert.rejects(get('/'));
  assert.notEqual((await phone.open()).url, url, 'a new link after turning off');
});

test('makes a new link when the Mac changes network', async () => {
  let address = '127.0.0.1';
  const roaming = new Phone((_req, res) => { res.end(); }, () => address);
  const first = await roaming.open();
  address = 'localhost';
  const second = await roaming.open();
  assert.match(second.url, /^http:\/\/localhost:/);
  await assert.rejects(fetch(first.url));
  await roaming.close();
});

test('explains when there is no Wi-Fi', async () => {
  const offline = new Phone(() => {}, () => undefined);
  await assert.rejects(offline.open(), /Wi-Fi/);
});
