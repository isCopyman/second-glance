import { PersistentReview } from './persistentReview';
import { ProjectRules, ScopeSettings, gitMetadata, gitPattern, latexLog, explainScope } from './scopeRules';
import { MAX_TRACKABLE_FILE_SIZE_BYTES, isLikelyBinary, ReviewScope } from './pendingStore';
import { CurrentFileState, FileFingerprint } from './reviewSession';
import type { SessionFiles } from './sessionFiles';
import type { PendingScopeRescanResult } from './types';
import type { WorkspaceHost, Observation, Root, FileRef, SavedDocument, SearchPattern, Subscription } from './workspaceHost';
import * as path from 'path';
import * as fs from 'fs';
import ignore, { Ignore } from 'ignore';
import {
    analyzeEnabledVSCodeExcludePatterns,
    resolveVSCodeExcludeSourceEnabled,
    VSCodeExcludeMatcher,
    VSCodeExcludeSource
} from './vscodeExcludeMatcher';
import { getFileIdentityKey } from './fileIdentity';

type FileObservation = 'change' | 'create' | 'rescan';

interface PendingExternalChange {
    timer: NodeJS.Timeout;
    sequence: number;
    uri: FileRef;
    baselineMissingConfirmed: boolean;
}

interface PendingBaselineWatcherEvent {
    uri: FileRef;
    baselineMissingConfirmed: boolean;
}

type ReadTextFileResult =
    | { kind: 'text'; content: string; fingerprint: FileFingerprint }
    | { kind: 'missing' }
    | { kind: 'untrackable'; fingerprint: FileFingerprint }
    | { kind: 'unavailable'; fingerprint?: FileFingerprint };

const DEFAULT_EXCLUDE_DIRECTORY_NAMES = ['.git', '.vscode', 'node_modules', 'out', 'dist', 'build', 'coverage', 'tmp'];
const UNITY_ROOT_EXCLUDE_DIRECTORY_NAMES = ['Library', 'Temp', 'Logs', 'obj', 'UserSettings', 'MemoryCaptures'];
const LATEX_OUTPUT_PATTERNS = [
    '*.aux', '*.fls', '*.fdb_latexmk', '*.synctex*', '*.bbl', '*.blg', '*.bcf', '*.run.xml',
    '*.out', '*.toc', '*.lof', '*.lot', '*.xdv', '*.nav', '*.snm', '*.vrb'
];
const KNOWN_BINARY_FILE_EXTENSIONS = new Set([
    '.7z', '.arrow', '.avi', '.bin', '.bmp', '.bz2', '.ckpt', '.dll', '.doc', '.docx',
    '.dylib', '.exe', '.feather', '.gif', '.gz', '.h5', '.hdf5', '.ico', '.jpeg', '.jpg',
    '.mkv', '.mov', '.mp3', '.mp4', '.nc', '.npy', '.npz', '.onnx', '.otf', '.parquet',
    '.pdf', '.png', '.ppt', '.pptx', '.pt', '.pth', '.rar', '.safetensors', '.so', '.tar',
    '.tif', '.tiff', '.ttf', '.wav', '.webp', '.woff', '.woff2', '.xls', '.xlsx', '.xz', '.zip'
]);

export type CaptureFailure = 'baselineResetFailedStopped' | 'baselineInitializationFailedStopped' | 'settingsChanged';

export function knownBinary(file: string): boolean {
    return KNOWN_BINARY_FILE_EXTENSIONS.has(path.extname(file).toLowerCase());
}

export function defaultScope(root: string, unity = true, latex = true): ScopeSettings {
    const builtins = DEFAULT_EXCLUDE_DIRECTORY_NAMES.map(name => `**/${name}/`);
    if (unity && fs.existsSync(path.join(root, 'ProjectSettings', 'ProjectVersion.txt'))) {
        builtins.push(...UNITY_ROOT_EXCLUDE_DIRECTORY_NAMES.map(name => `/${name}/`));
    }
    if (latex) builtins.push(...LATEX_OUTPUT_PATTERNS);
    return { builtins, gitignore: true, binary: true, latexLogs: latex, include: [], exclude: [], vscode: {} };
}
export type CaptureWarning = 'waitForFileOperationBeforeStart' | 'waitForFileOperationBeforeReset';

/** The host supplies editor guards, notifications and disk access. The tracker owns the watch lifecycle. */
export abstract class ReviewTracker extends PersistentReview {
    protected disposables: Subscription[] = [];
    private fileWatchers: Subscription[] = [];
    private project = new Map<string, ProjectRules>();
    private gitFiles = new Map<string, string[]>();
    private refreshAfterCapture = false;
    private restoredPending = new Set<string>();
    private ignoreMatchers = new Map<string, Ignore>();
    private vscodeExcludeMatchers = new Map<string, VSCodeExcludeMatcher>();
    private trackIncludeMatchers = new Map<string, VSCodeExcludeMatcher>();
    private ignoreResultCache = new Map<string, boolean>();
    private ignoreMatcherRefreshGeneration = 0;
    private ignoreMatcherRefreshPromise: Promise<void> | undefined;
    private readonly ignoreResultCacheMaxEntries = 5000;
    private externalWatcherEnabled = false;
    private ignoreMatchersInitializingGeneration: number | undefined;
    private pendingBaselineWatcherEvents = new Map<string, PendingBaselineWatcherEvent>();
    private pendingExternalChangeEntries = new Map<string, PendingExternalChange>();
    private nextPendingChangeSequence = 1;
    private recordingGeneration = 0;
    private rescanGeneration = 0;
    private activeFileReads = new Map<string, Promise<void>>();
    private observedFileFingerprints = new Map<string, FileFingerprint>();
    private reconciliationTimer: NodeJS.Timeout | undefined;
    private reconciliationInProgress = false;
    private reconciliationPaths = new Set<string>();
    private metadataAuditIterator: IterableIterator<string> | undefined;
    private contentAuditIterator: IterableIterator<string> | undefined;
    private readonly reconciliationIntervalMs = 30_000;
    private readonly metadataAuditBudget = 100;
    private readonly contentAuditBudget = 10;

    constructor(private readonly workspace: WorkspaceHost, files?: SessionFiles) {
        super(files);
    }

    protected abstract recordingChanged(active: boolean): void;
    protected abstract baselineChanged(state: 'ready' | 'building' | 'idle'): void;
    protected abstract hasDirtyOpenDocument(filePath: string): boolean;
    protected abstract captureFailed(code: CaptureFailure, error?: unknown): void;
    protected abstract captureWarning(code: CaptureWarning): void;
    protected abstract watcherFailed(limitReached: boolean, building: boolean): void;
    protected abstract disposeEvents(): void;

    private publishBaseline(state: 'ready' | 'building' | 'idle'): void {
        if (state === 'ready') {
            this.scheduleReviewScopeWrite();
            if (this.refreshAfterCapture) {
                this.refreshAfterCapture = false;
                void this.reloadIgnoreRules();
            }
        }
        this.baselineChanged(state);
    }

    protected scopeChanged(): void {
        this.rescanGeneration++;
        if (this.isRecording) {
            if (this.baselineBuilding) {
                this.failBaselineInitialization('settingsChanged');
                return;
            }
            this.refreshIgnoreMatchers().catch(() => undefined);
        }
    }

    // VS Code signals before save because the file watcher can win the race with didSave.
    protected noteEditorSave(filePath: string): void {
        this.editorSaveTimes.set(this.resolveFilePath(filePath), Date.now());
    }

    protected observe(event: Observation, generation = this.recordingGeneration): void {
        if (event.kind === 'saved') {
            this.trackSavedDocument(event.document);
            return;
        }
        this.reloadIgnoreRulesAfterGitignoreEdit(event.uri);
        switch (event.kind) {
            case 'change': void this.onExternalFileChanged(event.uri, generation); break;
            case 'create': void this.onExternalFileCreated(event.uri, generation); break;
            case 'delete': void this.onExternalFileDeleted(event.uri, generation); break;
        }
    }

