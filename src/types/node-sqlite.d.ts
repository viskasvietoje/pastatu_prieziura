// Minimal typings for Node's built-in SQLite module (Node 22.13+); the
// project's @types/node predates it. Used only by the billing import script.
declare module "node:sqlite" {
  export interface StatementSync {
    all(...params: unknown[]): Record<string, unknown>[];
    get(...params: unknown[]): Record<string, unknown> | undefined;
  }
  export class DatabaseSync {
    constructor(path: string, options?: { readOnly?: boolean; open?: boolean });
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
