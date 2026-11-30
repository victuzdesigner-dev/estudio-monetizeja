import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const files = new Map([
  ["/", "text/html; charset=utf-8"],
  ["/logo.png", "image/png"],
  ["/estudio.jpg", "image/jpeg"],
  ["/exemplo-novelinha.webp", "image/webp"],
  ["/exemplo-corte.webp", "image/webp"],
  ["/hero-criadores.webp", "image/webp"],
  ["/cena-citrica.webp", "image/webp"],
  ["/bonus-estudio.webp", "image/webp"],
  ["/fluxo-origem.webp", "image/webp"],
  ["/fluxo-ajustes.webp", "image/webp"],
  ["/fluxo-biblioteca.webp", "image/webp"],
]);
createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, "http://127.0.0.1");
    const asset = /^\/assets\/[\w-]+\.(js|css)$/.exec(pathname);
    const type = files.get(pathname) || (asset && (asset[1] === "js" ? "text/javascript" : "text/css"));
    if (!type || request.method !== "GET") { response.writeHead(404).end(); return; }
    const file = new URL("./dist" + (pathname === "/" ? "/index.html" : pathname), import.meta.url);
    const content = await readFile(file);
    response.writeHead(200, { "Content-Type":type, "Cache-Control":"no-store" });
    response.end(pathname === "/" ? content.toString().replace('<html lang="pt-BR">', '<html lang="pt-BR" data-preview="local">') : content);
  } catch {
    response.writeHead(503).end("Execute npm run build antes de abrir a demonstração.");
  }
}).listen(Number(process.argv[2]) || 5056, "127.0.0.1", function () {
  console.log(`http://127.0.0.1:${this.address().port}`);
});
