import type { SupportedLanguages } from '@pierre/diffs';

export type ReviewStyle = 'split' | 'unified';
export type ReviewTheme = 'light' | 'dark';
export type ReviewChangeType = 'added' | 'modified' | 'deleted';

export type ReviewChangeBlock = {
    blockId: string;
    blockIndex: number;
    startLine: number;
    endLine: number;
    type: ReviewChangeType;
    originalStartLine?: number;
    originalEndLine?: number;
    currentLineNumbers?: number[];
    originalLineNumbers?: number[];
};

export type ReviewUiStrings = {
    previousChange: string;
    nextChange: string;
    changePosition: string;
    splitView: string;
    splitViewHelp: string;
    unifiedView: string;
    unifiedViewHelp: string;
    wrapLongLines: string;
    disableLineWrapping: string;
    showAllUnchangedLines: string;
    collapseUnchangedLines: string;
    rejectEveryPendingInFile: string;
    keepEveryPendingInFile: string;
    keepAndSetBaseline: string;
    reject: string;
    keep: string;
    rejectThisPendingNumber: string;
    keepThisPendingNumber: string;
    noChangesDetected: string;
    goToChangeBlock: string;
    changeTypes: Record<ReviewChangeType, string>;
};

export type ReviewBootstrap = {
    filePath: string;
    fileName: string;
    originalContent: string;
    currentContent: string;
    lang: SupportedLanguages;
    changeBlocks: ReviewChangeBlock[];
    hasKnownBaseline: boolean;
    initialStyle: ReviewStyle;
    initialWrap: boolean;
    initialExpandAll: boolean;
    initialRevealBlockId?: string;
    initialThemeType: ReviewTheme;
    strings: ReviewUiStrings;
};

export type ReviewMutationCommand = 'revertBlock' | 'keepBlock' | 'revertAll' | 'keepAll';

export type ReviewWebviewToHostMessage =
    | {
        command: 'revertBlock' | 'keepBlock';
        requestId: string;
        filePath: string;
        changeBlockId?: string;
        changeBlockIndex?: number;
    }
    | {
        command: 'revertAll' | 'keepAll';
        requestId: string;
        filePath: string;
    }
    | { command: 'setStyle'; style: ReviewStyle }
    | { command: 'setWrap'; wrap: boolean }
    | { command: 'setExpandAll'; expandAll: boolean };

export type ReviewHostToWebviewMessage =
    | { command: 'setTheme'; themeType: ReviewTheme }
    | {
        command: 'actionAck';
        requestId: string;
        ok: boolean;
        cancelled: boolean;
        error?: string;
    }
    | {
        command: 'updateData';
        filePath: string;
        fileName: string;
        lang: SupportedLanguages;
        oldContents: string;
        newContents: string;
        changeBlocks: ReviewChangeBlock[];
        hasKnownBaseline: boolean;
        style: ReviewStyle;
        wrap: boolean;
        expandAll: boolean;
    }
    | { command: 'revealBlock'; blockId: string };

export type ReviewMutationRequest = {
    scope: 'block' | 'global';
    command: ReviewMutationCommand;
    blockId?: string;
};
