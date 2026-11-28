import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkLinks, extractLinksFromHtml } from '../dist/link-checker.js';

describe('Link resolution regressions', () => {
  let root;
  let buildDir;
  let brokenHrefs;

  before(async () => {
    // <root>/dist is the build dir; <root>/dist-evil shares its path prefix
    root = await mkdtemp(join(tmpdir(), 'alv-'));
    buildDir = join(root, 'dist');

    await mkdir(join(buildDir, 'café'), { recursive: true });
    await mkdir(join(buildDir, 'my post'), { recursive: true });
    await mkdir(join(buildDir, 'images'), { recursive: true });
    await mkdir(join(root, 'dist-evil'), { recursive: true });

    await writeFile(join(buildDir, 'café', 'index.html'), '<p>cafe</p>');
    await writeFile(join(buildDir, 'my post', 'index.html'), '<p>post</p>');
    await writeFile(join(buildDir, 'images', 'logo.png'), 'png');
    await writeFile(join(buildDir, 'about.html'), '<p>about</p>');
    await writeFile(join(root, 'dist-evil', 'secret.html'), 'secret');

    await writeFile(join(buildDir, 'index.html'), `
      <a href="/caf%C3%A9/">encoded non-ascii</a>
      <a href="/my%20post/">encoded space</a>
      <a href="/missing%20page/">encoded missing</a>
      <a href="/bad%ZZ/">malformed encoding</a>
      <a href="/images/">directory without index.html</a>
      <a href="/images/logo.png">file</a>
      <a href="/about">extensionless .html</a>
      <a href="../dist-evil/secret.html">sibling prefix</a>
      <a href="sms:+15555555555">sms</a>
      <a href="ftp://example.com/file">ftp</a>
      <a href="viber://chat?number=1">viber</a>
    `);

    const result = await checkLinks(buildDir);
    brokenHrefs = result.brokenLinks.map(link => link.href);
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('decodes percent-encoded hrefs before looking up files', () => {
    assert(!brokenHrefs.includes('/caf%C3%A9/'));
    assert(!brokenHrefs.includes('/my%20post/'));
    assert(brokenHrefs.includes('/missing%20page/'));
  });

  it('reports malformed percent-encoding', () => {
    assert(brokenHrefs.includes('/bad%ZZ/'));
  });

  it('treats a directory without index.html as broken', () => {
    assert(brokenHrefs.includes('/images/'));
    assert(!brokenHrefs.includes('/images/logo.png'));
    assert(!brokenHrefs.includes('/about'));
  });

  it('rejects paths in a sibling directory that shares the build dir prefix', () => {
    assert(brokenHrefs.includes('../dist-evil/secret.html'));
  });

  it('skips hrefs with non-http schemes', () => {
    const links = extractLinksFromHtml(
      '<a href="sms:1">a</a><a href="ftp://x/y">b</a><a href="viber://c">c</a>' +
      '<a href="MAILTO:a@b.c">d</a><a href="https://x.com">e</a><a href="/ok">f</a>',
      'index.html'
    );
    assert.deepStrictEqual(links.map(l => l.href), ['https://x.com', '/ok']);
    assert(!brokenHrefs.some(href => /^(sms|ftp|viber):/.test(href)));
  });

  it('keeps commas that are part of a srcset URL', () => {
    const links = extractLinksFromHtml(
      '<img srcset="https://cdn.example/w_400,h_300/a.jpg 1x, /b.jpg 2x,/c.jpg">',
      'index.html'
    );
    assert.deepStrictEqual(links.map(l => l.href), [
      'https://cdn.example/w_400,h_300/a.jpg',
      '/b.jpg',
      '/c.jpg',
    ]);
  });
});

describe('Protocol-relative external links', () => {
  it('fetches //host links over https instead of failing to parse', async () => {
    const root = await mkdtemp(join(tmpdir(), 'alv-'));
    await writeFile(join(root, 'index.html'), '<a href="//example.invalid/">x</a>');

    const originalFetch = globalThis.fetch;
    const requested = [];
    globalThis.fetch = async (url) => {
      requested.push(String(url));
      return new Response(null, { status: 200 });
    };

    try {
      const result = await checkLinks(root, { checkExternal: true });
      assert.deepStrictEqual(requested, ['https://example.invalid/']);
      assert.strictEqual(result.brokenLinks.length, 0);
    } finally {
      globalThis.fetch = originalFetch;
      await rm(root, { recursive: true, force: true });
    }
  });
});
