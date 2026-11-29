import { jsx as _jsx } from "react/jsx-runtime";
import { useMemo } from 'react';
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
/** Render saved detail text with Harness's shared, compact Markdown component. */
export function Markdown({ text, t }) {
    const labels = useMemo(() => ({
        code: {
            copyLabel: t('markdownCopy'),
            copiedLabel: t('markdownCopied'),
            toolbarLabels: {
                codeLabel: t('markdownCode'),
                wrapLabel: t('markdownWrap'),
                unwrapLabel: t('markdownUnwrap'),
            },
        },
        footnotes: t('markdownFootnotes'),
    }), [t]);
    return (_jsx("div", { className: "timeline-markdown", children: _jsx(MarkdownText, { text: text, labels: labels, variant: "compact" }) }));
}
//# sourceMappingURL=Markdown.js.map