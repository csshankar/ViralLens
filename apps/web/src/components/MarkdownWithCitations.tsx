"use client";

import { Citation } from "@virallens/shared";
import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface MarkdownWithCitationsProps {
  content: string;
  citations?: Citation[];
  onSelectCitation?: (citation: Citation) => void;
}

function renderTextWithCitations(
  text: string,
  citations: Citation[],
  onSelectCitation?: (citation: Citation) => void
): React.ReactNode {
  return text.split(/(\[\d+\])/g).map((part, idx) => {
    const match = part.match(/^\[(\d+)\]$/);
    if (!match) return part;

    const num = Number(match[1]);
    const citation = citations.find((c) => c.index === num);
    if (!citation) return part;

    return (
      <button
        key={`${idx}-${num}`}
        type="button"
        onClick={() => onSelectCitation?.(citation)}
        title={
          citation.deleted
            ? "Source deleted by user"
            : `${citation.documentTitle} (v${citation.versionNumber ?? "?"}${
                citation.pageStart ? `, p.${citation.pageStart}` : ""
              })`
        }
        className={`font-mono-meta mx-0.5 inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-semibold align-baseline transition ${
          citation.deleted
            ? "border-hairline bg-paper-muted text-ink-muted"
            : "border-copper-600/30 bg-copper-50 text-copper-700 hover:border-copper-600 hover:bg-copper-100"
        }`}
      >
        [{num}]
      </button>
    );
  });
}

function mapChildrenWithCitations(
  children: React.ReactNode,
  citations: Citation[],
  onSelectCitation?: (citation: Citation) => void
): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (typeof child === "string") {
      return renderTextWithCitations(child, citations, onSelectCitation);
    }
    if (
      React.isValidElement<{ children?: React.ReactNode }>(child) &&
      child.type !== "code" &&
      child.type !== "pre" &&
      child.type !== "button" &&
      child.props.children !== undefined
    ) {
      return React.cloneElement(child, {
        ...child.props,
        children: mapChildrenWithCitations(child.props.children, citations, onSelectCitation),
      });
    }
    return child;
  });
}

export function MarkdownWithCitations({
  content,
  citations = [],
  onSelectCitation,
}: MarkdownWithCitationsProps) {
  const wrap =
    (Tag: "p" | "li" | "td" | "th" | "blockquote" | "h1" | "h2" | "h3") =>
    ({ children }: { children?: React.ReactNode }) =>
      <Tag>{mapChildrenWithCitations(children, citations, onSelectCitation)}</Tag>;

  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: wrap("p"),
          li: wrap("li"),
          td: wrap("td"),
          th: wrap("th"),
          blockquote: wrap("blockquote"),
          h1: wrap("h1"),
          h2: wrap("h2"),
          h3: wrap("h3"),
          table: ({ children }) => (
            <div tabIndex={0} role="region" aria-label="Data table" className="table-wrapper my-3">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
