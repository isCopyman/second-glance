import { createHash } from 'crypto';
import * as path from 'path';
import { ReviewSession } from './reviewSession';
import { getFileIdentityKey } from './fileIdentity';
import { BaselineObjectStore, SnapshotHashes } from './baselineObjectStore';
import { REVIEW_SCOPE_FILE, ReviewScope, verifiedSession, isStringList } from './pendingStore';
import type { SessionFiles } from './sessionFiles';
import type { ScopeRecord, ProjectRule } from './scopeRules';

export type StorageNotice = 'primaryBaselineRecovered' | 'interruptedBaselineRecovered' |
    'baselineCorruptNoRecovery' | 'baselineSnapshotsUnreadable';


interface PersistedTrackerState {
    scopeHistory?: ScopeRecord[];
    projectRules?: Record<string, ProjectRule[]>;
    pendingPaths?: string[];
    version: 5;
    isRecording: boolean;
    fileSnapshots: Array<[string, string]>;
    baselineExistingFiles: string[];
    filesWithoutTextBaseline: string[];
    filesWithUnknownBaseline: string[];
}


/** Version 6 on disk: snapshot texts live in the object store; the index references them. */
interface PersistedTrackerIndex {
    version: 6;
    isRecording: boolean;
    files: SnapshotHashes;
    baselineExistingFiles: string[];
    filesWithoutTextBaseline: string[];
    filesWithUnknownBaseline: string[];
}

export abstract class PersistentReview extends ReviewSession {
    public readonly scopeHistory = new Map<string, ScopeRecord>();
    protected previousRules?: Record<string, ProjectRule[]>;
    protected persistStateWriteQueue: Promise<void> = Promise.resolve();
    private readonly persistDebounceMs = 300;
    private readonly persistedStateFileName = 'session-state.json';
    private readonly persistedStateTemporaryFileName = 'session-state.json.tmp';
    private readonly persistedStatePreviousFileName = 'session-state.json.previous';
    private persistedStateLoadStatus: 'none' | 'restored' | 'recovered' | 'corrupt' = 'none';
    private readonly baselineObjects: BaselineObjectStore | undefined;
    private baselineObjectsSwept = false;
    protected persistedStateNeedsUpgrade = false;
    protected reviewScopeTimer: NodeJS.Timeout | undefined;

    constructor(private readonly storage?: SessionFiles) {
        super();
        this.baselineObjects = storage && new BaselineObjectStore(storage);
    }

    protected abstract storageNotice(code: StorageNotice, count?: number): void;
    protected abstract reviewScope(): ReviewScope | undefined;

    private buildPersistedState(): PersistedTrackerState | undefined {
        if (!this.storage) {
            return undefined;
        }

        if (this.baselineBuilding || (!this.isRecording && this.fileSnapshots.size === 0)) {
            return undefined;
        }

        return {
            version: 5,
            isRecording: this.isRecording,
            scopeHistory: Array.from(this.scopeHistory.values()),
            projectRules: this.previousRules,
            pendingPaths: Array.from(this.trackedChanges.keys()),
            fileSnapshots: Array.from(this.fileSnapshots.entries())
                .sort(([leftPath], [rightPath]) => leftPath.localeCompare(rightPath)),
            baselineExistingFiles: Array.from(this.baselineExistingFiles.values())
                .sort((leftPath, rightPath) => leftPath.localeCompare(rightPath)),
            filesWithoutTextBaseline: Array.from(this.filesWithoutTextBaseline.values())
                .sort((leftPath, rightPath) => leftPath.localeCompare(rightPath)),
            filesWithUnknownBaseline: Array.from(this.filesWithUnknownBaseline.values())
                .sort((leftPath, rightPath) => leftPath.localeCompare(rightPath))
        };
    }

    private signPersistedDocument<T extends PersistedTrackerState | PersistedTrackerIndex>(document: T): T & { checksum: string } {
        return { ...document, checksum: this.persistedChecksum(document) };
    }

