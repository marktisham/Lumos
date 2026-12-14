import fs from 'fs';
import path from 'path';

// Every deploy that uploads source to Cloud Build must leave local .env files behind.
// gcloud reads the .gcloudignore in the folder it uploads, so each upload folder needs its own.

const ROOT = path.join(__dirname, '..', '..', '..');

// Deploy script -> the folder its `gcloud builds submit` uploads
const UPLOADS: Record<string, string> = {
  'LumosApp/_deploy.sh': '.',
  'LumosAI/Tools/LumosTradeTool/_deploy.sh': '.',
  'LumosAI/Agents/LumosAgents/_deploy.sh': 'LumosAI/Agents/LumosAgents',
};

function deployScripts(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'dist', 'venv', '.venv'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...deployScripts(full));
    else if (entry.name.endsWith('.sh') && /gcloud builds submit/.test(fs.readFileSync(full, 'utf8'))) {
      out.push(path.relative(ROOT, full));
    }
  }
  return out;
}

describe('deploy uploads leave .env files behind', () => {
  test('every script that uploads source is listed here', () => {
    expect(deployScripts(ROOT).sort()).toEqual(Object.keys(UPLOADS).sort());
  });

  test.each(Object.entries(UPLOADS))('%s uploads a folder whose .gcloudignore excludes .env files', (_script, folder) => {
    const lines = fs.readFileSync(path.join(ROOT, folder, '.gcloudignore'), 'utf8')
      .split('\n').map(l => l.trim());
    expect(lines).toContain('.env');
    expect(lines).toContain('*.env');
  });
});
