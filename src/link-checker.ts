import { promises as fs } from 'node:fs';
import { join, resolve, dirname, relative, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import type { Link, BrokenLink, LinkCheckResult, LinkValidatorOptions } from './types';
import { loadRedirects, findRedirectRule, applyRedirectRule, type RedirectRule } from './redirects.js';

/**
 * Maximum number of redirects to follow before treating a link as a redirect loop
 */
const MAX_REDIRECT_DEPTH = 10;

/**
 * Extract links from HTML content using Cheerio
 */
export function extractLinksFromHtml(html: string, sourceFile: string): Link[] {
  const $: CheerioAPI = load(html);
  const links: Link[] = [];

  // Extract href links (a, link tags)
  $('a[href], link[href]').each((_, element) => {
    const href = $(element).attr('href');
    const text = $(element).text().trim() || $(element).attr('title') || href || '';

    if (href && !hasNonHttpScheme(href)) {
      links.push({
        href,
        text,
        sourceFile,
        type: categorizeLink(href),
      });
    }
  });

  // Extract src links (img, script, iframe, source, etc.)
  $('img[src], script[src], iframe[src], source[src], video[src], audio[src]').each((_, element) => {
    const src = $(element).attr('src');
    const alt = $(element).attr('alt') || $(element).attr('title') || src || '';

    if (src && !src.startsWith('data:') && !src.startsWith('blob:')) {
      links.push({
        href: src,
        text: alt,
        sourceFile,
        type: 'asset',
      });
    }
  });

  // Extract srcset links
  $('img[srcset], source[srcset]').each((_, element) => {
    const srcset = $(element).attr('srcset');
    if (srcset) {
      const srcs = parseSrcset(srcset);
      srcs.forEach(src => {
        if (!src.startsWith('data:') && !src.startsWith('blob:')) {
          links.push({
            href: src,
            text: $(element).attr('alt') || src,
            sourceFile,
            type: 'asset',
          });
        }
      });
    }
  });

  return links;
}

/**
 * True for hrefs with a URL scheme other than http(s), such as mailto:, tel:,
 * sms:, javascript: or data:. These cannot be resolved to a file or fetched.
 * A single-letter "scheme" is left alone so Windows-style paths aren't caught.
 */
function hasNonHttpScheme(href: string): boolean {
  const match = /^([a-z][a-z0-9+.-]+):/i.exec(href.trim());
  return match !== null && !/^https?$/i.test(match[1]);
}

/**
 * Categorize a link based on its href
 */
function categorizeLink(href: string): 'internal' | 'external' | 'asset' | 'anchor' {
  // Anchor links
  if (href.startsWith('#')) {
    return 'anchor';
  }

  // External links
  if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('//')) {
    return 'external';
  }

  // Check if it's an asset based on file extension
  const ext = extname(href.split('?')[0].split('#')[0]).toLowerCase();
  const assetExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.svg', '.webp', '.avif',
                          '.css', '.js', '.json', '.pdf', '.zip', '.mp4', '.webm',
                          '.mp3', '.wav', '.woff', '.woff2', '.ttf', '.eot', '.ico'];

  if (assetExtensions.includes(ext)) {
    return 'asset';
  }

  return 'internal';
}

/**
 * Parse srcset attribute to extract individual URLs
 */
function parseSrcset(srcset: string): string[] {
  // Follows the HTML spec's candidate parsing: the URL is a run of
  // non-whitespace characters (commas inside it are part of the URL, e.g.
  // Cloudinary's w_400,h_300), trailing commas end the URL, and the
  // descriptors run until the next comma.
  const urls: string[] = [];
  let i = 0;

  while (i < srcset.length) {
    while (i < srcset.length && /[\s,]/.test(srcset[i])) i++;
    if (i >= srcset.length) break;

    let url = '';
    while (i < srcset.length && !/\s/.test(srcset[i])) url += srcset[i++];

    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      while (i < srcset.length && srcset[i] !== ',') i++;
    }

    if (url) urls.push(url);
  }

  return urls;
}