    private persistedChecksum(unsigned: object): string {
        return createHash('sha256')
            .update(JSON.stringify(unsigned), 'utf8')
            .digest('hex');
    }

    protected schedulePersistState(): void {
        if (!this.storage) {
            return;
        }

        if (this.persistTimer) {
            clearTimeout(this.persistTimer);
        }

        this.persistTimer = setTimeout(() => {
            this.persistTimer = undefined;
            void this.flushPersistState();
        }, this.persistDebounceMs);
    }

    protected async flushPersistState(throwOnError = false): Promise<void> {
        const storage = this.storage;
        const objects = this.baselineObjects;
        if (!storage || !objects) {
            return;
        }

        const targetUri = this.persistedStateFileName;
        const temporaryUri = this.persistedStateTemporaryFileName;
        const previousUri = this.persistedStatePreviousFileName;
        const state = this.buildPersistedState();

        const persistTask = async () => {
            if (!state) {
                for (const uri of [targetUri, temporaryUri, previousUri]) {
                    try {
                        await storage.delete(uri);
                    } catch {
                        // Ignore cleanup errors for missing state files.
                    }
                }
                await objects.clear();
                return;
            }

            try {
                await storage.createDirectory('');
                // Objects first, then the small index: an interrupted persist leaves the previous
                // index pointing at objects that still exist.
                const { fileSnapshots, ...sets } = state;
                const { files, commit } = await objects.write(fileSnapshots);
                const index: PersistedTrackerIndex = { ...sets, version: 6, files };
                await storage.writeFile(
                    temporaryUri,
                    new TextEncoder().encode(JSON.stringify(this.signPersistedDocument(index)))
                );
                const verifiedTemporary = await this.readPersistedIndexCandidate(temporaryUri);
                if (verifiedTemporary.kind !== 'valid') {
                    throw new Error('Temporary session state failed integrity validation');
                }

                const current = await this.readPersistedIndexCandidate(targetUri);
                let retired: SnapshotHashes = [];
                if (current.kind === 'valid') {
                    const outgoing = await this.readPersistedIndexCandidate(previousUri);
                    retired = outgoing.kind === 'valid' ? outgoing.files : [];
                    await this.deletePersistedCandidate(previousUri);
                    await storage.rename(targetUri, previousUri, false);
                } else if (current.kind === 'invalid') {
                    await this.deletePersistedCandidate(targetUri);
                }
                await storage.rename(temporaryUri, targetUri, false);
                commit();
                await this.removeUnreferencedBaselineObjects(
                    objects,
                    [...files, ...(current.kind === 'valid' ? current.files : [])],
                    retired
                );
            } catch (error) {
                console.error('Failed to persist Second Glance session state:', error);
                if (throwOnError) {
                    throw error;
                }
            }
        };

        this.persistStateWriteQueue = this.persistStateWriteQueue.then(persistTask, persistTask);
        await this.persistStateWriteQueue;
    }

    /**
     * Keeps only the objects of the new and the previous index on disk. Each persist deletes the
     * objects of the index it retired; the first persist of a session also sweeps the whole store
     * for leftovers of an interrupted session.
     */
    private async removeUnreferencedBaselineObjects(
        objects: BaselineObjectStore,
        referenced: SnapshotHashes,
        retired: SnapshotHashes
    ): Promise<void> {
        const keep = new Set(referenced.map(([, hash]) => hash));
        try {
            if (!this.baselineObjectsSwept) {
                this.baselineObjectsSwept = true;
                await objects.collectGarbage(keep);
                return;
            }
            await objects.delete(retired.map(([, hash]) => hash).filter(hash => !keep.has(hash)));
        } catch (error) {
            console.warn('Failed to remove unreferenced Second Glance baseline objects:', error);
        }
    }

