import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const policyTemplate = read('agents/prompts/orchestrator.md');

function renderPolicyFor(backend) {
  return policyTemplate.replace(/\{\{slot:([a-z0-9-]+)\}\}/g, (_, name) =>
    read(`backends/${backend}/slots/${name}.md`).replace(/\s+$/, '')
  );
}

function parseRoutes(policy) {
  return new Map(policy.split('\n')
    .filter(line => /^\| [a-z]+ \|/.test(line))
    .map(line => {
      const [, role, include, exclude] = line.split('|').map(cell => cell.trim());
      assert.ok(include && exclude, role);
      return [role, { include, exclude }];
    }));
}

const routes = parseRoutes(renderPolicyFor('claude'));

for (const backend of ['claude', 'codex', 'opencode', 'zcode', 'orca']) {
  test(backend + ' native routing matches both sides of every policy route', () => {
    const backendRoutes = parseRoutes(renderPolicyFor(backend));
    const { agents } = JSON.parse(read('backends/' + backend + '/roster.json'));
    assert.deepEqual(Object.keys(agents).sort(), [...backendRoutes.keys()].sort());
    if (backend === 'orca') {
      assert.equal(backendRoutes.has('intake'), false);
    } else {
      assert.equal(backendRoutes.has('intake'), true);
    }
    for (const [role, { include, exclude }] of backendRoutes) {
      const { description } = agents[role];
      assert.ok(description.includes('Use when: ' + include + '. Do NOT use when: ' + exclude + '.'), role);
    }
  });
}

test('orca orchestrator policy replaces .oxbench task-queue instructions with intaker', () => {
  const orcaPolicy = renderPolicyFor('orca');
  assert.doesNotMatch(orcaPolicy, /Use `task-queue\.mjs`/);
  assert.doesNotMatch(orcaPolicy, /Existing `\.oxbench\/`/);
  assert.match(orcaPolicy, /intaker/);
  assert.match(orcaPolicy, /intaker-soul\.md/);
});

test('orchestrator session precedence yields native backends to Orca and lets Orca override them', () => {
  for (const backend of ['claude', 'codex', 'opencode', 'zcode']) {
    assert.match(
      renderPolicyFor(backend),
      /In an Orca session .* ignore this policy and follow the Orca prompt instead/,
      backend,
    );
  }
  assert.match(
    renderPolicyFor('orca'),
    /overrides any CLI-native global orchestrator loader or policy/,
  );
});

test('visual owns both modes and defaults to read-only analysis', () => {
  const visual = read('agents/prompts/visual.md');
  assert.ok(routes.has('visual'));
  assert.match(visual, /Analyze \(default\).*No shell, writes or live capture/);
  assert.match(visual, /Capture .*explicit request.*surface, state and timing/);
  for (const role of routes.keys()) {
    assert.doesNotMatch(read('agents/prompts/' + role + '.md'), /\b(observer|spotter|designer)\b/i, role);
  }
  assert.doesNotMatch(read('agents/disciplines.md'), /\b(observer|spotter|designer)\b/i);
});

test('ui owns both modes, defaults to design, and forbids self-switching', () => {
  const ui = read('agents/prompts/ui.md');
  assert.ok(routes.has('ui'));
  assert.match(ui, /Design \(default\).*design directory.*read-only/i);
  assert.match(ui, /Implement.*explicit `Mode: Implement`/);
  assert.match(ui, /Never switch modes on your own/);
});

test('the shared handoff defines both messages and replaces role-specific XML reports', () => {
  const disciplines = read('agents/disciplines.md');
  const fields = section => [...section.matchAll(/^- (\w+) — /gm)].map(match => match[1]);
  const [brief, report] = disciplines.split('## Handoff')[1].split('## Tool limits')[0].split('Terminal report');
  assert.deepEqual(fields(brief), ['ID', 'Goal', 'Inputs', 'Scope', 'Checks', 'Stop']);
  assert.deepEqual(fields(report), ['ID', 'Status', 'Result', 'Evidence', 'Error']);
  for (const role of routes.keys()) {
    const body = read('agents/prompts/' + role + '.md');
    assert.doesNotMatch(body, /<\/?(?:summary|changes|deliverables|verification|results|files|answer)>/i, role);
    if (role !== 'orchestrator') {
      assert.match(body, /Use when/);
      assert.match(body, /Do NOT use when/);
    }
  }
});
