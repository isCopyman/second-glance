import type { FileFingerprint } from './reviewSession';

/** Structural references let a host keep its own paths and glob implementation. */
export interface FileRef { readonly fsPath: string; readonly scheme: string }
export interface Root { readonly uri: FileRef }
export interface SearchPattern { readonly pattern: string }
export interface Subscription { dispose(): void }
export interface SavedDocument { readonly uri: FileRef; getText(): string }

export type Observation =
    | { kind: 'create' | 'change' | 'delete'; uri: FileRef }
    | { kind: 'saved'; document: SavedDocument };

export interface WorkspaceHost {
    projectRules?(root: Root): import('./scopeRules').ProjectRule[];
    readonly roots: readonly Root[] | undefined;
    rootFor(file: FileRef): Root | undefined;
    file(path: string): FileRef;
    pattern(root: Root, glob: string): SearchPattern;
    list(include: SearchPattern, exclude?: SearchPattern | null): PromiseLike<FileRef[]>;
    stat(file: FileRef): PromiseLike<FileFingerprint>;
    read(file: FileRef): PromiseLike<Uint8Array>;
    watch(root: Root, emit: (event: Observation) => void): Subscription;
    setting<T>(name: string, fallback: T, root?: Root): T;
    explicitBoolean(root: Root, name: string): boolean | undefined;
    exclusions(root: Root, name: string): Record<string, unknown>;
}