    /**
     * Tells the read-only `second-glance` command which roots this baseline covers and which of its
     * files the current rules exclude, so it lists the same Pending as the review UI without
     * re-reading VS Code settings. Excluded snapshots stay in the baseline until a reset.
     */
    protected scheduleReviewScopeWrite(): void {
        if (!this.storage || this.disposed) {
            return;
        }
        if (this.reviewScopeTimer) {
            clearTimeout(this.reviewScopeTimer);
        }
        this.reviewScopeTimer = setTimeout(() => {
            this.reviewScopeTimer = undefined;
            void this.writeReviewScope();
        }, 1000);
        this.reviewScopeTimer.unref?.();
    }

    protected async writeReviewScope(): Promise<void> {
        const storage = this.storage;
        const scope = this.reviewScope();
        if (!storage || !scope) {
            return;
        }
        const target = REVIEW_SCOPE_FILE;
        const temporary = REVIEW_SCOPE_FILE + '.tmp';
        try {
            await storage.createDirectory('');
            await storage.writeFile(temporary, new TextEncoder().encode(JSON.stringify(scope)));
            await storage.rename(temporary, target, true);
        } catch (error) {
            console.warn('Failed to write the Second Glance review scope:', error);
        }
    }

    protected async loadPersistedState(): Promise<PersistedTrackerState | undefined> {
        const targetUri = this.persistedStateFileName;
        const temporaryUri = this.persistedStateTemporaryFileName;
        const previousUri = this.persistedStatePreviousFileName;
        if (!this.storage) {
            return undefined;
        }

        const primary = await this.readPersistedStateCandidate(targetUri);
        if (primary.kind === 'valid') {
            this.persistedStateLoadStatus = 'restored';
            await this.deletePersistedCandidate(temporaryUri);
            return this.acceptPersistedCandidate(primary);
        }

        const previous = await this.readPersistedStateCandidate(previousUri);
        if (previous.kind === 'valid') {
            this.persistedStateLoadStatus = 'recovered';
            this.storageNotice('primaryBaselineRecovered');
            return this.acceptPersistedCandidate(previous);
        }

        const temporary = await this.readPersistedStateCandidate(temporaryUri);
        if (temporary.kind === 'valid') {
            this.persistedStateLoadStatus = 'recovered';
            this.storageNotice('interruptedBaselineRecovered');
            return this.acceptPersistedCandidate(temporary);
        }

        if (primary.kind === 'missing' && previous.kind === 'missing' && temporary.kind === 'missing') {
            this.persistedStateLoadStatus = 'none';
            return undefined;
        }

        this.persistedStateLoadStatus = 'corrupt';
        this.storageNotice('baselineCorruptNoRecovery');
        return undefined;
    }

    private acceptPersistedCandidate(candidate: { state: PersistedTrackerState; unreadable: number; legacy: boolean }): PersistedTrackerState {
        // A legacy single-document state converts to the object store on its next persist.
        this.persistedStateNeedsUpgrade = candidate.legacy;
        if (candidate.unreadable > 0) {
            this.storageNotice('baselineSnapshotsUnreadable', candidate.unreadable);
        }
        return candidate.state;
    }

    public getPersistedStateLoadStatus(): 'none' | 'restored' | 'recovered' | 'corrupt' {
        return this.persistedStateLoadStatus;
    }

    private async deletePersistedCandidate(uri: string): Promise<void> {
        try {
            await this.storage!.delete(uri);
        } catch {
            // Missing stale candidates require no action.
        }
    }

