// Rich text: Markdown + syntax-highlighted code + KaTeX math + RTL (Hebrew/Arabic).
import { marked } from "https://cdn.jsdelivr.net/npm/marked@12.0.2/lib/marked.esm.js";
import DOMPurify from "https://cdn.jsdelivr.net/npm/dompurify@3.1.6/dist/purify.es.mjs";
import hljs from "https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.10.0/build/es/highlight.min.js";
import verilog from "https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.10.0/build/es/languages/verilog.min.js";
import tcl from "https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.10.0/build/es/languages/tcl.min.js";
import katex from "https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.mjs";

hljs.registerLanguage("verilog", verilog);
hljs.registerAliases(["systemverilog", "sverilog", "uvm"], { languageName: "verilog" });
hljs.registerLanguage("tcl", tcl);

marked.setOptions({ gfm: true, breaks: true });

const CODE_RE = /(```[\s\S]*?```|`[^`\n]+`)/g;
// $$display$$ or $inline$ (no space right inside the $ signs, so "$5 and $10" stays text)
const MATH_RE = /\$\$([\s\S]+?)\$\$|\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g;
const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th";

/** Render user text into a sanitized element. */
export function renderRich(text, words = []) {
  const math = [];
  // pull math out of non-code parts so Markdown doesn't mangle "_" and "*"
  const src = (text || "").split(CODE_RE).map((part, i) =>
    i % 2 ? part : part.replace(MATH_RE, (_, block, inline) => {
      math.push({ tex: block ?? inline, display: block != null });
      return `%%MATH${math.length - 1}%%`;
    })
  ).join("");

  let html = DOMPurify.sanitize(marked.parse(src), { ADD_ATTR: ["target"] });
  html = html.replace(/%%MATH(\d+)%%/g, (_, i) => {
    const m = math[+i];
    return katex.renderToString(m.tex, { displayMode: m.display, throwOnError: false });
  });

  const el = document.createElement("div");
  el.className = "rich";
  el.innerHTML = html;

  el.querySelectorAll(BLOCKS).forEach((b) => b.setAttribute("dir", "auto"));
  el.querySelectorAll("pre").forEach((p) => p.setAttribute("dir", "ltr"));
  el.querySelectorAll("pre code").forEach((c) => {
    const lang = [...c.classList].find((k) => k.startsWith("language-"))?.slice(9);
    if (lang && !hljs.getLanguage(lang)) c.className = ""; // unknown language -> auto-detect
    hljs.highlightElement(c);
  });
  el.querySelectorAll("a").forEach((a) => { a.target = "_blank"; a.rel = "noopener noreferrer"; });

  if (words.length) markWords(el, words);
  return el;
}

/** Wrap search words in <mark>, skipping math. */
function markWords(root, words) {
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest(".katex") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const parts = n.nodeValue.split(re);
    if (parts.length < 2) continue;
    const frag = document.createDocumentFragment();
    parts.forEach((p, i) => {
      if (!p) return;
      if (i % 2) { const m = document.createElement("mark"); m.textContent = p; frag.append(m); }
      else frag.append(p);
    });
    n.replaceWith(frag);
  }
}

export const FORMAT_HELP =
  "**bold**  *italic*  `code`  ```verilog … ```  - lists  $x^2$  $$\\frac{a}{b}$$";
