import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { NestExpressApplication } from "@nestjs/platform-express";

// In a pilot deployment one service answers on one address: the API under /api
// and the built web application for everything else. The customer-hosted
// package uses a separate gateway for this instead.

const contentTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

type WebRequest = { method: string; url: string };
type WebResponse = {
  setHeader: (name: string, value: string) => void;
  statusCode: number;
  end: (body?: Buffer) => void;
};

/** Returns the file to send for a request path, or null when the API should answer. */
export function resolveWebFile(root: string, url: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url, "http://local").pathname);
  } catch {
    return null;
  }
  if (path === "/api" || path.startsWith("/api/") || path.includes("\0")) return null;
  const base = resolve(root);
  const candidate = normalize(join(base, path));
  const inside = candidate === base || candidate.startsWith(base + sep);
  if (inside && path !== "/" && existsSync(candidate) && statSync(candidate).isFile())
    return candidate;
  // A missing asset must be a 404, not the page; any other path is a page route.
  if (extname(path) && path !== "/index.html") return null;
  return join(base, "index.html");
}

export function installWebApp(app: NestExpressApplication, root: string) {
  const index = join(resolve(root), "index.html");
  if (!existsSync(index)) throw new Error("Web application build is unavailable");
  app.use((req: WebRequest, res: WebResponse, next: () => void) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const file = resolveWebFile(root, req.url);
    if (!file) return next();
    const body = readFileSync(file);
    res.statusCode = 200;
    res.setHeader("Content-Type", contentTypes[extname(file)] ?? "application/octet-stream");
    res.setHeader("X-Frame-Options", "DENY");
    // Built asset names carry a content hash, so they can be cached for a long time.
    if (file.includes(`${sep}assets${sep}`))
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.end(req.method === "HEAD" ? undefined : body);
  });
}