    private async readPersistedStateCandidate(uri: string): Promise<
        { kind: 'valid'; state: PersistedTrackerState; unreadable: number; legacy: boolean } |
        { kind: 'missing' } |
        { kind: 'invalid' }
    > {
        try {
            const parsed = await this.readPersistedJson(uri);
            const index = this.parsePersistedIndex(parsed);
            if (!index) {
                const state = this.parsePersistedState(parsed);
                return state ? { kind: 'valid', state, unreadable: 0, legacy: true } : { kind: 'invalid' };
            }
            if (!this.baselineObjects) {
                return { kind: 'invalid' };
            }
            // A missing or corrupt object drops only that file; the shared rules below then drop
            // it from every baseline set, so it can never become destructively revertible.
            const { snapshots, unreadable } = await this.baselineObjects.read(index.files);
            const { files: _files, ...sets } = index;
            const state = this.parsePersistedState({ ...sets, fileSnapshots: snapshots }, true);
            return state ? { kind: 'valid', state, unreadable: unreadable.length, legacy: false } : { kind: 'invalid' };
        } catch (error) {
            return this.isFileNotFoundError(error) ? { kind: 'missing' } : { kind: 'invalid' };
        }
    }

    /** Verifies an index without reading its objects; legacy documents reference none. */
    private async readPersistedIndexCandidate(uri: string): Promise<
        { kind: 'valid'; files: SnapshotHashes } |
        { kind: 'missing' } |
        { kind: 'invalid' }
    > {
        try {
            const parsed = await this.readPersistedJson(uri);
            const index = this.parsePersistedIndex(parsed);
            if (index) {
                return { kind: 'valid', files: index.files };
            }
            return this.parsePersistedState(parsed) ? { kind: 'valid', files: [] } : { kind: 'invalid' };
        } catch (error) {
            return this.isFileNotFoundError(error) ? { kind: 'missing' } : { kind: 'invalid' };
        }
    }

    private async readPersistedJson(uri: string): Promise<unknown> {
        const payload = await this.storage!.readFile(uri);
        return JSON.parse(new TextDecoder('utf-8').decode(payload)) as unknown;
    }

    /** A checksum-verified version 6 index, or undefined for anything else. */
    private parsePersistedIndex(raw: unknown): PersistedTrackerIndex | undefined {
        if (!raw || typeof raw !== 'object' || (raw as { version?: unknown }).version !== 6) {
            return undefined;
        }
        const candidate = verifiedSession(raw) as Partial<PersistedTrackerIndex> | undefined;
        if (!candidate) {
            return undefined;
        }
        const files = candidate.files;
        if (
            !Array.isArray(files) ||
            !files.every(entry => Array.isArray(entry) && entry.length === 2 &&
                typeof entry[0] === 'string' && /^[0-9a-f]{64}$/.test(entry[1])) ||
            !isStringList(candidate.filesWithoutTextBaseline)
        ) {
            return undefined;
        }
        return candidate as PersistedTrackerIndex;
    }

