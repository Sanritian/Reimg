import { createServer, type ViteDevServer } from "vite";

/** Loads Svelte runes modules in Node without creating a production build. */
export async function loadSvelteModule<T>(
  path: string,
): Promise<{ module: T; close: () => Promise<void> }> {
  const server: ViteDevServer = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  try {
    return {
      module: (await server.ssrLoadModule(path)) as T,
      close: () => server.close(),
    };
  } catch (error) {
    await server.close();
    throw error;
  }
}

export function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
