import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

// Runs shell/_update_cron_jobs.sh against fake gcloud and curl commands, which record their
// arguments and what they are sent. Checks which jobs change and that neither the cron token
// nor the Google access token is ever printed or passed as a command-line argument (gcloud keeps
// its arguments in its own log files).

const SCRIPT = path.join(__dirname, '..', '..', '..', 'shell', '_update_cron_jobs.sh');
const NEW_TOKEN = 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f';
const OLD_TOKEN = 'OldUrlToken123456789';
const ACCESS_TOKEN = 'ya29.fake-google-access-token';
const APP = 'https://lumos-app-123.us-east4.run.app';

const JOBS = [
  {
    name: 'projects/p/locations/us-east4/jobs/lumos-refresh',
    httpTarget: { uri: `${APP}/cron?auth=${OLD_TOKEN}&op=refresh`, httpMethod: 'GET', headers: { 'User-Agent': 'Google-Cloud-Scheduler' } },
  },
  {
    name: 'projects/p/locations/us-east4/jobs/lumos-orders',
    httpTarget: { uri: `${APP}/cron?op=processOrders&auth=${OLD_TOKEN}`, httpMethod: 'GET', headers: { 'User-Agent': 'Google-Cloud-Scheduler', 'X-Extra': 'kept' } },
  },
  {
    name: 'projects/p/locations/us-east4/jobs/lumos-tokens',
    httpTarget: { uri: `${APP}/cron?op=testAccessTokens`, httpMethod: 'GET', headers: { 'X-Lumos-Cron-Token': 'previous' } },
  },
  {
    name: 'projects/p/locations/us-east4/jobs/other-service',
    httpTarget: { uri: 'https://other.example/autotrade?op=pulsecheck', httpMethod: 'POST', headers: { 'x-autotrade-token': 'not-ours' } },
  },
  {
    name: 'projects/p/locations/us-east4/jobs/not-cron',
    httpTarget: { uri: `${APP}/cronjobs?op=x`, httpMethod: 'GET' },
  },
];

type Run = { status: number; stdout: string; stderr: string; argv: string; patches: { url: string; body: any; headers: string }[] };

function runScript(opts: { token?: string; args?: string[]; input?: string; curlReply?: string; curlCode?: string } = {}): Run {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronjobs-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const jobsFile = path.join(dir, 'jobs.json');
  fs.writeFileSync(jobsFile, JSON.stringify(JOBS));
  const secretsFile = path.join(dir, 'secrets.json');
  fs.writeFileSync(secretsFile, JSON.stringify({ LumosApp: { auth: { password: 'pw', cronToken: opts.token ?? NEW_TOKEN } } }));
  const argvLog = path.join(dir, 'argv.log');
  const patchDir = path.join(dir, 'patches');
  fs.mkdirSync(patchDir);

  fs.writeFileSync(path.join(bin, 'gcloud'), `#!/bin/bash
printf 'gcloud %s\\n' "$*" >> "${argvLog}"
case "$1 $2 $3" in
  "scheduler jobs list") cat "${jobsFile}" ;;
  "auth print-access-token ") printf '%s\\n' '${ACCESS_TOKEN}' ;;
  *) echo "unexpected gcloud call" >&2; exit 9 ;;
esac
`, { mode: 0o755 });

  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/bash
printf 'curl %s\\n' "$*" >> "${argvLog}"
n=$(ls "${patchDir}" | wc -l | tr -d ' ')
url=""; headers=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -H) headers="$(cat "\${2#@}")"; shift 2 ;;
    -X|-w|--data-binary|-o) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
