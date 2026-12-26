import { readFileSync } from 'node:fs';

const [file] = process.argv.slice(2);
const proxies = JSON.parse(readFileSync(file, 'utf8'));

async function call(method, path, body) {
  const response = await fetch(process.env.TOXIPROXY_URL + path, {
    method,
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

// Start from nothing, so that the file is the whole truth on every run.
for (const name of Object.keys(await call('GET', '/proxies'))) {
  await call('DELETE', `/proxies/${name}`);
}
for (const { toxics = [], ...proxy } of proxies) {
  await call('POST', '/proxies', { enabled: true, ...proxy });
  for (const toxic of toxics) await call('POST', `/proxies/${proxy.name}/toxics`, toxic);
  const names = toxics.map(({ type, attributes }) => `${type} ${JSON.stringify(attributes)}`);
  console.log(`${proxy.name}: ${proxy.listen} -> ${proxy.upstream} ${names.join(', ')}`);
}
