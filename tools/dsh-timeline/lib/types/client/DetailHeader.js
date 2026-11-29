import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Button, IconChevronLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
/** A compact back control sits beside the detail title in both task and report views. */
export function DetailHeader({ title, back, children, t, }) {
    return (_jsxs("header", { className: "timeline-detail-header", children: [_jsx(Button, { className: "timeline-icon-button", "aria-label": t('back'), title: t('back'), "data-detail-back": true, onClick: back, children: _jsx(IconChevronLeftOutlineRegular, { size: 18 }) }), _jsx("h2", { children: title }), children] }));
}
//# sourceMappingURL=DetailHeader.js.map