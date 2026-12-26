import * as vscode from 'vscode';
import type { DiffTracker } from './diffTracker';
import { blocksAtLines } from './inlineReviewModel';
import { uiText, uiTextFormat } from './uiLocalization';

/**
 * Keep and Reject for the pending block at the cursor as quick fixes (Ctrl+. or the light bulb).
 * VS Code's diff editor shrinks the hunk toolbar of a block that starts at the first line, and the
 * light bulb of its inline view offers only Copy and Revert, so this entry is always there.
 */
export class ReviewCodeActionProvider implements vscode.CodeActionProvider {
    static readonly metadata: vscode.CodeActionProviderMetadata = {
        providedCodeActionKinds: [vscode.CodeActionKind.QuickFix]
    };

    constructor(private readonly diffTracker: DiffTracker) {}

    provideCodeActions(document: vscode.TextDocument, range: vscode.Range | vscode.Selection): vscode.CodeAction[] {
        if (!this.diffTracker.getIsRecording() || document.uri.scheme !== 'file') {
            return [];
        }
        const filePath = document.uri.fsPath;
        // Like the CodeLens: an unsaved buffer acts on its draft blocks for this version only.
        const draft = document.isDirty ? this.diffTracker.getDraftPreview(document) : undefined;
        if (!draft && (this.diffTracker.isDocumentOutOfSyncWithTrackedChange(document) || !this.diffTracker.hasKnownBaseline(filePath))) {
            return [];
        }
        const blocks = draft ? draft.blocks : this.diffTracker.getChangeBlocks(filePath);
        const found = blocksAtLines(blocks, range.start.line + 1, range.end.line + 1);
        return found.flatMap(block => {
            const index = blocks.indexOf(block) + 1;
            const title = (single: 'keepThisPending' | 'rejectThisPending', numbered: 'keepThisPendingNumber' | 'rejectThisPendingNumber') =>
                found.length === 1 ? uiText(single) : uiTextFormat(numbered, { index });
            const action = (keep: boolean) => {
                const codeAction = new vscode.CodeAction(
                    keep ? title('keepThisPending', 'keepThisPendingNumber') : title('rejectThisPending', 'rejectThisPendingNumber'),
                    vscode.CodeActionKind.QuickFix
                );
                codeAction.command = draft
                    ? { title: codeAction.title, command: keep ? 'secondGlance.keepDraftBlock' : 'secondGlance.rejectDraftBlock', arguments: [document.uri, block.blockId, document.version] }
                    : { title: codeAction.title, command: keep ? 'secondGlance.keepBlock' : 'secondGlance.revertBlock', arguments: [filePath, block.blockId] };
                return codeAction;
            };
            return [action(true), action(false)];
        });
    }
}