    public async restorePersistedState(): Promise<boolean> {
        const state = await this.loadPersistedState();
        if (!state) {
            return false;
        }

        if (
            state.isRecording &&
            state.fileSnapshots.length === 0 &&
            state.filesWithoutTextBaseline.length === 0 &&
            (this.workspace.roots?.length ?? 0) > 0
        ) {
            return false;
        }

        this.clearExternalChangeTimers();
        this.lastReviewDecision = undefined;
        this.disposeFileWatchers();
        const generation = ++this.recordingGeneration;

        this.isRecording = state.isRecording;
        this.scopeHistory.clear();
        for (const record of state.scopeHistory ?? []) this.scopeHistory.set(record.file, record);
        this.previousRules = state.projectRules;
        this.restoredPending = new Set(state.pendingPaths);
        this.preferredFilePaths.clear();
        this.fileSnapshots = new Map(state.fileSnapshots.map(([filePath, content]) =>
            [this.rememberFilePath(filePath), content]
        ));
        this.baselineExistingFiles = new Set(state.baselineExistingFiles.map(filePath =>
            this.resolveFilePath(filePath)
        ));
        this.filesWithoutTextBaseline = new Set(state.filesWithoutTextBaseline.map(filePath =>
            this.rememberFilePath(filePath)
        ));
        this.filesWithUnknownBaseline = new Set(state.filesWithUnknownBaseline.map(filePath =>
            this.resolveFilePath(filePath)
        ));
        this.filesAwaitingCreateConfirmation.clear();
        this.observedFileFingerprints.clear();
        this.rebuildReconciliationPaths();
        this.clearTrackedChanges();
        this.lineChanges.clear();
        this.resetChangeBlocksCaches();
        this.inlineViews.clear();
        this.snapshotInitialized = true;
        this.baselineBuilding = false;

        try {
            await this.refreshIgnoreMatchers();
        } catch (error) {
            console.error('Failed to refresh ignore rules while restoring session state', error);
            return false;
        }

        await this.rebuildTrackedChangesFromSnapshots();
        if (generation !== this.recordingGeneration) {
            return false;
        }

        if (this.isRecording) {
            this.startExternalWatchers(generation);
        } else {
            this.externalWatcherEnabled = false;
        }

        if (this.persistedStateNeedsUpgrade) {
            this.persistedStateNeedsUpgrade = false;
            this.schedulePersistState();
        }

        return true;
    }

    public async resumeRecording(): Promise<void> {
        if (this.isRecording || this.disposed) return;
        if (!this.hasReviewBaseline()) {
            this.startRecording();
            return;
        }

        // Watch first so edits made during the catch-up scan are observed too.
        this.isRecording = true;
        this.startExternalWatchers(++this.recordingGeneration);
        this.recordingChanged(true);
        this.publishBaseline('ready');
        this.schedulePersistState();
        await this.rescanPendingScope();
    }

    public startRecording() {
        if (this.disposed) {
            return;
        }

        if (this.activeFileMutations.size > 0) {
            this.captureWarning('waitForFileOperationBeforeStart');
            return;
        }

        const generation = ++this.recordingGeneration;
        const removedFiles = this.clearBaselineState();
        this.isRecording = true;
        this.clearExternalChangeTimers();
        this.baselineBuilding = true;
        this.publishBaseline('building');
        void this.flushPersistState();

        void this.initializeRecording(generation);

        this.recordingChanged(true);
        this.emitTrackChangesEvent({
            removedFiles,
            fullRefresh: true,
            baselineChanged: true
        });
    }

    public stopRecording() {
        if (this.disposed) {
            return;
        }

        const discardIncompleteBaseline = this.baselineBuilding;
        this.recordingGeneration++;
        this.isRecording = false;
        this.baselineBuilding = false;
        this.publishBaseline('idle');
        this.lastReviewDecision = undefined;
        this.clearExternalChangeTimers();
        this.filesAwaitingCreateConfirmation.clear();
        this.disposeFileWatchers();
        if (discardIncompleteBaseline) {
            this.clearBaselineState();
        } else {
            this.resetChangeBlocksCaches();
        }
        this.schedulePersistState();
        this.recordingChanged(false);
        this.emitTrackChangesEvent({ fullRefresh: true });
    }

    public async resetBaselineToCurrentState(): Promise<boolean> {
        if (this.disposed) {
            return false;
        }

        if (this.activeFileMutations.size > 0) {
            this.captureWarning('waitForFileOperationBeforeReset');
            return false;
        }

        if (!this.isRecording) {
            const removedFiles = this.clearBaselineState();
            this.emitTrackChangesEvent({
                removedFiles,
                fullRefresh: true,
                baselineChanged: true
            });
            this.schedulePersistState();
            return true;
        }

        const generation = ++this.recordingGeneration;
        const removedFiles = this.clearBaselineState();

        this.clearExternalChangeTimers();
        this.baselineBuilding = true;
        this.publishBaseline('building');
        void this.flushPersistState();

        try {
            await this.prepareWorkspaceBaseline(generation);
        } catch (error) {
            if (generation === this.recordingGeneration) {
                this.failBaselineInitialization(
                    'baselineResetFailedStopped',
                    error
                );
            }
        } finally {
            if (generation === this.recordingGeneration) {
                // Ensure we never leave baseline-building state hanging after failures.
                if (this.isRecording && this.baselineBuilding) {
                    this.snapshotInitialized = true;
                    this.baselineBuilding = false;
                    this.publishBaseline('ready');
                }
                this.emitTrackChangesEvent({
                    removedFiles,
                    fullRefresh: true,
                    baselineChanged: true
                });
                this.schedulePersistState();
            }
        }

        return generation === this.recordingGeneration &&
            this.isRecording &&
            this.snapshotInitialized &&
            !this.baselineBuilding;
    }

    private startExternalWatchers(generation: number): void {
        this.disposeFileWatchers();
        this.externalWatcherEnabled = false;

        const folders = this.workspace.roots;
        if (!folders || folders.length === 0) {
            return;
        }

        if (!this.isRecording || generation !== this.recordingGeneration) {
            return;
        }

        try {
            for (const folder of folders) {
                this.fileWatchers.push(this.workspace.watch(folder, event => {
                    if (event.kind === 'saved') {
                        this.noteEditorSave(event.document.uri.fsPath);
                    }
                    this.observe(event, generation);
                }));
            }

            this.externalWatcherEnabled = true;
        } catch (error: any) {
            this.externalWatcherEnabled = false;
            this.disposeFileWatchers();
            this.watcherFailed(error?.code === 'ENOSPC', this.baselineBuilding);
        }

        if (this.isRecording && generation === this.recordingGeneration) {
            this.startReconciliationTimer();
        }
    }

    /** A saved .gitignore applies at once instead of after the next restart. */
    private reloadIgnoreRulesAfterGitignoreEdit(uri: FileRef): void {
        if (path.basename(uri.fsPath) === '.gitignore' &&
            (this.project.get(this.workspace.rootFor(uri)?.uri.fsPath ?? '')?.gitignore ?? this.shouldUseGitIgnoreExcludes())) {
            void this.reloadIgnoreRules();
        }
    }

    /** Re-reads every ignore source; files that became ignored leave Pending. */
    public async reloadIgnoreRules(): Promise<void> {
        if (this.baselineBuilding) {
            this.refreshAfterCapture = true;
            return;
        }
        if (!this.isRecording && !this.snapshotInitialized) {
            return;
        }
        await this.refreshIgnoreMatchers().catch(() => undefined);
    }

    private async initializeRecording(generation: number): Promise<void> {
        try {
            await this.prepareWorkspaceBaseline(generation);
        } catch (error) {
            if (this.isRecording && generation === this.recordingGeneration) {
                this.failBaselineInitialization(
                    'baselineInitializationFailedStopped',
                    error
                );
            }
        }
    }

    private async prepareWorkspaceBaseline(generation: number): Promise<void> {
        if (!this.isRecording || generation !== this.recordingGeneration) {
            return;
        }

        this.pendingBaselineWatcherEvents.clear();
        this.ignoreMatchersInitializingGeneration = generation;
        this.startExternalWatchers(generation);
        if ((this.workspace.roots?.length ?? 0) > 0 && !this.externalWatcherEnabled) {
            throw new Error('File watcher unavailable during baseline capture');
        }

        await this.initializeWorkspaceSnapshots(generation);
    }

    private disposeFileWatchers() {
        this.stopReconciliationTimer();
        this.fileWatchers.forEach(w => w.dispose());
        this.fileWatchers = [];
    }

    private clearExternalChangeTimers(): void {
        this.pendingExternalChangeEntries.forEach(entry => clearTimeout(entry.timer));
        this.pendingExternalChangeEntries.clear();
    }

    protected reviewScope(): ReviewScope | undefined {
        const folders = this.workspace.roots ?? [];
        if (folders.length === 0 || folders.some(folder => !this.ignoreMatchers.has(folder.uri.fsPath))) {
            return undefined;
        }
        return {
            version: 1,
            roots: folders.map(folder => folder.uri.fsPath),
            policies: Object.fromEntries(folders.map(folder => [folder.uri.fsPath, this.settingsFor(folder)])),
            excluded: [...this.fileSnapshots.keys()]
                .filter(filePath => this.isPathIgnored(this.workspace.file(filePath)))
                .sort((left, right) => left.localeCompare(right))
        };
    }

    private trackSavedDocument(doc: SavedDocument): void {
        if (!this.isRecording) {
            return;
        }

        if (doc.uri.scheme !== 'file') {
            return;
        }

        const filePath = this.rememberFilePath(doc.uri.fsPath);
        if (this.isPathIgnored(doc.uri)) {
            return;
        }
        if (this.filesWithoutTextBaseline.has(filePath)) {
            return;
        }

        if (!this.fileSnapshots.has(filePath)) {
            this.fileSnapshots.set(filePath, doc.getText());
            this.baselineExistingFiles.delete(filePath);
            this.filesWithUnknownBaseline.add(filePath);
            this.rememberReconciliationPath(filePath);
            this.schedulePersistState();
        }

        this.updateTrackedDiff(filePath, doc.getText());
    }

