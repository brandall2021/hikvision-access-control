import { vi } from "vitest";

export function installBrowserAuth() {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, String(value));
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  });
  let tail: Promise<unknown> = Promise.resolve();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) => {
        const next = tail.then(() => callback({ name: _name, mode: "exclusive" } as Lock));
        tail = next.catch(() => undefined);
        return next;
      },
    },
  });
}
export function removeBrowserAuth() {
  vi.unstubAllGlobals();
  delete (navigator as unknown as { locks?: unknown }).locks;
}
