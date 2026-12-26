/** Names are relative to the private session directory. Empty string denotes the root. */
export interface SessionFiles {
    readFile(name: string): PromiseLike<Uint8Array>;
    writeFile(name: string, bytes: Uint8Array): PromiseLike<void>;
    createDirectory(name: string): PromiseLike<void>;
    rename(from: string, to: string, overwrite: boolean): PromiseLike<void>;
    delete(name: string, recursive?: boolean): PromiseLike<void>;
    stat(name: string): PromiseLike<unknown>;
    readDirectory(name: string): PromiseLike<[string, boolean][]>;
}