    private refreshIgnoreMatchers(): Promise<void> {
        this.ignoreMatcherRefreshGeneration++;
        if (!this.ignoreMatcherRefreshPromise) {
            this.ignoreMatcherRefreshPromise = this.runIgnoreMatcherRefreshes();
        }
        return this.ignoreMatcherRefreshPromise;
    }

    private async runIgnoreMatcherRefreshes(): Promise<void> {
        // Let refreshIgnoreMatchers publish this shared promise before an empty-workspace run can finish.
        await Promise.resolve();
        try {
            while (true) {
                const generation = this.ignoreMatcherRefreshGeneration;
                const next = new Map<string, ProjectRules>();
                const gitFiles = new Map<string, string[]>();
                const ignoreMatchers = new Map<string, Ignore>();
                const vscodeExcludeMatchers = new Map<string, VSCodeExcludeMatcher>();
                const trackIncludeMatchers = new Map<string, VSCodeExcludeMatcher>();

                try {
                    for (const folder of this.workspace.roots ?? []) {
                        const policy = new ProjectRules(this.workspace.projectRules?.(folder) ?? []);
                        next.set(folder.uri.fsPath, policy);
                        const files: string[] = [];
                        const matcher = await this.buildIgnoreMatcher(folder, policy.gitignore, files);
                        gitFiles.set(folder.uri.fsPath, files);
                        ignoreMatchers.set(folder.uri.fsPath, matcher);
                        vscodeExcludeMatchers.set(folder.uri.fsPath, this.buildVSCodeExcludeMatcher(folder));
                        const trackIncludeMatcher = this.buildTrackIncludeMatcher(folder);
                        if (trackIncludeMatcher) {
                            trackIncludeMatchers.set(folder.uri.fsPath, trackIncludeMatcher);
                        }
                    }
                } catch (error) {
                    if (generation !== this.ignoreMatcherRefreshGeneration) {
                        continue;
                    }
                    throw error;
                }

                if (generation !== this.ignoreMatcherRefreshGeneration) {
                    continue;
                }

                this.project = next;
                this.gitFiles = gitFiles;
                this.ignoreMatchers = ignoreMatchers;
                this.vscodeExcludeMatchers = vscodeExcludeMatchers;
                this.trackIncludeMatchers = trackIncludeMatchers;
                this.ignoreResultCache.clear();
                await this.applyScope();
                if (generation !== this.ignoreMatcherRefreshGeneration) continue;
                this.scheduleReviewScopeWrite();
                return;
            }
        } finally {
            this.ignoreMatcherRefreshPromise = undefined;
        }
    }

    private settingsFor(folder: Root): ScopeSettings {
        const root = folder.uri.fsPath;
        const policy = defaultScope(root, this.shouldUseUnityExcludes(), this.shouldUseLatexExcludes());
        if (!this.shouldUseBuiltInExcludes()) {
            policy.builtins = [];
            policy.latexLogs = false;
        }
        policy.gitignore = this.shouldUseGitIgnoreExcludes();
        policy.gitFiles = this.gitFiles.get(root);
        policy.include = this.getTrackIncludePatterns(folder);
        policy.exclude = this.getWatchExcludePatterns();
        policy.binary = this.shouldSkipKnownBinaryFiles(folder);
        for (const [source, key] of [['files', 'files.exclude'], ['search', 'search.exclude'], ['watcher', 'files.watcherExclude']] as const) {
            if (this.shouldUseVSCodeExcludeSource(folder, source)) policy.vscode[key] = this.getVSCodeExcludePatterns(folder, key);
        }
        return policy;
    }

    private getDefaultExcludePatterns(folder: Root): string[] {
        return defaultScope(folder.uri.fsPath, this.shouldUseUnityExcludes(), this.shouldUseLatexExcludes()).builtins;
    }

    private isUnityWorkspace(folder: Root): boolean {
        return fs.existsSync(path.join(folder.uri.fsPath, 'ProjectSettings', 'ProjectVersion.txt'));
    }

    private getBaselineFindFilesExclude(
        folder: Root
    ): SearchPattern | null | undefined {
        if (this.project.get(folder.uri.fsPath)?.expands) return this.workspace.pattern(folder, '**/.git/**');
        const useBuiltInExcludes = this.shouldUseBuiltInExcludes();
        const useFilesExcludes = this.shouldUseVSCodeExcludeSource(folder, 'files');
        const filesAnalysis = useFilesExcludes
            ? this.getVSCodeExcludePatternAnalysis(folder, 'files.exclude')
            : { patterns: [], hasInvalidPatterns: false };
        const searchPatterns = this.shouldUseVSCodeExcludeSource(folder, 'search')
            ? this.getVSCodeExcludePatterns(folder, 'search.exclude')
            : [];
        const watcherPatterns = this.shouldUseVSCodeExcludeSource(folder, 'watcher')
            ? this.getVSCodeExcludePatterns(folder, 'files.watcherExclude')
            : [];
        if (
            !useBuiltInExcludes &&
            useFilesExcludes &&
            !filesAnalysis.hasInvalidPatterns &&
            searchPatterns.length === 0 &&
            watcherPatterns.length === 0
        ) {
            return undefined;
        }

        const patterns = [
            ...this.getBuiltInFindFilesExcludePatterns(folder),
            ...filesAnalysis.patterns,
            ...searchPatterns,
            ...watcherPatterns
        ];
        const uniquePatterns = [...new Set(patterns)];
        if (uniquePatterns.length === 0) {
            return null;
        }

        // Outer-union delimiters remain safe only when they are absent from each alternative.
        const unionPatterns = uniquePatterns.length === 1
            ? uniquePatterns
            : uniquePatterns.filter(pattern => !/[{},]/.test(pattern));
        if (unionPatterns.length === 0) {
            return null;
        }
        const pattern = unionPatterns.length === 1
            ? unionPatterns[0]
            : `{${unionPatterns.join(',')}}`;
        return this.workspace.pattern(folder, pattern);
    }

    private getBaselineFindFilesInclude(folder: Root): SearchPattern {
        if (this.project.get(folder.uri.fsPath)?.expands) return this.workspace.pattern(folder, '**/*');
        const patterns = this.getTrackIncludePatterns(folder);
        let pattern = '**/*';
        if (patterns.length === 1) {
            pattern = patterns[0];
        } else if (patterns.length > 1 && patterns.every(candidate => !/[{},]/.test(candidate))) {
            pattern = `{${patterns.join(',')}}`;
        }
        return this.workspace.pattern(folder, pattern);
    }

    private getBuiltInFindFilesExcludePatterns(folder: Root): string[] {
        if (!this.shouldUseBuiltInExcludes()) {
            return [];
        }

        const patterns = DEFAULT_EXCLUDE_DIRECTORY_NAMES.map(name => `**/${name}/**`);
        if (this.shouldUseUnityExcludes() && this.isUnityWorkspace(folder)) {
            patterns.push(...UNITY_ROOT_EXCLUDE_DIRECTORY_NAMES.map(name => `${name}/**`));
        }
        if (this.shouldUseLatexExcludes()) {
            patterns.push(...LATEX_OUTPUT_PATTERNS.map(pattern => `**/${pattern}`));
        }
        return patterns;
    }

    private getGitignoreFindFilesExclude(folder: Root): SearchPattern {
        const patterns = this.getBuiltInFindFilesExcludePatterns(folder);
        if (patterns.length === 0) {
            return this.workspace.pattern(folder, '**/.git/**');
        }
        return this.workspace.pattern(
            folder,
            patterns.length === 1 ? patterns[0] : `{${patterns.join(',')}}`
        );
    }

    private shouldUseGitIgnoreExcludes(): boolean {
        return this.workspace.setting<boolean>('useGitIgnoreExcludes', true);
    }

    private shouldUseBuiltInExcludes(): boolean {
        return this.workspace.setting<boolean>('useBuiltInExcludes', true);
    }

    private shouldUseUnityExcludes(): boolean {
        return this.workspace.setting<boolean>('useUnityExcludes', true);
    }

    private shouldUseLatexExcludes(): boolean {
        return this.workspace.setting<boolean>('useLatexExcludes', true);
    }

    private isLatexLog(filePath: string): boolean {
        if (!/\.log$/i.test(filePath) || !this.shouldUseBuiltInExcludes() || !this.shouldUseLatexExcludes()) {
            return false;
        }
        return latexLog(filePath);
    }

    private shouldUseVSCodeExcludeSource(folder: Root, source: VSCodeExcludeSource): boolean {
        const keyBySource: Record<VSCodeExcludeSource, string> = {
            files: 'useVSCodeFilesExcludes',
            search: 'useVSCodeSearchExcludes',
            watcher: 'useVSCodeWatcherExcludes'
        };
        const defaultBySource: Record<VSCodeExcludeSource, boolean> = {
            files: true,
            search: false,
            watcher: false
        };

        return resolveVSCodeExcludeSourceEnabled({
            legacyExplicitValue: this.workspace.explicitBoolean(folder, 'useVSCodeExcludes'),
            source: {
                defaultValue: defaultBySource[source],
                explicitValue: this.workspace.explicitBoolean(folder, keyBySource[source])
            }
        });
    }

    private getVSCodeExcludePatterns(folder: Root, settingKey: string): string[] {
        return this.getVSCodeExcludePatternAnalysis(folder, settingKey).patterns;
    }

