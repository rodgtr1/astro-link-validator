export interface LinkValidatorOptions {
  /**
   * Whether to check external links (default: false)
   */
  checkExternal?: boolean;

  /**
   * Whether to fail the build on broken links (default: true)
   */
  failOnBrokenLinks?: boolean;

  /**
   * Patterns to exclude from link validation, matched against the link href.
   * A `*` matches any run of characters (e.g. '/admin/*', '*.pdf');
   * a pattern without a `*` matches as a substring.
   */
  exclude?: string[];

  /**
   * Wildcard patterns for files to check, matched against paths relative to the
   * build directory (default: ['** /*.html'])
   */
  include?: string[];

  /**
   * Timeout for external link validation in milliseconds (default: 5000)
   */
  externalTimeout?: number;

  /**
   * Whether to show verbose output (default: false)
   */
  verbose?: boolean;

  /**
   * Path to redirects file (relative to build directory or absolute path)
   * When provided, the validator will respect redirect rules before marking links as broken
   * Common formats: '_redirects' (Netlify), 'vercel.json', 'netlify.toml'
   */
  redirectsFile?: string;

  /**
   * The site's base path (Astro's `base` config). Astro prefixes generated
   * URLs with it while the output files stay at the root of the build
   * directory, so the prefix is stripped before resolving links to files.
   * The Astro integration reads this from the Astro config automatically;
   * set it only when calling `checkLinks` directly.
   */
  base?: string;
}

export interface Link {
  href: string;
  text: string;
  line?: number;
  column?: number;
  sourceFile: string;
  type: 'internal' | 'external' | 'asset' | 'anchor';
}

export interface BrokenLink extends Link {
  error: string;
  reason: 'not-found' | 'network-error' | 'timeout' | 'invalid';
}

export interface LinkCheckResult {
  totalLinks: number;
  brokenLinks: BrokenLink[];
  checkedFiles: string[];
  skippedFiles: string[];
}