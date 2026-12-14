import fs from 'fs';
import path from 'path';

// Static guards for the Node services' containers and the trade tool's HTTP surface.

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), 'utf8');

describe('Node containers run as a non-root user', () => {
  test.each(['LumosApp/Dockerfile', 'LumosAI/Tools/LumosTradeTool/Dockerfile'])('%s', rel => {
    const lines = read(rel).split('\n').map(l => l.trim());
    const lastFrom = lines.map((l, i) => (/^FROM\s/i.test(l) ? i : -1)).filter(i => i >= 0).pop()!;
    const finalStage = lines.slice(lastFrom);
    const users = finalStage.filter(l => /^USER\s/i.test(l));
    expect(users.length).toBeGreaterThan(0);
    expect(users[users.length - 1]).not.toMatch(/^USER\s+(root|0)(\s|:|$)/i);
    const userIndex = finalStage.lastIndexOf(users[users.length - 1]);
    const cmdIndex = finalStage.findIndex(l => /^(CMD|ENTRYPOINT)\s/i.test(l));
    expect(userIndex).toBeLessThan(cmdIndex);
  });
});

describe('LumosTradeTool', () => {
  test('sends no CORS headers (it is only called server to server)', () => {
    const source = read('LumosAI/Tools/LumosTradeTool/src/index.ts');
    expect(source).not.toMatch(/Access-Control-Allow-Origin/);
  });
});
