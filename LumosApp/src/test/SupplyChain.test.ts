import fs from 'fs';
import path from 'path';

// Guards the supply-chain pins across the repo: CDN assets, base images,
// deployed images and dependency installs must all be exact and verifiable.

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), 'utf8');

const TEMPLATE_DIRS = ['LumosApp/src/views', 'LumosApp/src/templates'];
const DOCKERFILES = [
  'LumosApp/Dockerfile',
  'LumosAI/Agents/LumosAgents/Dockerfile',
  'LumosAI/Tools/LumosTradeTool/Dockerfile',
];
const DEPLOY_SCRIPTS = [
  'LumosApp/_deploy.sh',
  'LumosAI/Agents/LumosAgents/_deploy.sh',
  'LumosAI/Tools/LumosTradeTool/_deploy.sh',
  'LumosAI/Tools/LumosDB/_deploy.sh',
];
const DIGEST = /@sha256:[0-9a-f]{64}\b/;

describe('CDN assets are pinned and integrity-checked', () => {
  const templates = TEMPLATE_DIRS.flatMap(dir =>
    fs.readdirSync(path.join(REPO, dir)).filter(f => f.endsWith('.ejs')).map(f => path.join(dir, f)));

  const remoteTags: [string, string][] = templates.flatMap(rel =>
    (read(rel).match(/<(?:script|link)\b(?:<%[\s\S]*?%>|[^>])*\b(?:src|href)="https?:\/\/[^"]+"(?:<%[\s\S]*?%>|[^>])*>/g) || [])
      .filter(tag => tag.startsWith('<script') || /rel="stylesheet"/.test(tag))
      .map(tag => [rel, tag] as [string, string]));

  test('there are remote assets to check', () => {
    expect(remoteTags.length).toBeGreaterThan(5);
  });

  test.each(remoteTags)('%s: %s', (_rel, tag) => {
    const url = /(?:src|href)="([^"]+)"/.exec(tag)![1];
    // An exact x.y.z version in the URL; no ranges, tags or unversioned paths
    expect(url).toMatch(/[@/]\d+\.\d+\.\d+\//);
    expect(url).not.toMatch(/\.x\b|latest/i);
    expect(tag).toMatch(/\bintegrity="sha(256|384|512)-[A-Za-z0-9+/]+={0,2}"/);
    expect(tag).toMatch(/\bcrossorigin="anonymous"/);
  });
});

describe('container images are pinned by digest', () => {
  test.each(DOCKERFILES)('%s: every FROM names a digest', rel => {
    const froms = read(rel).split('\n').filter(l => /^\s*FROM\s/i.test(l));
    expect(froms.length).toBeGreaterThan(0);
    for (const line of froms) expect(line).toMatch(DIGEST);
  });

  test.each(DEPLOY_SCRIPTS)('%s: deploys an image by digest, never a tag', rel => {
    const text = read(rel);
    const deploy = text.slice(text.indexOf('gcloud run deploy'));
    const imageArg = /--image="?\$\{?([A-Z_]+)\}?"?/.exec(deploy);
    expect(imageArg).not.toBeNull();
    const variable = imageArg![1];
    if (variable === 'DEPLOY_IMAGE') {
      // Resolved from the image this run built
      expect(text).toMatch(/IMAGE_DIGEST=\$\(gcloud artifacts docker images describe/);
      expect(text).toMatch(/DEPLOY_IMAGE="\$\{IMAGE_URL%:\*\}@\$\{IMAGE_DIGEST\}"/);
    } else {
      // A fixed image (the database toolbox) must itself be a digest
      const assigned = new RegExp(`^${variable}="([^"]+)"`, 'm').exec(text);
      expect(assigned).not.toBeNull();
      expect(assigned![1]).toMatch(DIGEST);
    }
  });
});

describe('dependency installs follow the lockfiles', () => {
  test.each(DOCKERFILES.filter(f => !f.includes('LumosAgents')))('%s: npm ci only', rel => {
    const text = read(rel);
    expect(text).not.toMatch(/npm install\b/);
    expect(text).toMatch(/npm ci\b/);
  });

  test('the trade tool image copies its own lockfile', () => {
    expect(read('LumosAI/Tools/LumosTradeTool/Dockerfile'))
      .toContain('COPY LumosAI/Tools/LumosTradeTool/package-lock.json');
  });

  test.each(['LumosApp/_deploy.sh', 'LumosAI/Tools/LumosTradeTool/_build.sh'])('%s: npm ci only', rel => {
    expect(read(rel)).not.toMatch(/npm install\b/);
  });

  test('the agent image installs a hashed, fully pinned Python lock', () => {
    expect(read('LumosAI/Agents/LumosAgents/Dockerfile')).toMatch(/pip install [^\n]*--require-hashes -r requirements\.txt/);
    const lock = read('LumosAI/Agents/LumosAgents/requirements.txt');
    const requirements = lock.split('\n').filter(l => /^[A-Za-z0-9]/.test(l));
    expect(requirements.length).toBeGreaterThan(50);
    for (const line of requirements) expect(line).toMatch(/^[A-Za-z0-9._-]+==[^\s=]+ \\$/);
    expect(lock).toMatch(/^google-adk==\d/m);
    expect(lock).toMatch(/^toolbox-core==\d/m);
    expect((lock.match(/--hash=sha256:[0-9a-f]{64}/g) || []).length).toBeGreaterThanOrEqual(requirements.length);
  });
});