/**
 * Build an anchored regex from a wildcard pattern.
 * A `*` matches any run of characters, including `/`. A leading globstar segment
 * matches the empty string too, so the default include pattern covers both
 * `index.html` and `blog/index.html`.
 */
function wildcardToRegExp(pattern: string): RegExp {
  let source = '';

  for (let i = 0; i < pattern.length; i++) {
    if (pattern.startsWith('**/', i)) {
      source += '(?:.*/)?';
      i += 2;
    } else if (pattern[i] === '*') {
      while (pattern[i + 1] === '*') i++;
      source += '.*';
    } else {
      source += pattern[i].replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }

  return new RegExp(`^${source}$`);
}

/**
 * Match a link href against an `exclude` pattern.
 * Patterns containing `*` match as wildcards against the whole href; patterns
 * without one keep the original substring behaviour.
 */
function matchesExcludePattern(href: string, pattern: string): boolean {
  if (!pattern.includes('*')) {
    return href.includes(pattern);
  }

  return wildcardToRegExp(pattern).test(href);
}

/**
 * Match a build-relative file path (always posix separators) against an
 * `include` pattern. A pattern without wildcards matches the path exactly.
 */
function matchesIncludePattern(relativePath: string, pattern: string): boolean {
  return wildcardToRegExp(pattern).test(relativePath);
}

/**
 * Normalize a base path (Astro's `base` config) to `/prefix` form.
 * Returns '' when there is nothing to strip ('' or '/').
 */
function normalizeBase(base?: string): string {
  let normalized = (base ?? '').trim();
  if (normalized === '' || normalized === '/') {
    return '';
  }
  if (!normalized.startsWith('/')) {
    normalized = '/' + normalized;
  }
  return normalized.replace(/\/+$/, '');
}

/**
 * Strip the base prefix from a root-relative href. A href outside the base
 * is returned unchanged and will be reported broken, since it would not
 * resolve on the deployed site either.
 */
function stripBase(href: string, base: string): string {
  if (!base) {
    return href;
  }
  if (href === base) {
    return '/';
  }
  if (href.startsWith(base + '/')) {
    return href.slice(base.length);
  }
  return href;
}

/**
 * Validate that a resolved path is within the build directory
 * Prevents path traversal attacks
 */
function validatePath(filePath: string, buildDir: string): boolean {
  const resolved = resolve(filePath);
  const basePath = resolve(buildDir);
  return resolved === basePath || resolved.startsWith(basePath + sep);
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Check if an internal link/asset exists in the build directory
 * Also follows redirects to avoid false positives for redirected URLs
 */
async function checkInternalLink(link: Link, buildDir: string, redirects: RedirectRule[], base: string): Promise<BrokenLink | null> {
  const { href } = link;

  // Skip external URLs - they should be handled by checkExternalLink
  if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('//')) {
    return null;
  }

  // Handle anchor links - they're valid if the file exists
  if (href.startsWith('#')) {
    return null; // Skip anchor-only links for now
  }

  // Remove hash fragments and query parameters for file checking
  let cleanHref = href.split('#')[0].split('?')[0];

  // Root-relative links carry the site's base prefix, but the build output
  // does not — strip it before matching redirects or files. A root-relative
  // link without the prefix would 404 on the deployed site even when a
  // matching file exists in the build output, so report it.
  if (cleanHref.startsWith('/')) {
    const stripped = stripBase(cleanHref, base);
    if (base && stripped === cleanHref) {
      return {
        ...link,
        error: `Root-relative link does not start with the base path '${base}'`,
        reason: 'invalid'
      };
    }
    cleanHref = stripped;
  }

  // Follow any redirect rules before touching the file system. Rules can chain
  // (and can cycle), so cap how many hops we take.
  if (redirects.length > 0) {
    let hops = 0;

    while (cleanHref.startsWith('/')) {
      const redirectRule = findRedirectRule(cleanHref, redirects);
      if (!redirectRule) {
        break;
      }

      if (++hops > MAX_REDIRECT_DEPTH) {
        return {
          ...link,
          error: `Redirect loop: more than ${MAX_REDIRECT_DEPTH} redirects followed from ${href}`,
          reason: 'invalid'
        };
      }

      const redirectTarget = applyRedirectRule(cleanHref, redirectRule);

      // Redirect target is external, consider the original link valid
      if (!redirectTarget.startsWith('/')) {
        return null;
      }

      cleanHref = stripBase(redirectTarget, base).split('#')[0].split('?')[0];
    }
  }

  // Hrefs are percent-encoded (Astro encodes non-ASCII and space slugs), but
  // the files on disk use the decoded names.
  try {
    cleanHref = decodeURI(cleanHref);
  } catch {
    return {
      ...link,
      error: 'Malformed percent-encoding in URL',
      reason: 'invalid'
    };
  }

  // Convert to file system path
  let filePath: string;

  if (cleanHref.startsWith('/')) {
    // Root-relative path
    filePath = join(buildDir, cleanHref.substring(1));
  } else {
    // Relative path
    const sourceDir = dirname(join(buildDir, relative(buildDir, link.sourceFile)));
    filePath = resolve(sourceDir, cleanHref);
  }

  // Normalize path separators
  filePath = filePath.replace(/[/\\\\]/g, sep);

  // Validate path to prevent directory traversal attacks
  if (!validatePath(filePath, buildDir)) {
    return {
      ...link,
      error: 'Invalid path - outside build directory',
      reason: 'invalid'
    };
  }

  // A directory only resolves when it has an index.html; a plain file
  // resolves as-is. existsSync alone would accept any directory.
  if (await isFile(filePath) || await isFile(join(filePath, 'index.html'))) {
    return null;
  }

  // Extensionless page links can also map to page.html (build.format 'file')
  if (!extname(filePath) && await isFile(filePath + '.html')) {
    return null;
  }

  return {
    ...link,
    error: `File not found: ${relative(buildDir, filePath)}`,
    reason: 'not-found'
  };
}

/**
 * Check if an external link is accessible
 */
async function checkExternalLink(link: Link, timeout: number = 5000): Promise<BrokenLink | null> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    // fetch() cannot parse protocol-relative URLs; browsers would use the
    // page's scheme, and a deployed site is served over https.
    const url = link.href.startsWith('//') ? 'https:' + link.href : link.href;

    const response = await fetch(url, {
      method: 'HEAD',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; astro-link-checker/1.0.0)'
      }
    });

    clearTimeout(timeoutId);

    if (response.ok) {
      return null; // Link is valid
    }

    return {
      ...link,
      error: `HTTP ${response.status}: ${response.statusText}`,
      reason: 'network-error'
    };
  } catch (error) {
    if (error instanceof Error) {
      if (error.name === 'AbortError') {
        return {
          ...link,
          error: `Request timeout after ${timeout}ms`,
          reason: 'timeout'
        };
      }

      return {
        ...link,
        error: error.message,
        reason: 'network-error'
      };
    }

    return {
      ...link,
      error: 'Unknown error',
      reason: 'network-error'
    };
  }
}