    /**
     * Validates a legacy single-document state, or (with `fromVerifiedIndex`) the state
     * materialised from a checksum-verified version 6 index and its objects.
     */
    private parsePersistedState(raw: unknown, fromVerifiedIndex = false): PersistedTrackerState | undefined {
        if (!raw || typeof raw !== 'object') {
            return undefined;
        }

        const candidate = raw as {
            version?: unknown;
            isRecording?: unknown;
            fileSnapshots?: unknown;
            scopeHistory?: ScopeRecord[];
            projectRules?: Record<string, ProjectRule[]>;
            pendingPaths?: string[];
            baselineExistingFiles?: unknown;
            filesWithoutTextBaseline?: unknown;
            filesWithUnknownBaseline?: unknown;
            checksum?: unknown;
        };

        const acceptedVersions: unknown[] = fromVerifiedIndex ? [6] : [1, 3, 4, 5];
        if (!acceptedVersions.includes(candidate.version) || typeof candidate.isRecording !== 'boolean') {
            return undefined;
        }

        if (candidate.version === 5) {
            if (typeof candidate.checksum !== 'string') {
                return undefined;
            }
            const unsigned = { ...(raw as Record<string, unknown>) };
            delete unsigned.checksum;
            const checksum = createHash('sha256')
                .update(JSON.stringify(unsigned), 'utf8')
                .digest('hex');
            if (checksum !== candidate.checksum) {
                return undefined;
            }
        }

        if (!Array.isArray(candidate.fileSnapshots) || !Array.isArray(candidate.baselineExistingFiles)) {
            return undefined;
        }
        if (
            candidate.version !== 1 &&
            (!Array.isArray(candidate.filesWithoutTextBaseline) ||
                !Array.isArray(candidate.filesWithUnknownBaseline))
        ) {
            return undefined;
        }

        const fileSnapshots: Array<[string, string]> = [];
        const snapshotPathByKey = new Map<string, string>();
        for (const entry of candidate.fileSnapshots) {
            if (!Array.isArray(entry) || entry.length !== 2) {
                continue;
            }

            const [filePath, content] = entry;
            if (typeof filePath !== 'string' || typeof content !== 'string') {
                continue;
            }

            const normalizedPath = path.normalize(filePath);
            const key = getFileIdentityKey(normalizedPath);
            if (snapshotPathByKey.has(key)) {
                return undefined;
            }
            snapshotPathByKey.set(key, normalizedPath);
            fileSnapshots.push([normalizedPath, content]);
        }

        const baselineExistingFiles = [...new Set(candidate.baselineExistingFiles
            .filter((entry): entry is string => typeof entry === 'string')
            .map(entry => snapshotPathByKey.get(getFileIdentityKey(entry)))
            .filter((entry): entry is string => entry !== undefined))];
        const baselineExistingKeys = new Set(baselineExistingFiles.map(getFileIdentityKey));
        const filesWithoutTextBaseline: string[] = [];
        const nonTextKeys = new Set<string>();
        if (Array.isArray(candidate.filesWithoutTextBaseline)) {
            for (const entry of candidate.filesWithoutTextBaseline) {
                if (typeof entry !== 'string') {
                    continue;
                }
                const normalizedPath = path.normalize(entry);
                const key = getFileIdentityKey(normalizedPath);
                if (snapshotPathByKey.has(key) || nonTextKeys.has(key)) {
                    return undefined;
                }
                nonTextKeys.add(key);
                filesWithoutTextBaseline.push(normalizedPath);
            }
        }
        const explicitUnknownBaselineCandidates = Array.isArray(candidate.filesWithUnknownBaseline)
            ? candidate.filesWithUnknownBaseline.filter((entry): entry is string => typeof entry === 'string')
            : undefined;
        const hasExplicitUnknownBaselines = explicitUnknownBaselineCandidates !== undefined;
        const unknownBaselineCandidates = explicitUnknownBaselineCandidates ??
            fileSnapshots.map(([filePath]) => filePath);
        const filesWithUnknownBaseline = [...new Set(unknownBaselineCandidates
            .map(filePath => snapshotPathByKey.get(getFileIdentityKey(filePath)))
            .filter((filePath): filePath is string =>
                filePath !== undefined &&
                (hasExplicitUnknownBaselines || !baselineExistingKeys.has(getFileIdentityKey(filePath)))
            ))];

        return {
            version: 5,
            isRecording: candidate.isRecording,
            scopeHistory: candidate.scopeHistory,
            projectRules: candidate.projectRules,
            pendingPaths: candidate.pendingPaths,
            fileSnapshots,
            baselineExistingFiles,
            filesWithoutTextBaseline,
            filesWithUnknownBaseline
        };
    }

    protected isFileNotFoundError(error: unknown): boolean {
        if (!error || typeof error !== 'object') {
            return false;
        }

        const candidate = error as { code?: unknown; name?: unknown; message?: unknown };
        return [candidate.code, candidate.name, candidate.message]
            .filter((value): value is string => typeof value === 'string')
            .some(value =>
                value === 'FileNotFound' ||
                value === 'EntryNotFound' ||
                value === 'ENOENT' ||
                value.includes('FileNotFound') ||
                value.includes('ENOENT') ||
                value.toLowerCase().includes('not found')
            );
    }
}
