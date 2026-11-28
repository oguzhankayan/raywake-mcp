import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { RaywakeClient, createMcpServer } from '../src/server.js';
import { SKILL_FILES } from '../src/skills.generated.js';

const names = ['raywake-create', 'raywake-inputs', 'raywake-model-picker'];

async function connect() {
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch: async () => { throw new Error('network disabled'); } }));
  const client = new Client({ name: 'skills-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { server, client };
}

it('serves skills/list and skills/get manifests whose digests and sizes match the markdown bytes', async () => {
  const { server, client } = await connect();
  try {
    const list = await client.request({ method: 'skills/list', params: {} }, z.any());
    expect(list.skills.map((skill: { frontmatter: { name: string } }) => skill.frontmatter.name).sort()).toEqual(names);
    for (const skill of list.skills) {
      const name = skill.frontmatter.name;
      expect(skill.uri).toBe(`skill://${name}/SKILL.md`);
      expect(skill.resources).toHaveLength(1);
      const bytes = readFileSync(`skills/${name}/SKILL.md`);
      expect(skill.resources[0]).toEqual({
        uri: skill.uri,
        digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
        size: bytes.byteLength,
      });
      const got = await client.request({ method: 'skills/get', params: { uri: skill.uri } }, z.any());
      expect(got.skill).toEqual(skill);
    }
  } finally {
    await client.close();
    await server.close();
  }
});

it('serves exact SKILL.md bytes through resources/read and keeps frontmatter names aligned with directories', async () => {
  const { server, client } = await connect();
  try {
    for (const name of names) {
      const uri = `skill://${name}/SKILL.md`;
      const result = await client.readResource({ uri });
      const text = result.contents[0].text;
      expect(text).toBe(readFileSync(`skills/${name}/SKILL.md`, 'utf8'));
      expect(text).toMatch(new RegExp(`^---\\nname: ${name}\\n`));
    }
  } finally {
    await client.close();
    await server.close();
  }
});

it('keeps skill text free of provider names, fixed prices and payment-page instructions', () => {
  const banned = /\b(fal|wiro|eachlabs|higgsfield|replicate|openai|anthropic|google|elevenlabs|stability|runway|luma|kling|minimax|bytedance|s3|cloudinary|r2)\b|\$\s?\d|\b\d+(?:\.\d+)?\s?(?:usd|dollars|cents)\b/gi;
  for (const [path, text] of Object.entries(SKILL_FILES)) {
    expect(text, path).not.toMatch(banned);
    expect(text, path).not.toMatch(/raywake\.si\/billing|https?:\/\/[^\s]*(?:pay|checkout)|open [^\n]*payment page/i);
  }
  expect(SKILL_FILES['raywake-create/SKILL.md']).toContain('The user must approve that exact quote in chat before generation.');
  expect(SKILL_FILES['raywake-create/SKILL.md']).toContain('the user adds balance at raywake.si themselves. Do not open, link, or offer a payment page.');
  expect(SKILL_FILES['raywake-inputs/SKILL.md']).toContain('Never upload customer files to third-party hosts.');
  expect(SKILL_FILES['raywake-inputs/SKILL.md']).toContain('Never shrink, trim, convert, re-encode, or embed a file as base64 or a data URI to avoid uploading.');
});

it('includes the three skills in the npm tarball dry-run', () => {
  const output = execFileSync('npm', ['pack', '--dry-run', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const files = JSON.parse(output)[0].files.map((file: { path: string }) => file.path);
  expect(files).toEqual(expect.arrayContaining(names.map(name => `skills/${name}/SKILL.md`)));
  expect(files).toContain('dist/skills.generated.js');
}, 30_000);