    private getVSCodeExcludePatternAnalysis(
        folder: Root,
        settingKey: string
    ): { patterns: string[]; hasInvalidPatterns: boolean } {
        return analyzeEnabledVSCodeExcludePatterns(this.workspace.exclusions(folder, settingKey));
    }

    private getWatchExcludePatterns(): string[] {
        const raw = this.workspace.setting<string[]>('watchExclude', []) ?? [];
        const ignoreRules: string[] = [];

        raw.forEach(line => {
            const trimmed = line.trim();
            if (!trimmed) {
                return;
            }
            ignoreRules.push(trimmed);
        });

        return ignoreRules;
    }

    private getTrackIncludePatterns(folder: Root): string[] {
        const raw = this.workspace.setting<string[]>('trackInclude', [], folder) ?? [];
        return [...new Set(raw.map(pattern => pattern.trim()).filter(Boolean))];
    }

    private buildTrackIncludeMatcher(folder: Root): VSCodeExcludeMatcher | undefined {
        const patterns = this.getTrackIncludePatterns(folder);
        if (patterns.length === 0) {
            return undefined;
        }
        return new VSCodeExcludeMatcher(patterns, process.platform === 'linux');
    }

    private shouldSkipKnownBinaryFiles(folder: Root): boolean {
        return this.workspace.setting<boolean>('skipKnownBinaryFiles', true, folder);
    }

    private hasKnownBinaryExtension(filePath: string): boolean {
        return knownBinary(filePath);
    }

    private async buildIgnoreMatcher(folder: Root, useGit = this.shouldUseGitIgnoreExcludes(), files: string[] = []): Promise<Ignore> {
        const ig = ignore();
        const watchExcludes = this.getWatchExcludePatterns();
        const basePatterns = [
            ...(this.shouldUseBuiltInExcludes() ? this.getDefaultExcludePatterns(folder) : []),
            ...watchExcludes
        ];
        ig.add(basePatterns);

        if (useGit) {
            const infoExcludePath = path.join(folder.uri.fsPath, '.git', 'info', 'exclude');
            if (fs.existsSync(infoExcludePath)) {
                try {
                    this.addGitignorePatterns(ig, fs.readFileSync(infoExcludePath, 'utf8'), '');
                } catch {
                    // ignore read errors
                }
            }

            const gitignoreFiles = (await this.workspace.list(
                this.workspace.pattern(folder, '**/.gitignore'),
                this.getGitignoreFindFilesExclude(folder)
            )).sort((left, right) => {
                const leftPath = this.toPosixPath(path.relative(folder.uri.fsPath, left.fsPath));
                const rightPath = this.toPosixPath(path.relative(folder.uri.fsPath, right.fsPath));
                const depthDifference = leftPath.split('/').length - rightPath.split('/').length;
                return depthDifference || leftPath.localeCompare(rightPath);
            });

            for (const uri of gitignoreFiles) {
                try {
                    const content = await this.workspace.read(uri);
                    const text = new TextDecoder('utf-8').decode(content);
                    const relPath = this.toPosixPath(path.relative(folder.uri.fsPath, uri.fsPath));
                    files.push(relPath);
                    const relDir = path.posix.dirname(relPath);
                    const prefix = relDir === '.' ? '' : `${relDir}/`;
                    this.addGitignorePatterns(ig, text, prefix);
                } catch {
                    // ignore read errors
                }
            }
        }

        return ig;
    }

    private buildVSCodeExcludeMatcher(folder: Root): VSCodeExcludeMatcher {
        const patterns = [
            ...(this.shouldUseVSCodeExcludeSource(folder, 'files') ? this.getVSCodeExcludePatterns(folder, 'files.exclude') : []),
            ...(this.shouldUseVSCodeExcludeSource(folder, 'search') ? this.getVSCodeExcludePatterns(folder, 'search.exclude') : []),
            ...(this.shouldUseVSCodeExcludeSource(folder, 'watcher') ? this.getVSCodeExcludePatterns(folder, 'files.watcherExclude') : [])
        ];
        const caseSensitive = process.platform === 'linux';
        return new VSCodeExcludeMatcher([...new Set(patterns)], caseSensitive);
    }

    private addGitignorePatterns(ig: Ignore, content: string, prefix: string): void {
        ig.add(content.split(/\r?\n/).map(line => gitPattern(line, prefix)));
    }

    private toPosixPath(value: string): string {
        return value.split(path.sep).join(path.posix.sep);
    }

    public testIgnorePath(inputPath?: string): { ignored: boolean; reason: string } {
        if (!inputPath || inputPath.trim().length === 0) {
            return { ignored: false, reason: 'No path provided' };
        }

        const normalizedInput = inputPath.trim();
        const folders = this.workspace.roots;
        if (!folders || folders.length === 0) {
            return { ignored: false, reason: 'No workspace folders' };
        }

        let targetFolder: Root | undefined;
        let relPath = normalizedInput;

        if (path.isAbsolute(normalizedInput)) {
            const uri = this.workspace.file(normalizedInput);
            targetFolder = this.workspace.rootFor(uri);
            if (!targetFolder) {
                return { ignored: false, reason: 'Path is outside workspace' };
            }
            relPath = this.toPosixPath(path.relative(targetFolder.uri.fsPath, normalizedInput));
        } else {
            targetFolder = folders[0];
            relPath = this.toPosixPath(relPath);
        }

        const matcher = this.ignoreMatchers.get(targetFolder.uri.fsPath);
        if (!matcher) {
            return { ignored: false, reason: 'Ignore rules not initialized yet' };
        }

        if (this.shouldSkipKnownBinaryFiles(targetFolder) && this.hasKnownBinaryExtension(relPath)) {
            return { ignored: true, reason: 'Known binary file extension' };
        }
        const project = this.project.get(targetFolder.uri.fsPath)?.decide(relPath);
        if (project) return { ignored: !project.tracked, reason: 'project ' + project.rule?.kind + ' ' + project.pattern };
        const trackIncludeMatcher = this.trackIncludeMatchers.get(targetFolder.uri.fsPath);
        if (trackIncludeMatcher && !trackIncludeMatcher.ignores(relPath)) {
            return { ignored: true, reason: 'Outside trackInclude scope' };
        }
        const vscodeMatcher = this.vscodeExcludeMatchers.get(targetFolder.uri.fsPath);
        const ignored = matcher.ignores(relPath) || (vscodeMatcher?.ignores(relPath) ?? false) ||
            this.isLatexLog(path.join(targetFolder.uri.fsPath, relPath));
        const result = { ignored, reason: ignored ? 'Matched ignore rules' : 'Not ignored' };
        return result;
    }

    protected isPathIgnored(uri: FileRef, isDirectory = false): boolean {
        if (gitMetadata(uri.fsPath)) return true;
        const folder = this.workspace.rootFor(uri);
        if (!folder) {
            return true;
        }

        const matcher = this.ignoreMatchers.get(folder.uri.fsPath);
        if (!matcher) {
            return false;
        }

        const relativePath = this.toPosixPath(path.relative(folder.uri.fsPath, uri.fsPath));
        const relPath = isDirectory ? `${relativePath}/` : relativePath;
        const project = this.project.get(folder.uri.fsPath)?.decide(relPath);
        if (project) {
            return !project.tracked || (!isDirectory && this.shouldSkipKnownBinaryFiles(folder) && knownBinary(relPath));
        }
        // Companions can appear or disappear independently of cached path rules.
        if (!isDirectory && this.isLatexLog(uri.fsPath)) return true;
        const cacheKey = `${folder.uri.fsPath}::${relPath}`;
        const cached = this.ignoreResultCache.get(cacheKey);
        if (cached !== undefined) {
            return cached;
        }

        const trackIncludeMatcher = this.trackIncludeMatchers.get(folder.uri.fsPath);
        const outsideIncludeScope = trackIncludeMatcher !== undefined && !trackIncludeMatcher.ignores(relPath);
        const binary = !isDirectory &&
            this.shouldSkipKnownBinaryFiles(folder) &&
            this.hasKnownBinaryExtension(relPath);
        const vscodeMatcher = this.vscodeExcludeMatchers.get(folder.uri.fsPath);
        const ignored = outsideIncludeScope || binary || matcher.ignores(relPath) ||
            (vscodeMatcher?.ignores(relPath) ?? false);
        this.setIgnoreResultCache(cacheKey, ignored);
        return ignored;
    }

