import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

const port = Number(process.env.PORT ?? 4173);
const types = { html: "text/html", css: "text/css", ts: "text/javascript", json: "application/json" };
const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const path = url.pathname === "/" ? "/web/index.html" : url.pathname;
  const match = /^\/(?:web|src|examples)\/(?:[a-z][a-z0-9-]*\/)*[a-z][a-z0-9-]*\.(html|css|ts|json)$/.exec(path);
  if (!match || request.method !== "GET") {
    response.writeHead(404).end();
    return;
  }
  try {
    const extension = match[1] as keyof typeof types;
    const source = await readFile(new URL("." + path, import.meta.url), "utf8");
    const body = extension === "ts" ? stripTypeScriptTypes(source) : source;
    response.writeHead(200, {
      "Content-Type": types[extension] + "; charset=utf-8",
      "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
    }).end(body);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") response.writeHead(404).end();
    else {
      console.error(error);
      response.writeHead(500).end();
    }
  }
});
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  if (address && typeof address !== "string") console.log(`http://127.0.0.1:${address.port}`);
});
