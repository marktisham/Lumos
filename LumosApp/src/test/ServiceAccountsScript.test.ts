import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

// Runs shell/_service_accounts.sh (./lumos service update) against a fake gcloud that keeps an
// IAM policy, starting from the production layout of Dec 14 2026. Checks that the Lumos service
// accounts end with secret access per secret and Cloud SQL access limited to the Lumos instance,
// that the narrow grants come before the broad ones are removed, and that other principals'
// bindings (such as AutoTrade's conditional one) are left alone.

const SCRIPT = path.join(__dirname, '..', '..', '..', 'shell', '_service_accounts.sh');
const FAKE_GCLOUD = path.join(__dirname, 'fixtures', 'fake-gcloud-iam.py');

const P = 'p';
const TOOL = 'serviceAccount:lumostool@p.iam.gserviceaccount.com';
const APP = 'serviceAccount:lumosapp@p.iam.gserviceaccount.com';
const AGENT = 'serviceAccount:lumosagent@p.iam.gserviceaccount.com';
const AUTOTRADE = 'serviceAccount:autotrade@p.iam.gserviceaccount.com';
const LUMOS_CONDITION = {
  expression: 'resource.name == "projects/p/instances/lumos-production" && resource.service == "sqladmin.googleapis.com"',
  title: 'lumos-sql-instance-only',
  description: 'Lumos may connect only to its own Cloud SQL instance',
};
const AUTOTRADE_CONDITION = {
  expression: 'resource.name == "projects/p/instances/autotrade-production" && resource.service == "sqladmin.googleapis.com"',
  title: 'autotrade-production-only',
  description: 'AutoTrade may connect only to its own Cloud SQL instance',
};

type Binding = { role: string; members: string[]; condition?: Record<string, string> };
type State = { project: { bindings: Binding[] }; secrets: Record<string, string[]> };

function productionToday(): State {
  return {
    project: {
      bindings: [
        { role: 'roles/aiplatform.user', members: [AGENT, APP, TOOL] },
        { role: 'roles/cloudsql.client', members: [APP, TOOL, 'user:me@example.com'] },
        { role: 'roles/cloudsql.client', members: [AUTOTRADE], condition: AUTOTRADE_CONDITION },
        { role: 'roles/datastore.user', members: [AUTOTRADE, APP, TOOL] },
        { role: 'roles/secretmanager.secretAccessor', members: [APP, TOOL] },
        { role: 'roles/owner', members: ['user:me@example.com'] },
      ],
    },
    secrets: {
      'lumos': [AGENT, APP, TOOL],
      'lumos-tool-lumosdb-tools-yaml': [],
      'lumos-tool-lumosdb-sql-password': [TOOL],
      'autotrade-sender-gmail-pwd': [AUTOTRADE],
    },
  };
}

function run(state: State) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-script-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.copyFileSync(FAKE_GCLOUD, path.join(bin, 'gcloud'));
  fs.chmodSync(path.join(bin, 'gcloud'), 0o755);
  const stateFile = path.join(dir, 'state.json');
  const logFile = path.join(dir, 'calls.log');
  fs.writeFileSync(stateFile, JSON.stringify(state));
  const result = spawnSync('bash', [SCRIPT], {
    env: {
      PATH: `${bin}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`,
      FAKE_GCLOUD_STATE: stateFile,
      FAKE_GCLOUD_LOG: logFile,
      PROJECT_ID: P,
      REGION: 'us-east4',
      TOOL_SERVICE_ACCOUNT: 'lumostool@p.iam.gserviceaccount.com',
      AGENT_SERVICE_ACCOUNT: 'lumosagent@p.iam.gserviceaccount.com',
      LUMOS_APP_SERVICE_ACCOUNT: 'lumosapp@p.iam.gserviceaccount.com',
      LUMOS_SECRET_NAME: 'lumos',
      SQL_INSTANCE: 'lumos-production',
      TOOL_LUMOSDB_SERVICE_NAME: 'lumos-tool-lumosdb',
      TOOL_LUMOSTRADE_SERVICE_NAME: 'lumos-tool-trade',
    },
    encoding: 'utf8',
  });
  const finalState: State = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const calls = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n') : [];
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr, state: finalState, calls };
}

