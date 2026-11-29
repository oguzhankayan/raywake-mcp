import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const files = {};
for (const skill of readdirSync('skills', { withFileTypes: true })) {
  if (!skill.isDirectory()) continue;
  for (const entry of readdirSync(join('skills', skill.name), { withFileTypes: true })) {
    if (entry.isFile()) files[`${skill.name}/${entry.name}`] = readFileSync(join('skills', skill.name, entry.name), 'utf8');
  }
}
writeFileSync('src/skills.generated.ts', `export const SKILL_FILES: Record<string, string> = ${JSON.stringify(files, null, 2)};\n`);
