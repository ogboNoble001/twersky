const fs = require('fs');
const path = require('path');

const DEFAULT_SKILLS_DIR = path.join(__dirname, '..', 'skills');
const SKILL_ORDER = [
  'monitored-sources',
  'admin-authorization',
  'deadlines',
  'reminders'
];

/**
 * Parses simple YAML frontmatter (`--- ... ---`) from a SKILL.md file.
 */
function parseFrontmatter(raw) {
  const normalized = String(raw || '').replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    return { meta: {}, body: normalized.trim() };
  }

  const meta = {};
  for (const line of match[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key) meta[key] = val;
  }

  return { meta, body: match[2].trim() };
}

/**
 * Loads all tool SKILL.md files from `src/skills/*\/SKILL.md` and returns
 * structured descriptions plus a formatted prompt block for the orchestrator.
 */
function loadToolSkills(skillsDir = DEFAULT_SKILLS_DIR) {
  if (!fs.existsSync(skillsDir)) {
    throw new Error(`Skills directory not found: ${skillsDir}`);
  }

  const entries = fs.readdirSync(skillsDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);

  entries.sort((a, b) => {
    const ia = SKILL_ORDER.indexOf(a);
    const ib = SKILL_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });

  const skills = [];
  const byName = {};

  for (const dirName of entries) {
    const skillPath = path.join(skillsDir, dirName, 'SKILL.md');
    if (!fs.existsSync(skillPath)) continue;

    const raw = fs.readFileSync(skillPath, 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    const name = meta.name || dirName.replace(/-/g, '_');
    const description = meta.description || '';

    const skill = {
      id: dirName,
      name,
      description,
      path: skillPath,
      body,
      content: raw.trim()
    };

    skills.push(skill);
    byName[dirName] = skill;
    byName[name] = skill;
  }

  const promptBlock = skills
    .map(s => `### Skill: ${s.name}\n${s.description ? `${s.description}\n\n` : ''}${s.body}`)
    .join('\n\n---\n\n');

  return {
    skills,
    byName,
    promptBlock
  };
}

module.exports = {
  loadToolSkills,
  parseFrontmatter,
  DEFAULT_SKILLS_DIR
};
