import type { DiffTrackerApi, InlineReviewStatus } from './api';
import { DiffTracker } from './diffTracker';

export class DiffTrackerApiImpl implements DiffTrackerApi {
    public readonly onDidChangeRecordingState;
    public readonly onDidTrackChanges;
    public readonly onDidChangeBaselineState;

    constructor(
        private readonly tracker: DiffTracker,
        private readonly inlineReviewStatus: () => InlineReviewStatus
    ) {
        this.onDidChangeRecordingState = tracker.onDidChangeRecordingState;
        this.onDidTrackChanges = tracker.onDidTrackChanges;
        this.onDidChangeBaselineState = tracker.onDidChangeBaselineState;
    }

    public startRecording(): Promise<void> {
        return this.tracker.resumeRecording();
    }

    public stopRecording(): void {
        this.tracker.stopRecording();
    }

    public isRecording(): boolean {
        return this.tracker.getIsRecording();
    }

    public getBaselineState(): 'idle' | 'building' | 'ready' {
        return this.tracker.getBaselineState();
    }

    public getTrackedChanges() {
        return this.tracker.getTrackedChanges();
    }

    public getTrackedChangesAfterFlush() {
        return this.tracker.getTrackedChangesAfterFlush();
    }

    public getChangeBlocks(filePath: string) {
        return this.tracker.getChangeBlocks(filePath);
    }

    public getInlineReviewStatus(): InlineReviewStatus {
        return this.inlineReviewStatus();
    }
}
