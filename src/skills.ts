import { createHash } from 'node:crypto';
import { SkillsExtension, type Skill, type SkillSource } from '@modelcontextprotocol/server/ext/skills';
import { SKILL_FILES } from './skills.generated.js';

const base = 'skill://';

function frontmatter(text: string): Record<string, unknown> {
  const yaml = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
  return Object.fromEntries(yaml.split('\n').filter(Boolean).map(line => {
    const index = line.indexOf(':');
    return [line.slice(0, index), line.slice(index + 1).trim().replace(/^['"]|['"]$/g, '')];
  }));
}

const entries = new Map<string, { skill: Skill; text: string }>();
for (const [path, text] of Object.entries(SKILL_FILES)) {
  const uri = `${base}${path}`;
  const bytes = new TextEncoder().encode(text);
  entries.set(uri, {
    text,
    skill: {
      uri,
      frontmatter: frontmatter(text) as Skill['frontmatter'],
      resources: [{ uri, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, size: bytes.byteLength }],
    },
  });
}
const skills = [...entries.values()].map(entry => entry.skill).sort((a, b) => a.uri.localeCompare(b.uri));
const source: SkillSource = {
  async list() { return { skills }; },
  async get(uri) { return entries.get(uri)?.skill; },
  async read(uri) {
    const entry = entries.get(uri);
    return entry && { text: entry.text, mimeType: 'text/markdown' };
  },
};

export const skillsExtension = new SkillsExtension({ source });