function rolesOf(state: State, member: string) {
  return state.project.bindings
    .filter(b => b.members.includes(member))
    .map(b => (b.condition ? `${b.role} [${b.condition.title}]` : b.role))
    .sort();
}

const hasTools = spawnSync('bash', ['-c', 'command -v jq && command -v python3']).status === 0;
const describeIfTools = hasTools ? describe : describe.skip;

describeIfTools('./lumos service update', () => {
  test('narrows the Lumos accounts to what they use', () => {
    const r = run(productionToday());
    expect(r.stderr).not.toMatch(/ERROR|Could not remove/);
    expect(r.status).toBe(0);
    for (const sa of [TOOL, APP]) {
      expect(rolesOf(r.state, sa)).toEqual([
        'roles/aiplatform.user',
        'roles/cloudsql.client [lumos-sql-instance-only]',
        'roles/datastore.user',
      ]);
    }
    expect(rolesOf(r.state, AGENT)).toEqual(['roles/aiplatform.user']);
    const lumosBinding = r.state.project.bindings.find(b => b.condition?.title === 'lumos-sql-instance-only')!;
    expect(lumosBinding.condition).toEqual(LUMOS_CONDITION);
  });

  test('grants secret access per secret, and the agents get none', () => {
    const r = run(productionToday());
    expect(r.state.secrets['lumos'].sort()).toEqual([APP, TOOL].sort());
    expect(r.state.secrets['lumos-tool-lumosdb-tools-yaml']).toEqual([TOOL]);
    expect(r.state.secrets['lumos-tool-lumosdb-sql-password']).toEqual([TOOL]);
    expect(r.state.secrets['autotrade-sender-gmail-pwd']).toEqual([AUTOTRADE]);
  });

  test('leaves other principals alone, including AutoTrade’s conditional binding', () => {
    const r = run(productionToday());
    expect(rolesOf(r.state, AUTOTRADE)).toEqual(['roles/cloudsql.client [autotrade-production-only]', 'roles/datastore.user']);
    expect(rolesOf(r.state, 'user:me@example.com')).toEqual(['roles/cloudsql.client', 'roles/owner']);
  });

  test('adds the narrow grants before removing the broad ones', () => {
    const r = run(productionToday());
    const at = (pattern: RegExp) => r.calls.findIndex(c => pattern.test(c));
    const removeProjectSecretAccess = at(/^projects remove-iam-policy-binding p --member=serviceAccount:lumostool@\S+ --role=roles\/secretmanager\.secretAccessor/);
    const grantToolsYaml = at(/^secrets add-iam-policy-binding lumos-tool-lumosdb-tools-yaml --member=serviceAccount:lumostool@/);
    expect(grantToolsYaml).toBeGreaterThanOrEqual(0);
    expect(removeProjectSecretAccess).toBeGreaterThan(grantToolsYaml);

    for (const sa of ['lumostool', 'lumosapp']) {
      const addConditional = at(new RegExp(`^projects add-iam-policy-binding p --member=serviceAccount:${sa}@\\S+ --role=roles/cloudsql\\.client --condition=expression=`));
      const removeBroad = at(new RegExp(`^projects remove-iam-policy-binding p --member=serviceAccount:${sa}@\\S+ --role=roles/cloudsql\\.client --condition=None`));
      expect(addConditional).toBeGreaterThanOrEqual(0);
      expect(removeBroad).toBeGreaterThan(addConditional);
    }
  });

  test('running it again changes nothing', () => {
    const first = run(productionToday());
    const second = run(first.state);
    expect(second.status).toBe(0);
    expect(second.state).toEqual(first.state);
    expect(second.calls.filter(c => / (add|remove)-iam-policy-binding /.test(c) && !c.startsWith('iam ') && !c.startsWith('run '))).toEqual([]);
  });

  test('every project-level change names its condition, as gcloud requires once any binding has one', () => {
    const r = run(productionToday());
    const projectChanges = r.calls.filter(c => /^projects (add|remove)-iam-policy-binding /.test(c));
    expect(projectChanges.length).toBeGreaterThan(0);
    for (const c of projectChanges) expect(c).toMatch(/--condition=/);
  });
});
