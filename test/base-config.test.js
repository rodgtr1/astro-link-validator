import { describe, it } from 'node:test';
import assert from 'node:assert';
import { checkLinks } from '../dist/link-checker.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const baseBuildDir = join(__dirname, 'fixtures/base-build');

describe('Base Configuration', () => {
  it('should report base-prefixed links as broken when no base is configured', async () => {
    const result = await checkLinks(baseBuildDir, {
      checkExternal: false,
      verbose: false
    });

    const brokenHrefs = result.brokenLinks.map(link => link.href);
    assert(brokenHrefs.includes('/docs/'), 'Without base config, /docs/ should be broken');
    assert(brokenHrefs.includes('/docs/about/'), 'Without base config, /docs/about/ should be broken');

    console.log('✅ Base-prefixed links fail without base config (documents the original bug)');
  });

  it('should resolve base-prefixed links when base is configured', async () => {
    const result = await checkLinks(baseBuildDir, {
      checkExternal: false,
      base: '/docs',
      verbose: false
    });

    const brokenHrefs = result.brokenLinks.map(link => link.href);

    const validLinks = ['/docs/', '/docs/about/', '/docs/about', '/docs/assets/logo.png', 'assets/logo.png'];
    validLinks.forEach(href => {
      assert(!brokenHrefs.includes(href), `Should NOT report ${href} as broken`);
    });

    console.log('✅ Base-prefixed links resolve with base config');
  });

  it('should still catch genuinely broken links under a base', async () => {
    const result = await checkLinks(baseBuildDir, {
      checkExternal: false,
      base: '/docs',
      verbose: false
    });

    const brokenHrefs = result.brokenLinks.map(link => link.href);
    assert(brokenHrefs.includes('/docs/missing-page'), 'Should detect missing page under base');
    assert(brokenHrefs.includes('/no-base-page'), 'Should detect a root-relative link that omits the base');
    assert(brokenHrefs.includes('/about/'), 'Should flag an existing page linked without the base prefix');

    const missingBase = result.brokenLinks.find(link => link.href === '/about/');
    assert.strictEqual(missingBase.reason, 'invalid', 'Missing-base links should be reported as invalid');
    assert(missingBase.error.includes('/docs'), 'Error message should name the base path');

    console.log('✅ Broken links still detected under a base');
  });

  it('should accept a base with a trailing slash or without a leading slash', async () => {
    for (const base of ['/docs/', 'docs', 'docs/']) {
      const result = await checkLinks(baseBuildDir, {
        checkExternal: false,
        base,
        verbose: false
      });

      const brokenHrefs = result.brokenLinks.map(link => link.href);
      assert(!brokenHrefs.includes('/docs/about/'), `Base '${base}' should resolve /docs/about/`);
      assert(brokenHrefs.includes('/docs/missing-page'), `Base '${base}' should still catch missing pages`);
    }

    console.log('✅ Base normalization handles slash variants');
  });

  it('should treat an empty base or "/" as no base', async () => {
    const mockBuildDir = join(__dirname, 'fixtures/mock-build');

    const noBase = await checkLinks(mockBuildDir, { checkExternal: false, verbose: false });
    const slashBase = await checkLinks(mockBuildDir, { checkExternal: false, base: '/', verbose: false });
    const emptyBase = await checkLinks(mockBuildDir, { checkExternal: false, base: '', verbose: false });

    assert.strictEqual(slashBase.brokenLinks.length, noBase.brokenLinks.length, "base '/' should change nothing");
    assert.strictEqual(emptyBase.brokenLinks.length, noBase.brokenLinks.length, "base '' should change nothing");

    console.log('✅ Default base values are a no-op');
  });

  it('should apply redirect rules after stripping the base', async () => {
    const result = await checkLinks(baseBuildDir, {
      checkExternal: false,
      base: '/docs',
      redirectsFile: '_redirects',
      verbose: false
    });

    const brokenHrefs = result.brokenLinks.map(link => link.href);
    assert(!brokenHrefs.includes('/docs/old-page'), 'Redirected link should resolve after base strip');
    assert(!brokenHrefs.includes('/docs/old-base-page'), 'Redirect target written with base prefix should resolve');

    console.log('✅ Redirects work together with base config');
  });
});