    private async applyScope(): Promise<void> {
        const previous = this.previousRules;
        const current = Object.fromEntries([...this.project].map(([root, policy]) => [root, policy.rules]));
        const generation = this.recordingGeneration;
        const changed = JSON.stringify(previous) !== JSON.stringify(current);
        if (!this.snapshotInitialized || this.baselineBuilding) {
            this.previousRules = current;
            return;
        }
        const rejoin = new Set<string>();
        let dirty = changed;
        for (const file of this.fileSnapshots.keys()) {
            const uri = this.workspace.file(file);
            const folder = this.workspace.rootFor(uri);
            if (!folder) continue;
            const old = this.scopeHistory.get(file);
            if (!this.isPathIgnored(uri)) {
                if (old && !old.since) rejoin.add(file);
                continue;
            }
            if (old && !old.since) continue;
            const pending = this.trackedChanges.has(file) || this.restoredPending.has(file);
            if (this.lastReviewDecision?.filePath === file) this.lastReviewDecision = undefined;
            const root = folder.uri.fsPath;
            const relative = this.toPosixPath(path.relative(root, file));
            const project = this.project.get(root)!;
            const decision = pending ? explainScope(root, relative, project, this.settingsFor(folder)) : undefined;
            this.scopeHistory.set(file, { file, pending, decision });
            dirty = true;
        }
        this.restoredPending.clear();
        this.pruneIgnoredTrackedChanges();

        // Only an explicit scope expansion discovers new members. Existing snapshots
        // outside the transition are never reread or advanced.
        for (const folder of this.workspace.roots ?? []) {
            const root = folder.uri.fsPath;
            const before = new ProjectRules(previous?.[root] ?? []);
            const after = this.project.get(root)!;
            const gitChanged = (before.gitignore ?? this.shouldUseGitIgnoreExcludes()) &&
                !(after.gitignore ?? this.shouldUseGitIgnoreExcludes());
            const delta = [...before.rules.filter(r => !after.rules.some(n => r.kind === n.kind && r.pattern === n.pattern)),
                ...after.rules.filter(r => !before.rules.some(n => r.kind === n.kind && r.pattern === n.pattern))];
            const needsDiscovery = delta.some(rule => {
                if (rule.kind === 'gitignore') return false;
                if (rule.kind === 'ignore' && after.rules.includes(rule) && !rule.pattern.startsWith('!')) return false;
                if (rule.kind === 'only' || !rule.pattern.startsWith('/') || /[*?\\[]/.test(rule.pattern)) return true;
                return !this.fileSnapshots.has(this.resolveFilePath(path.join(root, rule.pattern)));
            });
            if (!gitChanged && !needsDiscovery) continue;
            const files = await this.workspace.list(this.getBaselineFindFilesInclude(folder), this.getBaselineFindFilesExclude(folder));
            if (generation !== this.recordingGeneration) return;
            for (const uri of files) {
                const file = this.resolveFilePath(uri.fsPath);
                if (this.fileSnapshots.has(file) || this.isPathIgnored(uri)) continue;
                const relative = this.toPosixPath(path.relative(root, file));
                if (before.decide(relative)?.tracked === false ||
                    (after.decide(relative)?.tracked && !before.decide(relative)?.tracked) || gitChanged) {
                    rejoin.add(this.rememberFilePath(file));
                }
            }
        }
        await this.runWithConcurrency([...rejoin], 8, async file => {
            const result = await this.readFileSnapshot(this.workspace.file(file));
            if (generation !== this.recordingGeneration || this.trackedChanges.has(file)) return;
            this.fileSnapshots.delete(file);
            this.baselineExistingFiles.delete(file);
            this.filesWithoutTextBaseline.delete(file);
            this.filesWithUnknownBaseline.delete(file);
            this.filesAwaitingCreateConfirmation.delete(file);
            this.observedFileFingerprints.delete(file);
            if (result.kind === 'text') {
                this.fileSnapshots.set(file, result.content);
                this.baselineExistingFiles.add(file);
                this.observedFileFingerprints.set(file, result.fingerprint);
            } else if (result.kind !== 'missing') {
                this.filesWithoutTextBaseline.add(file);
            }
            this.rememberReconciliationPath(file);
            this.scopeHistory.set(file, { ...this.scopeHistory.get(file), file, pending: false, since: new Date().toISOString() });
            dirty = true;
        });
        if (generation !== this.recordingGeneration) return;
        this.previousRules = current;
        if (dirty) {
            this.schedulePersistState();
            this.emitTrackChangesEvent({ fullRefresh: true });
        }
    }

    private pruneIgnoredTrackedChanges(): void {
        const removedFiles: string[] = [];

        for (const filePath of this.trackedChanges.keys()) {
            const uri = this.workspace.file(filePath);
            if (this.isPathIgnored(uri)) {
                this.clearTrackedFileState(filePath);
                removedFiles.push(filePath);
            }
        }
        for (const filePath of [...this.filesAwaitingCreateConfirmation]) {
            if (this.isPathIgnored(this.workspace.file(filePath))) {
                this.filesAwaitingCreateConfirmation.delete(filePath);
            }
        }

        if (removedFiles.length > 0) {
            this.emitTrackChangesEvent({ removedFiles });
        }
    }

    private async initializeWorkspaceSnapshots(generation: number): Promise<void> {
        const isCurrent = (): boolean =>
            this.isRecording && generation === this.recordingGeneration;
        const folders = this.workspace.roots;
        if (!folders || folders.length === 0) {
            if (!isCurrent()) {
                return;
            }
            this.ignoreMatchersInitializingGeneration = undefined;
            this.rebuildReconciliationPaths();
            this.snapshotInitialized = true;
            this.baselineBuilding = false;
            this.publishBaseline('ready');
            this.replayPendingBaselineWatcherEvents(generation);
            this.schedulePersistState();
            return;
        }

        await this.refreshIgnoreMatchers();
        if (!isCurrent()) {
            return;
        }
        if (this.ignoreMatchersInitializingGeneration === generation) {
            this.ignoreMatchersInitializingGeneration = undefined;
        }

        const enumeratedFilePaths = new Set<string>();
        for (const folder of folders) {
            if (!isCurrent()) {
                return;
            }

            const files = await this.workspace.list(
                this.getBaselineFindFilesInclude(folder),
                this.getBaselineFindFilesExclude(folder)
            );

            const candidates = files.flatMap(uri => {
                if (this.isPathIgnored(uri)) {
                    return [];
                }
                const filePath = this.rememberFilePath(uri.fsPath);
                if (enumeratedFilePaths.has(filePath)) {
                    return [];
                }
                enumeratedFilePaths.add(filePath);
                if (this.fileSnapshots.has(filePath) || this.filesWithoutTextBaseline.has(filePath)) {
                    return [];
                }
                return [{ uri, filePath }];
            });

            const batchSize = 50;
            const readConcurrency = 8;

            for (let i = 0; i < candidates.length; i += batchSize) {
                if (!isCurrent()) {
                    return;
                }

                const batch = candidates.slice(i, i + batchSize);
                await this.runWithConcurrency(batch, readConcurrency, async ({ uri, filePath }) => {
                    if (!isCurrent()) {
                        return;
                    }
                    if (this.fileSnapshots.has(filePath)) {
                        return;
                    }
                    const result = await this.readFileSnapshot(uri);
                    if (!isCurrent()) {
                        return;
                    }
                    if (result.kind === 'untrackable') {
                        this.filesWithoutTextBaseline.add(filePath);
                        this.observedFileFingerprints.set(filePath, result.fingerprint);
                        return;
                    }
                    if (result.kind === 'missing') {
                        enumeratedFilePaths.delete(filePath);
                        return;
                    }
                    if (result.kind === 'unavailable') {
                        this.filesWithoutTextBaseline.add(filePath);
                        if (result.fingerprint) {
                            this.observedFileFingerprints.set(filePath, result.fingerprint);
                        }
                        return;
                    }
                    if (this.fileSnapshots.has(filePath)) {
                        return;
                    }
                    this.fileSnapshots.set(filePath, result.content);
                    this.baselineExistingFiles.add(filePath);
                    this.observedFileFingerprints.set(filePath, result.fingerprint);
                });

                if (!isCurrent()) {
                    return;
                }

                await this.yieldToEventLoop();
            }
        }

        if (!isCurrent()) {
            return;
        }
        const removedFiles: string[] = [];
        for (const filePath of [...this.fileSnapshots.keys()]) {
            if (enumeratedFilePaths.has(filePath)) {
                this.baselineExistingFiles.add(filePath);
                this.filesWithUnknownBaseline.delete(filePath);
                this.filesAwaitingCreateConfirmation.delete(filePath);
                continue;
            }

            if (this.clearTrackedFileState(filePath)) {
                removedFiles.push(filePath);
            }
            this.fileSnapshots.delete(filePath);
            this.baselineExistingFiles.delete(filePath);
            this.filesWithUnknownBaseline.delete(filePath);
            this.filesAwaitingCreateConfirmation.delete(filePath);
            this.observedFileFingerprints.delete(filePath);
        }
        for (const filePath of [...this.filesWithoutTextBaseline]) {
            if (!enumeratedFilePaths.has(filePath)) {
                this.filesWithoutTextBaseline.delete(filePath);
                this.observedFileFingerprints.delete(filePath);
            }
        }
        this.rebuildReconciliationPaths();
        this.snapshotInitialized = true;
        if (this.baselineBuilding) {
            this.baselineBuilding = false;
            this.publishBaseline('ready');
        }
        this.replayPendingBaselineWatcherEvents(generation);
        if (removedFiles.length > 0) {
            this.emitTrackChangesEvent({ removedFiles });
        }
        this.schedulePersistState();
    }

    public async rescanPendingScope(): Promise<PendingScopeRescanResult> {
        const unavailable = (): PendingScopeRescanResult => ({
            status: 'unavailable',
            scannedFileCount: 0,
            discoveredFilePaths: [],
            missingFilePaths: [],
            refreshedFilePaths: []
        });
        if (this.disposed || !this.isRecording || this.baselineBuilding) {
            return unavailable();
        }

        const recordingGeneration = this.recordingGeneration;
        const rescanGeneration = ++this.rescanGeneration;
        const isCurrent = (): boolean =>
            !this.disposed &&
            this.isRecording &&
            !this.baselineBuilding &&
            recordingGeneration === this.recordingGeneration &&
            rescanGeneration === this.rescanGeneration;
        const cancelled = (scannedFileCount = 0): PendingScopeRescanResult => ({
            status: 'cancelled',
            scannedFileCount,
            discoveredFilePaths: [],
            missingFilePaths: [],
            refreshedFilePaths: []
        });

        await this.refreshIgnoreMatchers();
        if (!isCurrent()) {
            return cancelled();
        }

        const membersByIdentity = new Map<string, { uri: FileRef; filePath: string }>();
        for (const folder of this.workspace.roots ?? []) {
            const files = await this.workspace.list(
                this.getBaselineFindFilesInclude(folder),
                this.getBaselineFindFilesExclude(folder)
            );
            if (!isCurrent()) {
                return cancelled(membersByIdentity.size);
            }

            for (const uri of files) {
                if (this.isPathIgnored(uri)) {
                    continue;
                }
                const normalizedPath = path.normalize(uri.fsPath);
                const identity = getFileIdentityKey(normalizedPath);
                if (!membersByIdentity.has(identity)) {
                    membersByIdentity.set(identity, { uri, filePath: normalizedPath });
                }
            }
        }

        if (!isCurrent()) {
            return cancelled(membersByIdentity.size);
        }

        const knownPaths = [...new Set([
            ...this.fileSnapshots.keys(),
            ...this.filesWithoutTextBaseline.values()
        ])].filter(filePath => !this.isPathIgnored(this.workspace.file(filePath)));
        const knownIdentities = new Set(knownPaths.map(getFileIdentityKey));
        const missingFilePaths = knownPaths
            .filter(filePath => !membersByIdentity.has(getFileIdentityKey(filePath)))
            .sort((left, right) => left.localeCompare(right));
        const discoveredMembers = [...membersByIdentity.values()]
            .filter(member => !knownIdentities.has(getFileIdentityKey(member.filePath)));
        const refreshedMembers = [...membersByIdentity.values()]
            .filter(member => knownIdentities.has(getFileIdentityKey(member.filePath)));

        const readTargets = [
            ...missingFilePaths.map(filePath => ({ filePath, uri: this.workspace.file(filePath) })),
            ...discoveredMembers,
            ...refreshedMembers
        ];
        const batchSize = 50;
        const readConcurrency = 8;
        for (let index = 0; index < readTargets.length; index += batchSize) {
            if (!isCurrent()) {
                return cancelled(membersByIdentity.size);
            }
            const batch = readTargets.slice(index, index + batchSize);
            await this.runWithConcurrency(batch, readConcurrency, async target => {
                if (!isCurrent()) {
                    return;
                }
                await this.readFileAndUpdate(target.filePath, target.uri, 'rescan');
            });
            await this.yieldToEventLoop();
        }

        if (!isCurrent()) {
            return cancelled(membersByIdentity.size);
        }
        this.emitTrackChangesEvent({ fullRefresh: true });
        return {
            status: 'completed',
            scannedFileCount: membersByIdentity.size,
            discoveredFilePaths: discoveredMembers
                .map(member => this.resolveFilePath(member.filePath))
                .sort((left, right) => left.localeCompare(right)),
            missingFilePaths,
            refreshedFilePaths: refreshedMembers
                .map(member => this.resolveFilePath(member.filePath))
                .sort((left, right) => left.localeCompare(right))
        };
    }

    private getFileFingerprint(stat: FileFingerprint): FileFingerprint {
        return { size: stat.size, mtime: stat.mtime };
    }

    private fingerprintsEqual(left: FileFingerprint | undefined, right: FileFingerprint): boolean {
        return left?.size === right.size && left.mtime === right.mtime;
    }

    private async readFileSnapshot(uri: FileRef): Promise<ReadTextFileResult> {
        let stat: FileFingerprint;
        try {
            stat = await this.workspace.stat(uri);
        } catch (error) {
            return this.isFileNotFoundError(error) ? { kind: 'missing' } : { kind: 'unavailable' };
        }

        const fingerprint = this.getFileFingerprint(stat);
        if (stat.size > MAX_TRACKABLE_FILE_SIZE_BYTES) {
            return { kind: 'untrackable', fingerprint };
        }

        try {
            const content = await this.workspace.read(uri);
            if (isLikelyBinary(content)) {
                return { kind: 'untrackable', fingerprint };
            }
            return {
                kind: 'text',
                content: new TextDecoder('utf-8').decode(content),
                fingerprint
            };
        } catch (error) {
            return this.isFileNotFoundError(error)
                ? { kind: 'missing' }
                : { kind: 'unavailable', fingerprint };
        }
    }

    protected async readCurrentFileState(filePath: string): Promise<CurrentFileState> {
        filePath = this.resolveFilePath(filePath);
        return this.readFileSnapshot(this.workspace.file(filePath));
    }

    private async rebuildTrackedChangesFromSnapshots(): Promise<void> {
        const generation = this.recordingGeneration;
        this.clearTrackedChanges();
        this.lineChanges.clear();
        this.resetChangeBlocksCaches();
        this.inlineViews.clear();

        const snapshotPaths = Array.from(this.fileSnapshots.keys());
        if (snapshotPaths.length === 0) {
            return;
        }

        this.activityPaused++;
        try {
            await this.rebuildTrackedChangesFor(snapshotPaths, generation);
        } finally {
            this.activityPaused--;
        }
    }

    private async rebuildTrackedChangesFor(snapshotPaths: string[], generation: number): Promise<void> {
        await this.runWithConcurrency(snapshotPaths, 8, async (filePath) => {
            const uri = this.workspace.file(filePath);
            if (this.isPathIgnored(uri)) {
                return;
            }

            const currentState = await this.readCurrentFileState(filePath);
            if (
                generation !== this.recordingGeneration ||
                this.isPathIgnored(uri)
            ) {
                return;
            }
            if (currentState.kind === 'text') {
                if (currentState.fingerprint) {
                    this.observedFileFingerprints.set(filePath, currentState.fingerprint);
                }
                this.updateTrackedDiff(filePath, currentState.content, { currentExists: true });
                return;
            }

            if (
                currentState.kind === 'missing' &&
                (this.baselineExistingFiles.has(filePath) || this.filesWithUnknownBaseline.has(filePath))
            ) {
                this.observedFileFingerprints.delete(filePath);
                this.updateTrackedDiff(filePath, '', { currentExists: false });
                return;
            }

            if (currentState.kind === 'untrackable' && currentState.fingerprint) {
                this.observedFileFingerprints.set(filePath, currentState.fingerprint);
            }
        });
    }

    private async runWithConcurrency<T>(
        items: T[],
        limit: number,
        worker: (item: T) => Promise<void>
    ): Promise<void> {
        let index = 0;
        const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
            while (index < items.length) {
                const current = items[index++];
                await worker(current);
            }
        });
        await Promise.all(workers);
    }

    private async yieldToEventLoop(): Promise<void> {
        await new Promise(resolve => setTimeout(resolve, 0));
    }

    private startReconciliationTimer(): void {
        this.stopReconciliationTimer();
        if (!this.isRecording) {
            return;
        }

        this.reconciliationTimer = setInterval(() => {
            this.reconcileWorkspaceChanges().catch(error => {
                console.warn('Second Glance reconciliation failed:', error);
            });
        }, this.reconciliationIntervalMs);
    }

    private stopReconciliationTimer(): void {
        if (this.reconciliationTimer) {
            clearInterval(this.reconciliationTimer);
            this.reconciliationTimer = undefined;
        }
        this.metadataAuditIterator = undefined;
        this.contentAuditIterator = undefined;
    }

    private rebuildReconciliationPaths(): void {
        this.reconciliationPaths = new Set(
            [...this.fileSnapshots.keys()].filter(filePath => this.shouldReconcileFile(filePath))
        );
        for (const filePath of this.filesWithoutTextBaseline) {
            this.reconciliationPaths.add(filePath);
        }
        this.metadataAuditIterator = undefined;
        this.contentAuditIterator = undefined;
    }

    protected rememberReconciliationPath(filePath: string): void {
        filePath = this.resolveFilePath(filePath);
        if (this.shouldReconcileFile(filePath)) {
            this.reconciliationPaths.add(filePath);
        } else {
            this.reconciliationPaths.delete(filePath);
        }
    }

    private shouldReconcileFile(filePath: string): boolean {
        return this.filesWithoutTextBaseline.has(filePath) ||
            (this.fileSnapshots.has(filePath) &&
                (!this.filesWithUnknownBaseline.has(filePath) || this.baselineExistingFiles.has(filePath)));
    }

    private takeReconciliationPaths(
        iterator: IterableIterator<string> | undefined,
        budget: number
    ): [string[], IterableIterator<string> | undefined] {
        if (this.reconciliationPaths.size === 0) {
            return [[], undefined];
        }

        const paths: string[] = [];
        const count = Math.min(budget, this.reconciliationPaths.size);
        let current = iterator ?? this.reconciliationPaths.values();
        for (let index = 0; index < count; index++) {
            let next = current.next();
            if (next.done) {
                current = this.reconciliationPaths.values();
                next = current.next();
            }
            if (next.done) {
                break;
            }
            paths.push(next.value);
        }
        return [paths, current];
    }

    private async reconcileWorkspaceChanges(): Promise<void> {
        const generation = this.recordingGeneration;
        const isCurrent = (): boolean =>
            this.isRecording && !this.baselineBuilding && generation === this.recordingGeneration;
        if (this.reconciliationInProgress || !isCurrent()) {
            return;
        }

        const folders = this.workspace.roots;
        if (!folders || folders.length === 0) {
            return;
        }

        this.reconciliationInProgress = true;
        try {
            if (
                this.reconciliationPaths.size === 0 &&
                (this.fileSnapshots.size > 0 ||
                    this.filesWithoutTextBaseline.size > 0 ||
                    this.observedFileFingerprints.size > 0)
            ) {
                this.rebuildReconciliationPaths();
            }
            const refreshedPaths = new Set<string>();

            if (this.reconciliationPaths.size > 0) {
                let metadataPaths: string[];
                [metadataPaths, this.metadataAuditIterator] = this.takeReconciliationPaths(
                    this.metadataAuditIterator,
                    this.metadataAuditBudget
                );

                await this.runWithConcurrency(metadataPaths, 8, async filePath => {
                    const uri = this.workspace.file(filePath);
                    if (!isCurrent() || this.hasDirtyOpenDocument(filePath) || this.isPathIgnored(uri)) {
                        return;
                    }

                    try {
                        const stat = await this.workspace.stat(uri);
                        if (
                            isCurrent() &&
                            !this.fingerprintsEqual(
                                this.observedFileFingerprints.get(filePath),
                                this.getFileFingerprint(stat)
                            )
                        ) {
                            refreshedPaths.add(filePath);
                            await this.readFileAndUpdate(filePath, uri);
                        }
                    } catch (error) {
                        if (isCurrent() && this.isFileNotFoundError(error)) {
                            refreshedPaths.add(filePath);
                            await this.readFileAndUpdate(filePath, uri);
                        }
                    }
                });

                let contentPaths: string[];
                [contentPaths, this.contentAuditIterator] = this.takeReconciliationPaths(
                    this.contentAuditIterator,
                    this.contentAuditBudget
                );

                await this.runWithConcurrency(contentPaths, 4, async filePath => {
                    const uri = this.workspace.file(filePath);
                    if (
                        isCurrent() &&
                        !refreshedPaths.has(filePath) &&
                        !this.hasDirtyOpenDocument(filePath) &&
                        !this.isPathIgnored(uri)
                    ) {
                        await this.readFileAndUpdate(filePath, uri);
                    }
                });
            }

        } finally {
            this.reconciliationInProgress = false;
        }
    }

    private async onExternalFileChanged(
        uri: FileRef,
        generation = this.recordingGeneration
    ): Promise<void> {
        if (
            !this.isRecording ||
            !this.externalWatcherEnabled ||
            generation !== this.recordingGeneration
        ) {
            return;
        }

        if (uri.scheme !== 'file') {
            return;
        }

        if (this.deferBaselineWatcherEvent(uri, generation, false)) {
            return;
        }

        if (this.isPathIgnored(uri)) {
            return;
        }

        this.schedulePendingExternalChange(uri);
    }

    private async onExternalFileCreated(
        uri: FileRef,
        generation = this.recordingGeneration
    ): Promise<void> {
        if (
            !this.isRecording ||
            !this.externalWatcherEnabled ||
            generation !== this.recordingGeneration
        ) {
            return;
        }

        if (uri.scheme !== 'file') {
            return;
        }

        if (this.deferBaselineWatcherEvent(uri, generation, true)) {
            return;
        }

        if (this.isPathIgnored(uri)) {
            return;
        }

        this.schedulePendingExternalChange(uri, true);
    }

    private async onExternalFileDeleted(
        uri: FileRef,
        generation = this.recordingGeneration
    ): Promise<void> {
        if (
            !this.isRecording ||
            !this.externalWatcherEnabled ||
            generation !== this.recordingGeneration
        ) {
            return;
        }

        if (uri.scheme !== 'file') {
            return;
        }

        if (this.deferBaselineWatcherEvent(uri, generation, false)) {
            return;
        }

        if (this.isPathIgnored(uri)) {
            return;
        }

        const filePath = this.resolveFilePath(uri.fsPath);
        if (!this.fileSnapshots.has(filePath) && !this.filesWithoutTextBaseline.has(filePath)) {
            return;
        }

        this.schedulePendingExternalChange(uri);
    }

    private deferBaselineWatcherEvent(
        uri: FileRef,
        generation: number,
        baselineMissingConfirmed: boolean
    ): boolean {
        if (!this.baselineBuilding || generation !== this.recordingGeneration) {
            return false;
        }
        if (
            this.ignoreMatchersInitializingGeneration !== generation &&
            this.isPathIgnored(uri)
        ) {
            return true;
        }

        const key = getFileIdentityKey(uri.fsPath);
        const existingEvent = this.pendingBaselineWatcherEvents.get(key);
        this.pendingBaselineWatcherEvents.set(key, {
            uri,
            baselineMissingConfirmed:
                baselineMissingConfirmed || existingEvent?.baselineMissingConfirmed === true
        });
        return true;
    }

    private replayPendingBaselineWatcherEvents(generation: number): void {
        const pendingEvents = Array.from(this.pendingBaselineWatcherEvents.values());
        this.pendingBaselineWatcherEvents.clear();
        if (!this.isRecording || generation !== this.recordingGeneration) {
            return;
        }

        for (const event of pendingEvents) {
            if (!this.isPathIgnored(event.uri)) {
                this.schedulePendingExternalChange(event.uri, event.baselineMissingConfirmed);
            }
        }
    }

    private failBaselineInitialization(code: CaptureFailure, error?: unknown): void {
        this.stopRecording();
        this.captureFailed(code, error);
    }

    private clearBaselineState(): string[] {
        const removedFiles = Array.from(this.trackedChanges.keys());
        this.scopeHistory.clear();
        this.previousRules = undefined;
        this.fileSnapshots.clear();
        this.baselineExistingFiles.clear();
        this.filesWithoutTextBaseline.clear();
        this.filesWithUnknownBaseline.clear();
        this.filesAwaitingCreateConfirmation.clear();
        this.preferredFilePaths.clear();
        this.ignoreMatchersInitializingGeneration = undefined;
        this.pendingBaselineWatcherEvents.clear();
        this.observedFileFingerprints.clear();
        this.reconciliationPaths.clear();
        this.metadataAuditIterator = undefined;
        this.contentAuditIterator = undefined;
        this.clearTrackedChanges();
        this.lineChanges.clear();
        this.resetChangeBlocksCaches();
        this.inlineViews.clear();
        this.snapshotInitialized = false;
        this.lastReviewDecision = undefined;
        return removedFiles;
    }

    private processExternalFileDeleted(filePath: string): void {
        filePath = this.resolveFilePath(filePath);
        this.filesAwaitingCreateConfirmation.delete(filePath);
        if (!this.fileSnapshots.has(filePath)) {
            return;
        }

        const removesNewFileSnapshot =
            !this.baselineExistingFiles.has(filePath) &&
            !this.filesWithUnknownBaseline.has(filePath);
        const hadTrackedState = this.hasTrackedFileState(filePath);
        this.observedFileFingerprints.delete(filePath);
        this.updateTrackedDiff(filePath, '', {
            baselineChanged: removesNewFileSnapshot,
            currentExists: false
        });
        if (removesNewFileSnapshot && !this.trackedChanges.has(filePath)) {
            this.fileSnapshots.delete(filePath);
            this.filesWithUnknownBaseline.delete(filePath);
            this.rememberReconciliationPath(filePath);
            this.schedulePersistState();
            if (!hadTrackedState) {
                this.emitTrackChangesEvent({
                    removedFiles: [filePath],
                    baselineChanged: true
                });
            }
        }
    }

    private schedulePendingExternalChange(uri: FileRef, baselineMissingConfirmed = false): void {
        const filePath = this.rememberFilePath(uri.fsPath);
        uri = this.workspace.file(filePath);
        const existingEntry = this.pendingExternalChangeEntries.get(filePath);
        if (existingEntry) {
            clearTimeout(existingEntry.timer);
        }

        const sequence = this.nextPendingChangeSequence++;
        let pendingChange!: PendingExternalChange;
        const timer = setTimeout(() => {
            const processPendingChange = async () => {
                let activeMutation = this.activeFileMutations.get(filePath);
                while (activeMutation) {
                    await activeMutation;
                    activeMutation = this.activeFileMutations.get(filePath);
                }

                if (this.pendingExternalChangeEntries.get(filePath) !== pendingChange) {
                    return;
                }

                this.pendingExternalChangeEntries.delete(filePath);
                await this.processPendingExternalChangeEntry(filePath, pendingChange);
            };

            void processPendingChange().catch(() => undefined);
        }, 120);

        pendingChange = {
            timer,
            sequence,
            uri,
            baselineMissingConfirmed:
                baselineMissingConfirmed || existingEntry?.baselineMissingConfirmed === true
        };
        this.pendingExternalChangeEntries.set(filePath, pendingChange);
    }

    protected async readFileAndUpdate(
        filePath: string,
        uri: FileRef,
        observation: FileObservation = 'change',
        mutationOwned = false
    ): Promise<void> {
        filePath = this.rememberFilePath(filePath);
        uri = this.workspace.file(filePath);
        const generation = this.recordingGeneration;
        if (!mutationOwned) {
            let activeMutation = this.activeFileMutations.get(filePath);
            while (activeMutation) {
                await activeMutation;
                activeMutation = this.activeFileMutations.get(filePath);
            }
        }

        if (!this.isRecording || generation !== this.recordingGeneration) {
            return;
        }

        const previousRead = this.activeFileReads.get(filePath);
        const read = (async () => {
            if (previousRead) {
                await previousRead;
            }
            if (!this.isRecording || generation !== this.recordingGeneration) {
                return;
            }
            await this.readFileAndUpdateNow(filePath, uri, observation, generation);
        })();
        this.activeFileReads.set(filePath, read);

        try {
            await read;
        } finally {
            if (this.activeFileReads.get(filePath) === read) {
                this.activeFileReads.delete(filePath);
            }
        }
    }

    private async readFileAndUpdateNow(
        filePath: string,
        uri: FileRef,
        observation: FileObservation,
        generation: number
    ): Promise<void> {
        filePath = this.resolveFilePath(filePath);
        uri = this.workspace.file(filePath);
        if (this.isPathIgnored(uri)) {
            return;
        }

        const result = await this.readFileSnapshot(uri);
        if (
            !this.isRecording ||
            generation !== this.recordingGeneration ||
            this.isPathIgnored(uri)
        ) {
            return;
        }
        if (this.filesWithoutTextBaseline.has(filePath)) {
            if (result.kind === 'text') {
                this.filesWithoutTextBaseline.delete(filePath);
                this.fileSnapshots.set(filePath, result.content);
                this.baselineExistingFiles.add(filePath);
                this.filesWithUnknownBaseline.add(filePath);
                this.observedFileFingerprints.set(filePath, result.fingerprint);
                this.rememberReconciliationPath(filePath);
                this.schedulePersistState();
            } else if (result.kind === 'missing') {
                this.filesWithoutTextBaseline.delete(filePath);
                this.observedFileFingerprints.delete(filePath);
                this.fileSnapshots.set(filePath, '');
                this.baselineExistingFiles.delete(filePath);
                this.filesWithUnknownBaseline.add(filePath);
                this.rememberReconciliationPath(filePath);
                this.schedulePersistState();
            } else if ('fingerprint' in result && result.fingerprint) {
                this.observedFileFingerprints.set(filePath, result.fingerprint);
            }
            return;
        }
        const baselineMissingConfirmed = observation === 'create';
        if (result.kind === 'text') {
            this.observedFileFingerprints.set(filePath, result.fingerprint);
            const confirmsAwaitedCreation =
                baselineMissingConfirmed && this.filesAwaitingCreateConfirmation.has(filePath);
            if (!this.fileSnapshots.has(filePath) || confirmsAwaitedCreation) {
                // A rescan shows the full text for review, but a wider scope can expose an
                // existing file. Only an observed creation authorizes deleting it on Reject.
                this.fileSnapshots.set(filePath, observation === 'change' ? result.content : '');
                this.baselineExistingFiles.delete(filePath);
                if (baselineMissingConfirmed) {
                    this.filesWithUnknownBaseline.delete(filePath);
                    this.filesAwaitingCreateConfirmation.delete(filePath);
                } else {
                    this.filesWithUnknownBaseline.add(filePath);
                }
                this.schedulePersistState();
            }
            this.rememberReconciliationPath(filePath);
            this.updateTrackedDiff(filePath, result.content, { currentExists: true });
            return;
        }

        if (result.kind === 'missing') {
            this.filesAwaitingCreateConfirmation.delete(filePath);
            this.observedFileFingerprints.delete(filePath);
            this.processExternalFileDeleted(filePath);
            this.rememberReconciliationPath(filePath);
            return;
        }

        if (result.kind === 'untrackable') {
            this.observedFileFingerprints.set(filePath, result.fingerprint);
            if (
                baselineMissingConfirmed &&
                (!this.fileSnapshots.has(filePath) || this.filesAwaitingCreateConfirmation.has(filePath))
            ) {
                this.fileSnapshots.set(filePath, '');
                this.baselineExistingFiles.delete(filePath);
                this.filesWithUnknownBaseline.delete(filePath);
                this.filesAwaitingCreateConfirmation.delete(filePath);
                this.schedulePersistState();
            }
            this.rememberReconciliationPath(filePath);
            if (this.clearTrackedFileState(filePath)) {
                this.emitTrackChangesEvent({ removedFiles: [filePath] });
            }
            return;
        }

        if (
            baselineMissingConfirmed &&
            (!this.fileSnapshots.has(filePath) || this.filesAwaitingCreateConfirmation.has(filePath))
        ) {
            this.fileSnapshots.set(filePath, '');
            this.baselineExistingFiles.delete(filePath);
            this.filesWithUnknownBaseline.delete(filePath);
            this.filesAwaitingCreateConfirmation.delete(filePath);
            this.rememberReconciliationPath(filePath);
            this.schedulePersistState();
        }
    }

    private async processPendingExternalChangeEntry(
        filePath: string,
        entry: PendingExternalChange,
        mutationOwned = false
    ): Promise<void> {
        if (!this.isRecording || !this.externalWatcherEnabled) {
            return;
        }

        if (this.isPathIgnored(entry.uri)) {
            return;
        }

        await this.readFileAndUpdate(filePath, entry.uri, entry.baselineMissingConfirmed ? 'create' : 'change', mutationOwned);
    }

    protected async flushPendingChangesForFile(filePath: string, mutationOwned = false): Promise<void> {
        filePath = this.resolveFilePath(filePath);
        if (!mutationOwned && this.activeFileMutations.has(filePath)) {
            return;
        }

        const activeRead = this.activeFileReads.get(filePath);
        if (activeRead) {
            await activeRead;
        }

        const pendingChanges: Array<{ sequence: number; process: () => Promise<void> }> = [];

        const externalEntry = this.pendingExternalChangeEntries.get(filePath);
        if (externalEntry) {
            clearTimeout(externalEntry.timer);
            this.pendingExternalChangeEntries.delete(filePath);
            pendingChanges.push({
                sequence: externalEntry.sequence,
                process: () => this.processPendingExternalChangeEntry(filePath, externalEntry, mutationOwned)
            });
        }

        pendingChanges.sort((left, right) => left.sequence - right.sequence);
        for (const pendingChange of pendingChanges) {
            await pendingChange.process();
        }
    }

    protected async flushPendingChangesForFiles(
        filePaths: Iterable<string>,
        mutationOwned = false
    ): Promise<void> {
        const uniqueFilePaths = [...new Set([...filePaths].map(filePath =>
            this.resolveFilePath(filePath)
        ))];
        for (const filePath of uniqueFilePaths) {
            await this.flushPendingChangesForFile(filePath, mutationOwned);
        }
    }

    protected getTrackedAndPendingChangeFilePaths(): string[] {
        return [...new Set([
            ...this.trackedChanges.keys(),
            ...this.pendingExternalChangeEntries.keys()
        ])];
    }

    private setIgnoreResultCache(cacheKey: string, ignored: boolean): void {
        this.ignoreResultCache.set(cacheKey, ignored);
        if (this.ignoreResultCache.size <= this.ignoreResultCacheMaxEntries) {
            return;
        }

        const oldestKey = this.ignoreResultCache.keys().next().value as string | undefined;
        if (oldestKey !== undefined) {
            this.ignoreResultCache.delete(oldestKey);
        }
    }

    public async dispose(): Promise<void> {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        if (this.reviewScopeTimer) {
            clearTimeout(this.reviewScopeTimer);
            this.reviewScopeTimer = undefined;
            await this.writeReviewScope();
        }

        this.disposeFileWatchers();
        this.disposables.forEach(d => d.dispose());

        const activeMutations = [...new Set(this.activeFileMutations.values())];
        if (activeMutations.length > 0) {
            await Promise.all(activeMutations);
        }
        await this.activity?.flush();

        this.recordingGeneration++;
        this.externalWatcherEnabled = false;
        this.clearExternalChangeTimers();
        let persistence = this.persistStateWriteQueue;
        if (this.persistTimer) {
            clearTimeout(this.persistTimer);
            this.persistTimer = undefined;
            persistence = this.flushPersistState();
        }

        this.disposeEvents();
        await persistence;
    }
}
