/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See THIRD-PARTY-NOTICES in the project root.
 *  Adapted from VS Code's monospaceLineBreaksComputer.ts for review insets.
 *--------------------------------------------------------------------------------------------*/

export type WrappingIndent = 'none' | 'same' | 'indent' | 'deepIndent';

export interface LineBreakOptions {
    /** Editor wrapping column, or -1 when lines never wrap. */
    columns: number;
    tabSize: number;
    /** Pixel widths of a typical half-width and full-width character; columns are counted in half widths. */
    halfWidth: number;
    fullWidth: number;
    wrappingIndent: WrappingIndent;
    keepAll: boolean;
}

export interface LineBreaks {
    /** Offsets where each continuation row starts; empty when the line does not wrap. */
    breaks: number[];
    /** Columns of indentation drawn before every continuation row. */
    indent: number;
}

/**
 * VS Code's monospace soft-wrap algorithm (src/vs/editor/common/viewModel/monospaceLineBreaksComputer.ts,
 * `createLineBreaks` with default break characters, no injected text). Old text in a review inset
 * must break at exactly the same offsets as the editor's own lines, so this is a direct port rather
 * than a CSS approximation. It is self-contained because it is also serialized into the inset webview.
 */
export function computeLineBreaks(text: string, options: LineBreakOptions): LineBreaks {
    const BREAK_BEFORE = "([{\u2018\u201C\u3008\u300A\u300C\u300E\u3010\u3014\uFF08\uFF3B\uFF5B\uFF62\xA3\xA5\uFF04\uFFE1\uFFE5+\uFF0B";
    const BREAK_AFTER = " \t})]?|/&.,;\xA2\xB0\u2032\u2033\u2030\u2103\u3001\u3002\uFF61\uFF64\uFFE0\uFF0C\uFF0E\uFF1A\uFF1B\uFF1F\uFF01\uFF05\u30FB\uFF65\u309D\u309E\u30FD\u30FE\u30FC\u30A1\u30A3\u30A5\u30A7\u30A9\u30C3\u30E3\u30E5\u30E7\u30EE\u30F5\u30F6\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308E\u3095\u3096\u31F0\u31F1\u31F2\u31F3\u31F4\u31F5\u31F6\u31F7\u31F8\u31F9\u31FA\u31FB\u31FC\u31FD\u31FE\u31FF\u3005\u303B\uFF67\uFF68\uFF69\uFF6A\uFF6B\uFF6C\uFF6D\uFF6E\uFF6F\uFF70\u201D\u3009\u300B\u300D\u300F\u3011\u3015\uFF09\uFF3D\uFF5D\uFF63";
    const NONE = 0, BEFORE = 1, AFTER = 2, IDEOGRAPHIC = 3;
    const SPACE = 32, TAB = 9;
    const { columns, tabSize, halfWidth, fullWidth, wrappingIndent, keepAll } = options;
    const result: LineBreaks = { breaks: [], indent: 0 };
    const len = text.length;
    if (columns === -1 || len <= 1) {
        return result;
    }

    const classify = (code: number): number => {
        if (code >= 256 && ((code >= 0x3040 && code <= 0x30FF) || (code >= 0x3400 && code <= 0x4DBF) || (code >= 0x4E00 && code <= 0x9FFF))) {
            return IDEOGRAPHIC;
        }
        const char = String.fromCharCode(code);
        return BREAK_AFTER.includes(char) ? AFTER : BREAK_BEFORE.includes(char) ? BEFORE : NONE;
    };
    const isFullWidth = (code: number): boolean =>
        (code >= 0x2E80 && code <= 0xD7AF) || (code >= 0xF900 && code <= 0xFAFF) || (code >= 0xFF01 && code <= 0xFF5E);
    const isHighSurrogate = (code: number): boolean => code >= 0xD800 && code <= 0xDBFF;
    const fullColumns = fullWidth / halfWidth;
    const charColumns = (code: number, visibleColumn: number): number =>
        code === TAB ? tabSize - (visibleColumn % tabSize) : isFullWidth(code) || code < 32 ? fullColumns : 1;
    const charPixels = (code: number, visibleColumn: number): number =>
        code === TAB ? (tabSize - (visibleColumn % tabSize)) * halfWidth : isFullWidth(code) || code < 32 ? fullWidth : halfWidth;
    const canBreak = (prevClass: number, code: number, codeClass: number): boolean =>
        code !== SPACE && (
            (prevClass === AFTER && codeClass !== AFTER)
            || (prevClass !== BEFORE && codeClass === BEFORE)
            || (!keepAll && prevClass === IDEOGRAPHIC && codeClass !== AFTER)
            || (!keepAll && codeClass === IDEOGRAPHIC && prevClass !== BEFORE)
        );

    let indent = 0;
    if (wrappingIndent !== 'none') {
        const firstNonWhitespace = text.search(/[^ \t]/);
        if (firstNonWhitespace !== -1) {
            for (let index = 0; index < firstNonWhitespace; index++) {
                indent += text.charCodeAt(index) === TAB ? tabSize - (indent % tabSize) : 1;
            }
            const extraTabs = wrappingIndent === 'deepIndent' ? 2 : wrappingIndent === 'indent' ? 1 : 0;
            for (let index = 0; index < extraTabs; index++) {
                indent += tabSize - (indent % tabSize);
            }
            if (indent + fullColumns > columns) {
                indent = 0;
            }
        }
    }

    const wrappedLinePixels = (columns - indent) * halfWidth;
    let breakingPixels = columns * halfWidth;
    let breakOffset = 0;
    let breakOffsetPixels = 0;
    let prevCode = text.charCodeAt(0);
    let visibleColumn = charColumns(prevCode, 0);
    let linePixels = charPixels(prevCode, 0);
    let start = 1;
    if (isHighSurrogate(prevCode)) {
        visibleColumn += 1;
        linePixels += halfWidth;
        prevCode = text.charCodeAt(1);
        start++;
    }
    let prevClass = classify(prevCode);

    for (let index = start; index < len; index++) {
        const charStart = index;
        const code = text.charCodeAt(index);
        let codeClass: number;
        let columnsWide: number;
        let pixelsWide: number;
        if (isHighSurrogate(code)) {
            index++;
            codeClass = NONE;
            columnsWide = 2;
            pixelsWide = 2 * halfWidth;
        } else {
            codeClass = classify(code);
            columnsWide = charColumns(code, visibleColumn);
            pixelsWide = charPixels(code, visibleColumn);
        }

        if (canBreak(prevClass, code, codeClass)) {
            breakOffset = charStart;
            breakOffsetPixels = linePixels;
        }
        visibleColumn += columnsWide;
        linePixels += pixelsWide;

        if (linePixels > breakingPixels) {
            if (breakOffset === 0 || linePixels - breakOffsetPixels > wrappedLinePixels) {
                breakOffset = charStart;
                breakOffsetPixels = linePixels - pixelsWide;
            }
            const lineStart = result.breaks.length > 0 ? result.breaks[result.breaks.length - 1] : 0;
            if (breakOffset > lineStart) {
                result.breaks.push(breakOffset);
                breakingPixels = breakOffsetPixels + wrappedLinePixels;
                breakOffset = 0;
            }
        }
        prevCode = code;
        prevClass = codeClass;
    }

    result.indent = result.breaks.length > 0 ? indent : 0;
    return result;
}
