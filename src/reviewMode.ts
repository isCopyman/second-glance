import { settings } from './settings';
import * as vscode from 'vscode';

/**
 * How Pending changes are reviewed. Each mode owns one presentation and never borrows another's:
 * - gitDiff: Pending files open in the native inline diff, like Git's Working Tree.
 * - blocks: the plain editor shows old text as red rows above the green new text (Cursor/Zed).
 * - trackChanges: the plain editor strikes removed words through in place (word processor).
 */
export type ReviewMode = 'gitDiff' | 'blocks' | 'trackChanges';
export const REVIEW_MODES: readonly ReviewMode[] = ['gitDiff', 'blocks', 'trackChanges'];

/** Where the blocks mode puts each block's Keep/Reject buttons. */
export type BlocksButtonStyle = 'floating' | 'codeLens' | 'both';
export const BLOCKS_BUTTON_STYLES: readonly BlocksButtonStyle[] = ['floating', 'codeLens', 'both'];

export const reviewModeLabelKeys = {
    gitDiff: 'reviewModeGitDiff',
    blocks: 'reviewModeBlocks',
    trackChanges: 'reviewModeTrackChanges'
} as const satisfies Record<ReviewMode, string>;

export const reviewModeHelpKeys = {
    gitDiff: 'reviewModeGitDiffHelp',
    blocks: 'reviewModeBlocksHelp',
    trackChanges: 'reviewModeTrackChangesHelp'
} as const satisfies Record<ReviewMode, string>;

export const blocksButtonStyleLabelKeys = {
    floating: 'blocksButtonFloating',
    codeLens: 'blocksButtonCodeLens',
    both: 'blocksButtonBoth'
} as const satisfies Record<BlocksButtonStyle, string>;

/** Which blocks get the text buttons (CodeLens) above them. */
export type BlockCodeLensPolicy = 'all' | 'withoutFloatingToolbar' | 'none';

export function getReviewMode(): ReviewMode {
    const mode = settings().get<string>('reviewMode', 'gitDiff');
    return (REVIEW_MODES as readonly string[]).includes(mode) ? mode as ReviewMode : 'gitDiff';
}

export function getBlocksButtonStyle(): BlocksButtonStyle {
    const style = settings().get<string>('blocksButtonStyle', 'floating');
    return (BLOCKS_BUTTON_STYLES as readonly string[]).includes(style) ? style as BlocksButtonStyle : 'floating';
}

export function blockCodeLensPolicy(): BlockCodeLensPolicy {
    switch (getReviewMode()) {
        case 'gitDiff':
            return settings().get<boolean>('gitDiffCodeLens', false) ? 'all' : 'none';
        case 'blocks':
            return getBlocksButtonStyle() === 'floating' ? 'withoutFloatingToolbar' : 'all';
        case 'trackChanges':
            return 'all';
    }
}

/** Whether the blocks mode draws its floating Keep/Reject toolbar. */
export function showsFloatingToolbar(): boolean {
    return getBlocksButtonStyle() !== 'codeLens';
}

export function opensPendingFilesAsDiff(): boolean {
    return getReviewMode() === 'gitDiff' &&
        settings().get<boolean>('openPendingFilesAsDiff', true);
}

/** Settings whose change re-renders every review surface. */
export function affectsReviewPresentation(event: vscode.ConfigurationChangeEvent): boolean {
    return [
        'reviewMode',
        'blocksButtonStyle',
        'gitDiffCodeLens',
        'highlightAddedLines',
        'highlightModifiedLines',
        'highlightWordChanges',
        'showRemovedTextInline',
        'showDeletedLinesBadge'
    ].some(key => event.affectsConfiguration(`secondGlance.${key}`));
}
