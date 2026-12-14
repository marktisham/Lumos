// Renders chat model output (markdown, sometimes with HTML tables) to HTML that
// is safe to put in innerHTML.
//
// Loaded as a plain script on the chat page, after marked and DOMPurify, and
// required by tests under Node (see the module.exports line at the end).
//
// Model output can be steered by text the model has read: a web search result,
// a symbol name, a note in the database (prompt injection). An <img> or other
// auto-loading element that points at another site would send whatever the
// model put in its URL to that site without a click. So chat output never loads
// remote content. Images become their alt text, and media, frames, forms and
// similar tags are removed. The page's Content-Security-Policy (img-src 'self')
// is a second layer.

const CHAT_FORBID_TAGS = [
  'img', 'picture', 'source', 'video', 'audio', 'track', 'iframe', 'frame', 'frameset',
  'object', 'embed', 'svg', 'math', 'form', 'input', 'button', 'select', 'textarea',
  'link', 'style', 'meta', 'base', 'template',
];
const CHAT_FORBID_ATTR = ['srcset', 'background', 'poster', 'formaction', 'action', 'ping'];

const CHAT_SANITIZE_CONFIG = {
  FORBID_TAGS: CHAT_FORBID_TAGS,
  FORBID_ATTR: CHAT_FORBID_ATTR,
};

function chatImageText(alt: unknown): string {
  // alt arrives HTML-escaped from marked; the result is sanitized again below
  const label = typeof alt === 'string' && alt.trim() ? alt.trim() : 'image';
  return `[image: ${label}]`;
}

/**
 * Build the chat renderer from the marked and DOMPurify libraries.
 * Returns a function from markdown to sanitized HTML.
 */
function createChatMarkdownRenderer(markedLib: any, purify: any): (markdown: string) => string {
  // Render markdown images as text, so no image URL ever reaches the page
  const imageRenderer = {
    renderer: {
      image(hrefOrToken: any, _title?: unknown, text?: unknown): string {
        const alt = hrefOrToken && typeof hrefOrToken === 'object' ? hrefOrToken.text : text;
        return chatImageText(alt);
      },
    },
  };
  const parser = typeof markedLib.Marked === 'function' ? new markedLib.Marked(imageRenderer) : markedLib;

  // Links in model output open in a new tab without a Referer or opener
  if (typeof purify.addHook === 'function') {
    purify.addHook('afterSanitizeAttributes', (node: any) => {
      if (node && node.tagName === 'A' && node.hasAttribute && node.hasAttribute('href')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer nofollow');
      }
    });
  }

  return (markdown: string): string => {
    const html = String(parser.parse(String(markdown ?? '')));
    return String(purify.sanitize(html, CHAT_SANITIZE_CONFIG));
  };
}

// `module` exists only under Node (tests); the browser skips this
if (typeof module !== 'undefined' && module && module.exports) {
  module.exports = { createChatMarkdownRenderer, CHAT_FORBID_TAGS };
}
