import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Element allowlist for stored brief Markdown. Raw HTML is skipped (no
 * rehype-raw, no dangerouslySetInnerHTML); links and images are unwrapped to
 * their text, so a brief never loads or links to anything outside the app.
 */
const ALLOWED_ELEMENTS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "strong",
  "em",
  "del",
  "code",
  "pre",
  "ul",
  "ol",
  "li",
  "blockquote",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
];

/*
 * The page already has an h1 (tab title) and an h2 per card, so Markdown
 * headings shift down two levels. Only `children` (and `start` on ordered
 * lists) pass through: no attributes from the Markdown reach the DOM.
 */
const COMPONENTS: Components = {
  h1: ({ children }) => <h3 className="mt-1 mb-2 text-lg leading-snug font-semibold text-charcoal">{children}</h3>,
  h2: ({ children }) => <h4 className="mt-5 mb-2 text-base font-semibold text-charcoal">{children}</h4>,
  h3: ({ children }) => <h5 className="mt-4 mb-1.5 text-[0.95rem] font-semibold text-charcoal">{children}</h5>,
  h4: ({ children }) => <h6 className="mt-3 mb-1 text-sm font-semibold text-charcoal">{children}</h6>,
  h5: ({ children }) => <h6 className="mt-3 mb-1 text-sm font-semibold text-charcoal">{children}</h6>,
  h6: ({ children }) => <h6 className="mt-3 mb-1 text-sm font-semibold text-charcoal">{children}</h6>,
  p: ({ children }) => <p className="my-2 leading-relaxed">{children}</p>,
  strong: ({ children }) => <strong className="font-semibold text-charcoal">{children}</strong>,
  em: ({ children }) => <em>{children}</em>,
  del: ({ children }) => <del>{children}</del>,
  br: () => <br />,
  hr: () => <hr className="my-4 border-card-border" />,
  code: ({ children }) => <code className="rounded bg-mist px-1 py-0.5 text-[0.9em]">{children}</code>,
  pre: ({ children }) => <pre className="my-3 overflow-x-auto rounded-xl bg-mist p-3 text-sm whitespace-pre-wrap">{children}</pre>,
  ul: ({ children }) => <ul className="my-2 list-disc pl-5">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="my-2 list-decimal pl-5">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="my-1 pl-0.5 leading-relaxed">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="brief-callout my-3 rounded-r-xl border-l-4 border-terracotta bg-terracotta-soft px-3 py-1 text-charcoal">
      {children}
    </blockquote>
  ),
  table: ({ children }) => (
    <div className="brief-table-wrap my-3 overflow-x-auto rounded-xl border border-card-border">
      <table className="w-full border-collapse text-left text-sm">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="border-b border-card-border bg-mist">{children}</thead>,
  tbody: ({ children }) => <tbody>{children}</tbody>,
  tr: ({ children }) => <tr className="border-t border-card-border first:border-t-0">{children}</tr>,
  th: ({ children }) => <th className="px-3 py-2 align-top font-semibold text-charcoal">{children}</th>,
  td: ({ children }) => <td className="px-3 py-2 align-top">{children}</td>,
};

/** Renders a stored brief's contentMd (GFM tables), never raw HTML. */
export default function BriefMarkdown({ markdown }: { markdown: string }) {
  return (
    <div className="brief-doc text-[0.95rem] text-charcoal">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        allowedElements={ALLOWED_ELEMENTS}
        unwrapDisallowed
        components={COMPONENTS}
      >
        {markdown}
      </Markdown>
    </div>
  );
}
