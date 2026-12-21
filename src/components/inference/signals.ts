/**
 * PageSignals contract — defined by inference (inference_decisions.md §2),
 * produced by the scraper content script, cached per tab by the orchestrator.
 * Ephemeral only: messages + chrome.storage.session; never persisted to IDB.
 */
export type PageSignals = {
  url: string; // full URL
  hostname: string; // "github.com"
  path_segments: string[]; // ["react", "docs", "use-state"]
  title: string; // <title> / og:title
  meta_description: string; // <meta name=description> / og:description
  text_excerpt: string; // first ~1000 chars of visible main text (scraper cap)
  language?: string;
};
