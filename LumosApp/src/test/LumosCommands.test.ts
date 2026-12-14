import fs from 'fs';
import path from 'path';

// ./lumos only passes a command on to shell/_invoker.sh if the command is in its KNOWN_ACTIONS list.
// A command handled by the invoker but missing from that list cannot be run ("Unknown command").

const ROOT = path.join(__dirname, '..', '..', '..');

function knownActions(): string[] {
  const lumos = fs.readFileSync(path.join(ROOT, 'lumos'), 'utf8');
  const match = lumos.match(/^KNOWN_ACTIONS=\(([^)]*)\)$/m);
  if (!match) throw new Error('KNOWN_ACTIONS not found in ./lumos');
  return [...match[1].matchAll(/"([^"]+)"/g)].map(m => m[1]);
}

function invokerOperations(): string[] {
  const invoker = fs.readFileSync(path.join(ROOT, 'shell', '_invoker.sh'), 'utf8');
  const body = invoker.slice(invoker.indexOf('case "$operation" in'));
  // Top-level branches of the case statement are indented two spaces: "  name)"
  return [...body.matchAll(/^ {2}([a-z][a-z-]*)\)$/gm)].map(m => m[1]);
}

describe('./lumos commands', () => {
  test('every command the invoker handles can be run through ./lumos', () => {
    const operations = invokerOperations();
    expect(operations.length).toBeGreaterThan(5);
    expect(operations.filter(op => !knownActions().includes(op))).toEqual([]);
  });

  test('./lumos cron is one of them', () => {
    expect(knownActions()).toContain('cron');
    expect(invokerOperations()).toContain('cron');
  });
});
