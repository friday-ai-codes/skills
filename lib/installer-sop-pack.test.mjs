import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { agentById } from './agents.mjs';
import { bundledSkills, installSkillsForAgent, selectedPacks } from './installer.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('selectedPacks 与 bundledSkills 支持 --pack sop 独立开启 friday-sop 及 delivery 全包包含', () => {
  const coreSkills = bundledSkills(packageRoot, selectedPacks({})).map((s) => s.name);
  assert.deepEqual(coreSkills, ['friday', 'friday-dev', 'friday-memory', 'friday-recall']);

  const sopSkills = bundledSkills(packageRoot, selectedPacks({ FRIDAY_SKILLS_PACKS: 'sop' })).map(
    (s) => s.name,
  );
  assert.equal(sopSkills.includes('friday-sop'), true);
  assert.equal(sopSkills.includes('friday-code'), false);
  assert.equal(sopSkills.length, 5);

  const deliverySkills = bundledSkills(
    packageRoot,
    selectedPacks({ FRIDAY_SKILLS_PACKS: 'delivery' }),
  ).map((s) => s.name);
  assert.equal(deliverySkills.includes('friday-sop'), true);
  assert.equal(deliverySkills.includes('friday-code'), true);
  assert.equal(deliverySkills.length, 10);
});

test('installSkillsForAgent 在开启 FRIDAY_SKILLS_PACKS=sop 时把 friday-sop 装入目标目录', () => {
  const cwd = process.cwd();
  const prevPacks = process.env.FRIDAY_SKILLS_PACKS;
  const tempDir = mkdtempSync(join(tmpdir(), 'friday-skills-sop-'));
  try {
    process.chdir(tempDir);
    process.env.FRIDAY_SKILLS_PACKS = 'sop';
    const agent = agentById('claude-code');
    const result = installSkillsForAgent(packageRoot, agent, { project: true });
    assert.equal(result.installed.includes('friday-sop'), true);
    assert.equal(existsSync(join(result.targetDir, 'friday-sop', 'SKILL.md')), true);
  } finally {
    process.chdir(cwd);
    if (prevPacks === undefined) delete process.env.FRIDAY_SKILLS_PACKS;
    else process.env.FRIDAY_SKILLS_PACKS = prevPacks;
    rmSync(tempDir, { recursive: true, force: true });
  }
});