/**
 * Get all files in a directory recursively that match the include patterns
 */
async function getHtmlFiles(dir: string, include: string[] = ['**/*.html']): Promise<string[]> {
  const files: string[] = [];

  async function walk(currentDir: string): Promise<void> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);

      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        // Patterns are always written with posix separators
        const relativePath = relative(dir, fullPath).split(sep).join('/');

        if (include.some(pattern => matchesIncludePattern(relativePath, pattern))) {
          files.push(fullPath);
        }
      }
    }
  }

  await walk(dir);
  return files;
}

/**
 * Check links in a single HTML file
 */
async function checkLinksInFile(
  filePath: string,
  buildDir: string,
  redirects: RedirectRule[],
  options: {
    checkExternal: boolean;
    exclude: string[];
    externalTimeout: number;
    base: string;
  }
): Promise<{ links: Link[], brokenLinks: BrokenLink[] }> {
  const html = await fs.readFile(filePath, 'utf-8');
  const links = extractLinksFromHtml(html, filePath);
  const brokenLinks: BrokenLink[] = [];

  // Process links concurrently in batches of 10
  const BATCH_SIZE = 10;
  for (let i = 0; i < links.length; i += BATCH_SIZE) {
    const batch = links.slice(i, i + BATCH_SIZE);
    const batchPromises = batch.map(async (link) => {
      // Skip excluded patterns
      if (options.exclude.some(pattern => matchesExcludePattern(link.href, pattern))) {
        return null;
      }

      if (link.type === 'external') {
        if (options.checkExternal) {
          return await checkExternalLink(link, options.externalTimeout);
        }
      } else if (link.type === 'internal' || link.type === 'asset') {
        return await checkInternalLink(link, buildDir, redirects, options.base);
      }
      return null;
    });

    const batchResults = await Promise.all(batchPromises);
    brokenLinks.push(...batchResults.filter((result): result is BrokenLink => result !== null));
  }

  return { links, brokenLinks };
}

