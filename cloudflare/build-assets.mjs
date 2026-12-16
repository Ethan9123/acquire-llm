import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';

const publicDir = new URL('./public/', import.meta.url);
await mkdir(publicDir, { recursive: true });
for (const name of ['cover.jpg', 'favicon.ico', 'css', 'js', 'logos']) {
  await cp(new URL('../' + name, import.meta.url), new URL(name, publicDir), { recursive: true });
}
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const sha = process.env.GITHUB_SHA;
const revision = /^[a-f0-9]{40}$/.test(sha) ? ` data-revision="${sha}"` : '';
await writeFile(new URL('index.html', publicDir), html.replace('<html ', `<html data-hosting="cloudflare"${revision} `));