cat > "${patchDir}/$n.body"
printf '%s' "$url" > "${patchDir}/$n.url"
printf '%s' "$headers" > "${patchDir}/$n.headers"
printf '%s\\n%s' '${opts.curlReply ?? '{}'}' '${opts.curlCode ?? '200'}'
`, { mode: 0o755 });

  const result = spawnSync('bash', [SCRIPT, ...(opts.args ?? ['--yes'])], {
    env: { PATH: `${bin}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`, PROJECT_ID: 'p', REGION: 'us-east4', SECRETS_FILE: secretsFile },
    input: opts.input ?? '',
    encoding: 'utf8',
  });

  const patches = fs.readdirSync(patchDir).filter(f => f.endsWith('.body')).sort().map(f => {
    const n = f.replace('.body', '');
    return {
      url: fs.readFileSync(path.join(patchDir, `${n}.url`), 'utf8'),
      body: JSON.parse(fs.readFileSync(path.join(patchDir, f), 'utf8')),
      headers: fs.readFileSync(path.join(patchDir, `${n}.headers`), 'utf8'),
    };
  });
  const argv = fs.existsSync(argvLog) ? fs.readFileSync(argvLog, 'utf8') : '';
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr, argv, patches };
}

const hasJq = spawnSync('bash', ['-c', 'command -v jq']).status === 0;
const describeIfJq = hasJq ? describe : describe.skip;

describeIfJq('./lumos cron update-jobs', () => {
  test('moves every Lumos /cron job to the header and leaves other jobs alone', () => {
    const run = runScript();
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.patches.map(p => p.url)).toEqual([
      'https://cloudscheduler.googleapis.com/v1/projects/p/locations/us-east4/jobs/lumos-refresh?updateMask=httpTarget.uri,httpTarget.headers',
      'https://cloudscheduler.googleapis.com/v1/projects/p/locations/us-east4/jobs/lumos-orders?updateMask=httpTarget.uri,httpTarget.headers',
      'https://cloudscheduler.googleapis.com/v1/projects/p/locations/us-east4/jobs/lumos-tokens?updateMask=httpTarget.uri,httpTarget.headers',
    ]);
    expect(run.patches.map(p => p.body)).toEqual([
      { httpTarget: { uri: `${APP}/cron?op=refresh`, headers: { 'X-Lumos-Cron-Token': NEW_TOKEN } } },
      { httpTarget: { uri: `${APP}/cron?op=processOrders`, headers: { 'X-Extra': 'kept', 'X-Lumos-Cron-Token': NEW_TOKEN } } },
      { httpTarget: { uri: `${APP}/cron?op=testAccessTokens`, headers: { 'X-Lumos-Cron-Token': NEW_TOKEN } } },
    ]);
    expect(run.stdout).toContain('lumos-refresh  (op=refresh)  - token removed from URL');
    expect(run.stdout).toContain('lumos-tokens  (op=testAccessTokens)\n');
    expect(run.stdout).toContain('✓ lumos-orders updated');
    expect(run.stdout).not.toContain('other-service');
  });

  test('never prints a token or passes one as a command-line argument', () => {
    const run = runScript();
    for (const secret of [NEW_TOKEN, OLD_TOKEN, ACCESS_TOKEN]) {
      expect(run.stdout).not.toContain(secret);
      expect(run.stderr).not.toContain(secret);
      expect(run.argv).not.toContain(secret);
    }
    // The Google access token goes to curl through a file descriptor, not its arguments
    expect(run.patches[0].headers).toContain(`Authorization: Bearer ${ACCESS_TOKEN}`);
    expect(run.argv).toMatch(/curl .*-H @\/dev\/fd\/\d+/);
  });

  test('a failed update is reported with the token masked', () => {
    const run = runScript({ curlReply: `{"error":"bad header X-Lumos-Cron-Token=${NEW_TOKEN}"}`, curlCode: '400' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('lumos-refresh was not updated (HTTP 400)');
    expect(run.stderr).toContain('X-Lumos-Cron-Token=***');
    expect(run.stderr).not.toContain(NEW_TOKEN);
  });

  test('--only updates one job', () => {
    const run = runScript({ args: ['--only', 'lumos-orders', '--yes'] });
    expect(run.status).toBe(0);
    expect(run.patches).toHaveLength(1);
    expect(run.patches[0].url).toContain('/jobs/lumos-orders?');
  });

  test('--only with a job that is not a Lumos /cron job changes nothing', () => {
    const run = runScript({ args: ['--only', 'other-service', '--yes'] });
    expect(run.status).toBe(1);
    expect(run.patches).toHaveLength(0);
  });

  test('asks first, and changes nothing unless told yes', () => {
    const no = runScript({ args: [], input: 'n\n' });
    expect(no.status).toBe(0);
    expect(no.stdout).toContain('Nothing changed.');
    expect(no.patches).toHaveLength(0);
    expect(no.argv).not.toContain('print-access-token');

    const yes = runScript({ args: [], input: 'y\n' });
    expect(yes.patches).toHaveLength(3);
  });

  test('refuses a short token, and says how to make a new one without printing either', () => {
    const run = runScript({ token: OLD_TOKEN });
    expect(run.status).toBe(1);
    expect(run.patches).toHaveLength(0);
    expect(run.stderr).toContain('shorter than 32 characters');
    expect(run.stderr).toContain('openssl rand -hex 32');
    expect(run.stderr).not.toContain(OLD_TOKEN);
  });

  test('refuses a token with characters that would need escaping', () => {
    const run = runScript({ token: 'a'.repeat(40) + '"},"evil":"' });
    expect(run.status).toBe(1);
    expect(run.patches).toHaveLength(0);
    expect(run.stderr).toContain('may only contain');
  });
});
