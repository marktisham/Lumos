import fs from 'fs';
import path from 'path';

// The Lumos agents' Gemini model comes from one setting (LUMOS_GEMINI_MODEL), and they call it on
// the global Vertex AI endpoint: Gemini 3.x models are not served from regions such as us-east4,
// and gemini-2.5-flash passed its retirement date (Oct 20 2026).

const ROOT = path.join(__dirname, '..', '..', '..');
const AI = path.join(ROOT, 'LumosAI');
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const MODEL_EXPR = `os.environ.get('LUMOS_GEMINI_MODEL', '${DEFAULT_MODEL}')`;

function pythonFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.venv', 'venv', '__pycache__', 'dist'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...pythonFiles(full));
    else if (entry.name.endsWith('.py')) out.push(full);
  }
  return out;
}

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Gemini model', () => {
  const files = pythonFiles(AI);
  const agentFiles = files.filter(f => /^\s*model\s*=/m.test(fs.readFileSync(f, 'utf8')));

  test('every agent reads the model from LUMOS_GEMINI_MODEL, with the same default', () => {
    expect(agentFiles.map(f => path.relative(ROOT, f)).sort()).toEqual([
      'LumosAI/Agents/LumosAgents/LumosChatAgent/GoogleTools.py',
      'LumosAI/Agents/LumosAgents/LumosChatAgent/agent.py',
      'LumosAI/Agents/LumosAgents/LumosConjureAgent/agent.py',
      'LumosAI/Tools/LumosDB/my_agent/agent.py',
      'LumosAI/Tools/LumosTradeTool/my_agent/agent.py',
    ]);
    for (const f of agentFiles) {
      const src = fs.readFileSync(f, 'utf8');
      const models = [...src.matchAll(/^\s*model\s*=\s*(.+?),?\s*$/gm)].map(m => m[1]);
      expect(models).toEqual([MODEL_EXPR]);
      expect(src).toMatch(/^import os$/m);
    }
  });

  test('no retired Gemini 2.x model is referenced', () => {
    for (const f of files) expect(fs.readFileSync(f, 'utf8')).not.toMatch(/gemini-2\.\d/);
  });

  test('the deployed agents call the global endpoint and get the model setting', () => {
    const deploy = read('LumosAI/Agents/LumosAgents/_deploy.sh');
    expect(deploy).toContain('GOOGLE_CLOUD_LOCATION: "${LUMOS_GEMINI_LOCATION:-global}"');
    expect(deploy).toContain(`LUMOS_GEMINI_MODEL: "\${LUMOS_GEMINI_MODEL:-${DEFAULT_MODEL}}"`);
    expect(deploy).not.toContain('GOOGLE_CLOUD_LOCATION: "${REGION}"');
  });

  test('local agent runs call the global endpoint too', () => {
    for (const rel of [
      'LumosAI/Agents/LumosAgents/_run_local_agent.sh',
      'LumosAI/Tools/LumosDB/_run_local_agent.sh',
      'LumosAI/Tools/LumosTradeTool/_run_local_agent.sh',
    ]) {
      const src = read(rel);
      const exportAt = src.indexOf('export GOOGLE_CLOUD_LOCATION="${LUMOS_GEMINI_LOCATION:-global}"');
      expect(exportAt).toBeGreaterThan(-1);
      expect(exportAt).toBeLessThan(src.indexOf('\nadk web'));
    }
  });

  test('the environment template documents both settings', () => {
    const template = read('config/template.env');
    expect(template).toMatch(new RegExp(`^LUMOS_GEMINI_MODEL=${DEFAULT_MODEL}$`, 'm'));
    expect(template).toMatch(/^LUMOS_GEMINI_LOCATION=global$/m);
  });
});