/**
 * Main function to check all links in the build directory
 */
export async function checkLinks(
  buildDir: string,
  options: LinkValidatorOptions = {}
): Promise<LinkCheckResult> {
  const resolvedOptions = {
    checkExternal: false,
    failOnBrokenLinks: true,
    exclude: [],
    include: ['**/*.html'],
    externalTimeout: 5000,
    verbose: false,
    redirectsFile: undefined as string | undefined,
    base: undefined as string | undefined,
    ...options
  };

  const checkOptions = { ...resolvedOptions, base: normalizeBase(resolvedOptions.base) };

  const buildDirPath = typeof buildDir === 'string' ? buildDir : fileURLToPath(buildDir);

  // Load redirects from the specified file (if configured)
  const redirects = await loadRedirects(buildDirPath, resolvedOptions.redirectsFile);
  if (resolvedOptions.verbose && redirects.length > 0) {
    console.log(`📍 Loaded ${redirects.length} redirect rules from ${resolvedOptions.redirectsFile}`);
  }

  const htmlFiles = await getHtmlFiles(buildDirPath, resolvedOptions.include);

  const result: LinkCheckResult = {
    totalLinks: 0,
    brokenLinks: [],
    checkedFiles: [],
    skippedFiles: []
  };

  // Process files concurrently in batches for better performance
  const FILE_BATCH_SIZE = 5; // Process 5 files at once

  for (let i = 0; i < htmlFiles.length; i += FILE_BATCH_SIZE) {
    const batch = htmlFiles.slice(i, i + FILE_BATCH_SIZE);
    const batchPromises = batch.map(async (filePath) => {
      try {
        const fileResult = await checkLinksInFile(filePath, buildDirPath, redirects, checkOptions);
        return {
          success: true as const,
          filePath,
          links: fileResult.links,
          brokenLinks: fileResult.brokenLinks
        };
      } catch (error) {
        return {
          success: false as const,
          filePath,
          error: error instanceof Error ? error.message : String(error)
        };
      }
    });

    const batchResults = await Promise.all(batchPromises);

    // Process batch results
    for (const fileResult of batchResults) {
      if (fileResult.success) {
        result.totalLinks += fileResult.links.length;
        result.brokenLinks.push(...fileResult.brokenLinks);
        result.checkedFiles.push(relative(buildDirPath, fileResult.filePath));

        if (resolvedOptions.verbose) {
          console.log(`Checked ${fileResult.links.length} links in ${relative(buildDirPath, fileResult.filePath)}`);
        }
      } else {
        result.skippedFiles.push(relative(buildDirPath, fileResult.filePath));
        if (resolvedOptions.verbose) {
          console.warn(`Skipped ${relative(buildDirPath, fileResult.filePath)}: ${fileResult.error}`);
        }
      }
    }
  }

  return result;
}
