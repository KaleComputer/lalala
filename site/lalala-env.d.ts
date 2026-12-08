// The page's HMR hooks, for the site's type check (site/tsconfig.json); a build has none.
interface ImportMeta {
  readonly hot?: {
    accept(): void;
    decline(): void;
    dispose(callback: () => void): void;
    send(event: string, payload?: unknown): void;
    on<T = never>(event: string, callback: (payload: T) => void): void;
  };
}
