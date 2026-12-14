import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

// Runs LumosAI/Tools/LumosDB/_deploy.sh against a fake gcloud that records its arguments and
// what it is sent on stdin. Checks that the database password reaches Cloud Run only as a
// secret reference, and is never a command-line argument, never a plain environment variable,
// and never printed.

const LUMOSDB = path.join(__dirname, '..', '..', '..', 'LumosAI', 'Tools', 'LumosDB');
const DEPLOY = path.join(LUMOSDB, '_deploy.sh');
const PASSWORD = 'Db-Pa55word-6f1e9c2a7b';
const SERVICE = 'lumos-tool-lumosdb';
const PASSWORD_SECRET = `${SERVICE}-sql-password`;
const TOOL_SA = 'lumostool@p.iam.gserviceaccount.com';

type Run = { status: number; stdout: string; stderr: string; calls: string[]; stdinFor: Record<string, string> };

function runDeploy(opts: { existingSecret?: string | null } = {}): Run {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumosdb-deploy-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const callLog = path.join(dir, 'calls.log');
  const stdinDir = path.join(dir, 'stdin');
  fs.mkdirSync(stdinDir);
  const lumosSecret = path.join(dir, 'lumos.json');
  fs.writeFileSync(lumosSecret, JSON.stringify({ database: { user: 'lumosuser', password: PASSWORD } }));
  const existing = path.join(dir, 'existing');
  if (opts.existingSecret !== undefined && opts.existingSecret !== null) fs.writeFileSync(existing, opts.existingSecret);

  fs.writeFileSync(path.join(bin, 'gcloud'), `#!/bin/bash
printf '%s\\n' "gcloud $*" >> "${callLog}"
args="$*"
case "$args" in
  "secrets describe ${PASSWORD_SECRET} "*) [ -f "${existing}" ] || exit 1 ;;
  "secrets describe "*) exit 0 ;;
  "secrets versions access latest --secret=${PASSWORD_SECRET} "*) cat "${existing}" ;;
  "secrets versions access latest --secret=lumos "*) cat "${lumosSecret}" ;;
  "secrets versions add ${PASSWORD_SECRET} "*|"secrets create ${PASSWORD_SECRET} "*)
    if [[ "$args" == *"--data-file=-"* ]]; then cat > "${stdinDir}/$2-$3"; fi ;;
  "run services get-iam-policy"*"--filter"*) ;;
  *) ;;
esac
exit 0
`, { mode: 0o755 });

  const result = spawnSync('bash', [DEPLOY], {
    env: {
      PATH: `${bin}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`,
      LUMOS_ENVIRONMENT: 'production',
      PROJECT_ID: 'p',
      REGION: 'us-east4',
      TOOL_SERVICE_ACCOUNT: TOOL_SA,
      AGENT_SERVICE_ACCOUNT: 'lumosagent@p.iam.gserviceaccount.com',
      TOOL_LUMOSDB_SERVICE_URL: 'https://lumos-tool-lumosdb.example',
      TOOL_LUMOSDB_SERVICE_NAME: SERVICE,
      LUMOS_SECRET_NAME: 'lumos',
      SQL_INSTANCE: 'lumos-production',
    },
    encoding: 'utf8',
  });

  const calls = fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8').trim().split('\n') : [];
  const stdinFor: Record<string, string> = {};
  for (const f of fs.readdirSync(stdinDir)) stdinFor[f] = fs.readFileSync(path.join(stdinDir, f), 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr, calls, stdinFor };
}

const deployCall = (run: Run) => run.calls.find(c => c.startsWith('gcloud run deploy '))!;

const hasJq = spawnSync('bash', ['-c', 'command -v jq']).status === 0;
const describeIfJq = hasJq ? describe : describe.skip;

describeIfJq('LumosDB deploy: database password', () => {
  test('reaches Cloud Run only as a secret reference', () => {
    const run = runDeploy({ existingSecret: PASSWORD });
    expect(run.status).toBe(0);
    const deploy = deployCall(run);
    expect(deploy).toContain(`--set-secrets=/app/tools.yaml=${SERVICE}-tools-yaml:latest,LUMOSDB_SQL_PASSWORD=${PASSWORD_SECRET}:latest`);
    const envVars = deploy.match(/--set-env-vars=(\S+)/)![1];
    expect(envVars).toContain('SQL_USER=lumosuser');
    expect(envVars).not.toMatch(/PASSWORD/);
  });

  test('is never a command-line argument and never printed', () => {
    for (const existingSecret of [null, 'old-password', PASSWORD]) {
      const run = runDeploy({ existingSecret });
      expect(run.status).toBe(0);
      expect(run.calls.join('\n')).not.toContain(PASSWORD);
      expect(run.stdout).not.toContain(PASSWORD);
      expect(run.stderr).not.toContain(PASSWORD);
    }
  });

  test('creates its secret on the first deploy, sent on stdin', () => {
    const run = runDeploy({ existingSecret: null });
    expect(run.calls.some(c => c.startsWith(`gcloud secrets create ${PASSWORD_SECRET} --data-file=-`))).toBe(true);
    expect(run.stdinFor[`create-${PASSWORD_SECRET}`]).toBe(PASSWORD);
  });

  test('adds a version when the password has changed', () => {
    const run = runDeploy({ existingSecret: 'old-password' });
    expect(run.stdinFor[`versions-add`]).toBe(PASSWORD);
    expect(run.stdout).toContain('Updating database password secret');
  });

  test('adds nothing when the password is unchanged', () => {
    const run = runDeploy({ existingSecret: PASSWORD });
    expect(run.calls.some(c => c.startsWith(`gcloud secrets versions add ${PASSWORD_SECRET}`))).toBe(false);
    expect(run.calls.some(c => c.startsWith(`gcloud secrets create ${PASSWORD_SECRET}`))).toBe(false);
    expect(run.stdout).toContain('Database password secret is up to date');
  });

  test("lets only the service's own account read the secret", () => {
    const run = runDeploy({ existingSecret: PASSWORD });
    const grant = run.calls.find(c => c.startsWith(`gcloud secrets add-iam-policy-binding ${PASSWORD_SECRET} `))!;
    expect(grant).toContain(`--member=serviceAccount:${TOOL_SA}`);
    expect(grant).toContain('--role=roles/secretmanager.secretAccessor');
    // The grant comes before the deploy that needs it
    expect(run.calls.indexOf(grant)).toBeLessThan(run.calls.indexOf(deployCall(run)));
  });
});

describe('LumosDB config', () => {
  test('tools.yaml reads the password from LUMOSDB_SQL_PASSWORD', () => {
    const tools = fs.readFileSync(path.join(LUMOSDB, 'tools.yaml'), 'utf8');
    expect(tools).toContain('password: ${LUMOSDB_SQL_PASSWORD}');
    expect(tools).not.toContain('${SQL_PASSWORD}');
  });

  test('the local runner sets the same variable', () => {
    const runner = fs.readFileSync(path.join(LUMOSDB, '_run_toolbox.sh'), 'utf8');
    expect(runner).toMatch(/^export LUMOSDB_SQL_PASSWORD=/m);
    expect(runner).not.toMatch(/^export SQL_PASSWORD=/m);
  });
});
