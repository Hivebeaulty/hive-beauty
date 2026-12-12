// Gera public/guia-socia.pdf a partir de public/guia-socia.pdf.b64.
//
// Por quê: o guia é um PDF binário e o envio de arquivos para o GitHub
// usado neste projeto só aceita texto (UTF-8). Então o PDF viaja como
// base64 (.b64, texto) e é decodificado aqui, no postinstall e antes do
// build — o deploy serve o guia atualizado em /guia-socia.pdf sem upload
// manual. Ao regenerar o guia (scripts/guia/gerar_guia.py), atualize o
// .b64:  base64 -w 76 public/guia-socia.pdf > public/guia-socia.pdf.b64
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const b64Path = join(root, "public", "guia-socia.pdf.b64");
const pdfPath = join(root, "public", "guia-socia.pdf");

if (!existsSync(b64Path)) {
  console.warn("[guia] public/guia-socia.pdf.b64 não encontrado; mantendo o PDF atual.");
  process.exit(0);
}

const pdf = Buffer.from(readFileSync(b64Path, "utf8").replace(/\s+/g, ""), "base64");
writeFileSync(pdfPath, pdf);
console.log(`[guia] public/guia-socia.pdf gerado (${pdf.length} bytes).`);
