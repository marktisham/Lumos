#!/usr/bin/env python3
"""A fake gcloud for testing shell/_service_accounts.sh.

Keeps a project IAM policy and per-secret IAM policies in a JSON state file (FAKE_GCLOUD_STATE)
and logs every call (FAKE_GCLOUD_LOG). Like real gcloud, it refuses a project-level add or
remove without --condition once the project policy contains any conditional binding.
"""
import json
import os
import sys

STATE = os.environ['FAKE_GCLOUD_STATE']
LOG = os.environ['FAKE_GCLOUD_LOG']
args = sys.argv[1:]
with open(LOG, 'a') as f:
    f.write(' '.join(args) + '\n')


def opt(name):
    for i, a in enumerate(args):
        if a.startswith(f'--{name}='):
            return a.split('=', 1)[1]
        if a == f'--{name}' and i + 1 < len(args):
            return args[i + 1]
    return None


def load():
    with open(STATE) as f:
        return json.load(f)


def save(state):
    with open(STATE, 'w') as f:
        json.dump(state, f)


def parse_condition(text):
    if text is None:
        return 'MISSING'
    if text == 'None':
        return None
    # expression=...,title=...,description=...  (the expression has no commas)
    expr, rest = text.split(',title=', 1)
    title, desc = rest.split(',description=', 1)
    return {'expression': expr[len('expression='):], 'title': title, 'description': desc}


def has_conditions(policy):
    return any(b.get('condition') for b in policy['bindings'])


cmd = ' '.join(a for a in args[:3] if not a.startswith('-'))
state = load()

if args[:2] == ['config', 'get-value']:
    print('me@example.com')
elif args[:3] in (['iam', 'service-accounts', 'describe'], ['iam', 'service-accounts', 'update'],
                  ['iam', 'service-accounts', 'add-iam-policy-binding'], ['iam', 'service-accounts', 'get-iam-policy']):
    pass
elif args[:1] == ['run']:
    pass
elif args[:2] == ['projects', 'get-iam-policy']:
    policy = state['project']
    flt = opt('filter')
    fmt = opt('format') or ''
    if fmt == 'json':
        print(json.dumps(policy))
    elif flt and fmt == 'value(bindings.role)':
        member = flt.split('bindings.members:', 1)[1]
        for b in policy['bindings']:
            if member in b['members']:
                print(b['role'])
elif args[:2] in (['projects', 'add-iam-policy-binding'], ['projects', 'remove-iam-policy-binding']):
    policy = state['project']
    member, role = opt('member'), opt('role')
    cond = parse_condition(opt('condition'))
    if cond == 'MISSING' and has_conditions(policy):
        sys.stderr.write('ERROR: Adding or removing a binding without specifying a condition to a policy '
                         'containing conditions is prohibited in non-interactive mode.\n')
        sys.exit(1)
    if cond == 'MISSING':
        cond = None
    match = [b for b in policy['bindings'] if b['role'] == role and b.get('condition') == cond]
    if args[1] == 'add-iam-policy-binding':
        if match:
            if member not in match[0]['members']:
                match[0]['members'].append(member)
        else:
            b = {'role': role, 'members': [member]}
            if cond:
                b['condition'] = cond
            policy['bindings'].append(b)
    else:
        if not match or member not in match[0]['members']:
            sys.stderr.write(f'ERROR: Policy binding with the specified principal, role, and condition not found!\n')
            sys.exit(1)
        match[0]['members'].remove(member)
        policy['bindings'] = [b for b in policy['bindings'] if b['members']]
    save(state)
elif args[:2] == ['secrets', 'describe']:
    sys.exit(0 if args[2] in state['secrets'] else 1)
elif args[:2] == ['secrets', 'get-iam-policy']:
    members = state['secrets'].get(args[2])
    if members is None:
        sys.exit(1)
    print(json.dumps({'bindings': [{'role': 'roles/secretmanager.secretAccessor', 'members': members}] if members else []}))
elif args[:2] in (['secrets', 'add-iam-policy-binding'], ['secrets', 'remove-iam-policy-binding']):
    members = state['secrets'][args[2]]
    member = opt('member')
    if args[1] == 'add-iam-policy-binding':
        if member not in members:
            members.append(member)
    else:
        members.remove(member)
    save(state)
else:
    sys.stderr.write(f'fake gcloud: unhandled call: {" ".join(args)}\n')
    sys.exit(9)
