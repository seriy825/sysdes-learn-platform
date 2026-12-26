import { readFileSync } from 'node:fs';

const [file] = process.argv.slice(2);
const wanted = JSON.parse(readFileSync(file, 'utf8')).map((proxy) => ({
  enabled: true,
  toxics: [],
  ...proxy,
}));

async function call(method, path, body) {
  const response = await fetch(process.env.TOXIPROXY_URL + path, {
    method,
    body: body && JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

// With IPv6 in the container Toxiproxy reports a proxy created on 0.0.0.0 as [::].
const address = (listen) => listen.replace(/^(0\.0\.0\.0|\[::\])?:/, '*:');

const sameProxy = (a, b) =>
  a.name === b.name &&
  address(a.listen) === address(b.listen) &&
  a.upstream === b.upstream &&
  a.enabled === b.enabled;

// Toxiproxy fills in what the file leaves out: these defaults, and 0 for every attribute.
function sameToxic(
  actual,
  { type, stream = 'downstream', name = `${type}_${stream}`, toxicity = 1, attributes = {} },
) {
  return (
    actual.name === name &&
    actual.type === type &&
    actual.stream === stream &&
    actual.toxicity === toxicity &&
    Object.entries(actual.attributes).every(([key, value]) => value === (attributes[key] ?? 0))
  );
}

// The file is the whole truth on every run, but `up` runs this each time, and deleting a proxy cuts
// its connections. So touch only what differs. First all deletions: they free names and ports.
const current = Object.values(await call('GET', '/proxies'));
const kept = current.filter((proxy) => wanted.some((other) => sameProxy(proxy, other)));
for (const proxy of current) {
  if (!kept.includes(proxy)) await call('DELETE', `/proxies/${proxy.name}`);
}

for (const { toxics, ...proxy } of wanted) {
  const existing = kept.find(({ name }) => name === proxy.name);
  if (!existing) await call('POST', '/proxies', proxy);

  const actual = existing?.toxics ?? [];
  for (const toxic of actual) {
    if (!toxics.some((other) => sameToxic(toxic, other))) {
      await call('DELETE', `/proxies/${proxy.name}/toxics/${toxic.name}`);
    }
  }
  for (const toxic of toxics) {
    if (!actual.some((other) => sameToxic(other, toxic))) {
      await call('POST', `/proxies/${proxy.name}/toxics`, toxic);
    }
  }

  const names = toxics.map(({ type, attributes }) => `${type} ${JSON.stringify(attributes)}`);
  console.log(`${proxy.name}: ${proxy.listen} -> ${proxy.upstream} ${names.join(', ')}`);
}
