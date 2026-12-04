'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkUrl, sniff, mediaCandidates, pinterestSizes } = require('../src/main/media-links');

test('links must be https and may not reach this computer or the local network', () => {
  assert.equal(checkUrl(' https://i.pinimg.com/736x/a.jpg ').hostname, 'i.pinimg.com');
  for (const value of ['http://example.com/a.png', 'file:///C:/a.png', 'https://localhost/a.png', 'https://127.0.0.1/a.png',
    'https://192.168.1.4/a.png', 'https://10.0.0.1/a', 'https://[::1]/a', 'https://printer.local/a', 'https://intranet/a',
    'https://user:secret@example.com/a.png', 'not a link', '']) {
    assert.throws(() => checkUrl(value), value);
  }
});

test('files are identified by their bytes', () => {
  const bytes = (...parts) => Buffer.concat([...parts.map(part => typeof part === 'string' ? Buffer.from(part, 'latin1') : Buffer.from(part)), Buffer.alloc(16)]);
  assert.equal(sniff(bytes([0x89], 'PNG\r\n')), 'png');
  assert.equal(sniff(bytes([0xff, 0xd8, 0xff, 0xe0])), 'jpg');
  assert.equal(sniff(bytes('GIF89a')), 'gif');
  assert.equal(sniff(bytes('RIFF', [1, 2, 3, 4], 'WEBP')), 'webp');
  assert.equal(sniff(bytes([0x1a, 0x45, 0xdf, 0xa3])), 'webm');
  assert.equal(sniff(bytes([0, 0, 0, 24], 'ftypisom')), 'mp4');
  assert.equal(sniff(bytes([0, 0, 0, 24], 'ftypavif')), 'avif');
  assert.equal(sniff(bytes([0, 0, 0, 24], 'ftypheic')), null);
  assert.equal(sniff(bytes('<!doctype html>')), null);
  assert.equal(sniff(bytes('MZ')), null);
});

test('Pinterest images are tried at original size first', () => {
  assert.deepEqual(pinterestSizes('https://i.pinimg.com/236x/ab/cd/x.jpg'),
    ['https://i.pinimg.com/originals/ab/cd/x.jpg', 'https://i.pinimg.com/736x/ab/cd/x.jpg', 'https://i.pinimg.com/236x/ab/cd/x.jpg']);
  assert.deepEqual(pinterestSizes('https://example.com/x.jpg'), ['https://example.com/x.jpg']);
});

test('pages offer their videos before images, and relative tags resolve against the page', () => {
  const html = `<meta content="/images/share.png" property="og:image">
    <meta name="twitter:image" content='https://i.pinimg.com/564x/aa/bb/p.jpg'>
    <script>{"V_480P":{"url":"https:\/\/v1.pinimg.com\/videos\/mc\/480p\/x.mp4"},"V_720P":{"url":"https:\/\/v1.pinimg.com\/videos\/mc\/720p\/x.mp4"}}</script>`;
  assert.deepEqual(mediaCandidates(html, new URL('https://www.example.com/pin/1/')), [
    'https://v1.pinimg.com/videos/mc/720p/x.mp4', 'https://v1.pinimg.com/videos/mc/480p/x.mp4',
    'https://www.example.com/images/share.png',
    'https://i.pinimg.com/originals/aa/bb/p.jpg', 'https://i.pinimg.com/736x/aa/bb/p.jpg', 'https://i.pinimg.com/564x/aa/bb/p.jpg',
  ]);
});

test('a pin offers its own source page, never a related pin or another Pinterest page', () => {
  const { pinSource } = require('../src/main/media-links');
  const page = new URL('https://www.pinterest.com/pin/1/');
  const pin = link => `{"link":${link},"linkDomain":null}`;
  assert.deepEqual(pinSource(pin('"https:\/\/www.artstation.com\/artwork\/abc"') + pin('"https://other.example/x"'), page),
    { url: 'https://www.artstation.com/artwork/abc', domain: 'artstation.com' });
  assert.equal(pinSource(pin('null') + pin('"https://other.example/x"'), page), undefined, 'Uploaded pins have no source');
  assert.equal(pinSource(pin('"https://pin.it/abc"'), page), undefined);
  assert.equal(pinSource(pin('"http://insecure.example/x"'), page), undefined);
  assert.equal(pinSource(pin('"https://www.artstation.com/a"'), new URL('https://example.com/')), undefined, 'Only Pinterest pages');
});
