import { onSettingsChanged } from './settings';
import * as vscode from 'vscode';
import { DiffTracker } from './diffTracker';
import { uiText } from './uiLocalization';

export class StatusBarManager {
    private statusBarItem: vscode.StatusBarItem;
    private baselineReadyTimer: NodeJS.Timeout | undefined;
    private readonly languageSubscription: vscode.Disposable;

    constructor(private diffTracker: DiffTracker) {
        // Create status bar item on the right side
        this.statusBarItem = vscode.window.createStatusBarItem(
            vscode.StatusBarAlignment.Right,
            100
        );

        this.statusBarItem.command = 'secondGlance.changesView.focus';
        this.updateLanguage();

        // Listen to recording state changes
        this.diffTracker.onDidChangeRecordingState(isRecording => {
            this.updateStatusBar(isRecording);
        });

        this.diffTracker.onDidChangeBaselineState(state => {
            this.updateBaselineStatus(state);
        });

        this.languageSubscription = onSettingsChanged(event => {
            if (event.affectsConfiguration('secondGlance.uiLanguage')) {
                this.updateLanguage();
                this.updateBaselineStatus(this.diffTracker.getBaselineState());
            }
        });

        // Initialize
        this.updateStatusBar(this.diffTracker.getIsRecording());
        this.statusBarItem.show();
    }

    private updateBaselineStatus(state: 'idle' | 'building' | 'ready') {
        if (this.baselineReadyTimer) {
            clearTimeout(this.baselineReadyTimer);
            this.baselineReadyTimer = undefined;
        }

        if (state === 'building') {
            this.statusBarItem.text = `$(sync~spin) ${uiText('buildingBaseline')}`;
            return;
        }

        if (state === 'ready') {
            this.statusBarItem.text = `$(check) ${uiText('baselineReady')}`;
            this.baselineReadyTimer = setTimeout(() => {
                this.baselineReadyTimer = undefined;
                this.updateStatusBar(this.diffTracker.getIsRecording());
            }, 3000);
            return;
        }

        this.updateStatusBar(this.diffTracker.getIsRecording());
    }

    private updateStatusBar(isRecording: boolean) {
        if (isRecording) {
            this.statusBarItem.text = `$(circle-filled) ${uiText('recording')}`;
        } else {
            this.statusBarItem.text = `$(circle-outline) ${uiText('notRecording')}`;
        }
    }

    private updateLanguage(): void {
        this.statusBarItem.tooltip = uiText('pendingChanges');
    }

    public dispose() {
        if (this.baselineReadyTimer) {
            clearTimeout(this.baselineReadyTimer);
            this.baselineReadyTimer = undefined;
        }
        this.languageSubscription.dispose();
        this.statusBarItem.dispose();
    }
}
