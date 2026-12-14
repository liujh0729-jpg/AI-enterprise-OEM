export function hashFile(filename: any): Promise<any>;
export function resolveWithin(root: any, relative: any): Promise<{
    base: string;
    target: string;
    parent: string;
}>;
export function parseRange(value: any, size: any): {
    start: number;
    end: number;
};
export class FileStore {
    constructor(root: any, db: any);
    root: string;
    db: any;
    init(): Promise<this>;
    importFile(sourcePath: any, mime?: string): Promise<any>;
    dereference(id: any): Promise<any>;
    remove(id: any): Promise<void>;
    pathFor(id: any): Promise<string>;
    descriptor(id: any, download?: boolean): any;
}
//# sourceMappingURL=files.d.mts.map