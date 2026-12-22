// The plugin end to end in a sandbox the testing kit makes: `eidos teams` run
// as a person would, and the app's routes as the page calls them, against the
// fake Microsoft.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { pluginSandbox, type PluginSandbox } from 'eidosmd/plugin-testing';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { ACCESS, REFRESH, REFRESH_ROTATED, startFakeMicrosoft, type FakeMicrosoft } from './fake-microsoft.ts';

const LINK = 'https://teams.microsoft.com/l/channel/19%3Aabc%40thread.tacv2/General?groupId=11111111-2222-3333-4444-555555555555&tenantId=66666666-7777-8888-9999-000000000000';
const OTHER = 'https://teams.microsoft.com/l/channel/19%3Aother%40thread.tacv2/Other?groupId=11111111-2222-3333-4444-555555555555';
const DOC = 'OVERVIEW.md';

let sandbox: PluginSandbox;
let fake: FakeMicrosoft;
let env: Record<string, string>;
let n = 0;

const run = (args: string[]) => sandbox.run(['teams', ...args], { env });
const ok = async (args: string[]): Promise<string> => {
  const result = await run(args);
  assert.equal(result.status, 0, `eidos teams ${args.join(' ')}\n${result.stderr}${result.stdout}`);
  return result.stdout;
};
const published = (): string => readFileSync(path.join(sandbox.root, '.eidos/plugins/teams/published.yaml'), 'utf8');
const credentials = (): string => path.join(sandbox.appData, 'plugins/teams/credentials.json');
const writeDoc = (text: string): void => writeFileSync(path.join(sandbox.root, DOC), text);
const signIn = async (edit: boolean): Promise<void> => {
  await ok(['login', ...(edit ? ['--edit'] : [])]);
};
// each test publishes to a destination of its own, so none sees another's record
const destination = async (): Promise<string> => {
  const name = `dest-${(n += 1)}`;
  await ok(['connect', name, '--channel', LINK]);
  return name;
};

before(async () => {
  fake = await startFakeMicrosoft();
  env = { EIDOS_TEAMS_LOGIN_BASE: fake.address, EIDOS_TEAMS_GRAPH_BASE: fake.address };
  Object.assign(process.env, env);
  sandbox = await pluginSandbox('plugins/teams/dist');
  const framework = path.join(sandbox.root, '.eidos/Framework.yaml');
  const text = readFileSync(framework, 'utf8');
  writeFileSync(framework, `${text.replace(/^top_level:.*\n(?:[ -].*\n)*/m, '')}top_level:\n  - title: Overview\n    path: ../${DOC}\n    description: The overview\n`);
  writeDoc('# Overview\n\nFirst words.\n');
});
after(async () => {
  await sandbox.close();
  await fake.close();
});
beforeEach(() => {
  fake.graph.length = 0;
  fake.failNext.length = 0;
  fake.pollAnswers.length = 0;
  fake.refuseScopes.length = 0;
  fake.failTags = 0;
  writeDoc('# Overview\n\nFirst words.\n');
});

test('REQ2: a destination is added by its link and shared in the settings, and a bad one is refused', async () => {
  const name = await destination();
  const settings = readFileSync(path.join(sandbox.root, '.eidos/plugins/teams/settings.yaml'), 'utf8');
  assert.match(settings, /19:abc@thread\.tacv2/);
  assert.equal((await run(['connect', name, '--channel', LINK])).status, 1);
  const bad = await run(['connect', 'bad', '--channel', 'https://example.com']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Get link to channel/);
});

test('REQ2: a channel needs only its link, and a name of any words is made fit', async () => {
  const before = (await sandbox.route<{ destinations: Array<{ name: string }> }>('GET', 'state')).destinations.map((held) => held.name);
  const link = (id: string, title: string): string => `https://teams.microsoft.com/l/channel/19%3A${id}%40thread.tacv2/${encodeURIComponent(title)}?groupId=11111111-2222-3333-4444-555555555555`;
  const first = await sandbox.route<{ name: string; channel_name: string }>('POST', 'connect', { body: { link: link('one', 'Eidos Publish Testing') } });
  assert.equal(first.name, 'eidos-publish-testing');
  assert.equal(first.channel_name, 'Eidos Publish Testing');
  await assert.rejects(sandbox.route('POST', 'connect', { body: { link: link('one', 'Eidos Publish Testing') } }), /already added, as Eidos Publish Testing/);
  const sameTitle = await sandbox.route<{ name: string }>('POST', 'connect', { body: { link: link('two', 'Eidos Publish Testing') } });
  assert.equal(sameTitle.name, 'eidos-publish-testing-2');
  assert.equal((JSON.parse(await ok(['connect', 'Team Updates!', '--channel', link('three', 'General'), '--json'])) as { name: string }).name, 'team-updates');
  assert.match(await ok(['connect', '--channel', link('four', 'General')]), /Added general, the General channel/);
  for (const name of ['eidos-publish-testing', 'eidos-publish-testing-2', 'team-updates', 'general']) await ok(['disconnect', name]);
  assert.deepEqual((await sandbox.route<{ destinations: Array<{ name: string }> }>('GET', 'state')).destinations.map((held) => held.name), before);
});

test('a channel shows its team, looked up with the sign-in, and still adds without one', async () => {
  const link = (id: string): string => `https://teams.microsoft.com/l/channel/19%3A${id}%40thread.tacv2/General?groupId=11111111-2222-3333-4444-555555555555`;
  const team = (name: string): Promise<string | undefined> => sandbox.route<{ destinations: Array<{ name: string; team_name?: string }> }>('GET', 'state').then((state) => state.destinations.find((held) => held.name === name)?.team_name);

  // signed out: added all the same, saying how to see its team
  await ok(['logout']);
  const signedOut = await ok(['connect', 'team-out', '--channel', link('team-out')]);
  assert.match(signedOut, /Added team-out, the General channel\.\n/);
  assert.match(signedOut, /Sign in with `eidos teams login` to show which team/);
  assert.equal(await team('team-out'), undefined);

  // a sign-in from before the permission, which Microsoft will not extend: told to update it, at its own level
  await signIn(false);
  const held = JSON.parse(readFileSync(credentials(), 'utf8')) as { scopes: string[] };
  assert.ok(held.scopes.includes('Team.ReadBasic.All'));
  writeFileSync(credentials(), JSON.stringify({ ...held, scopes: held.scopes.filter((scope) => scope !== 'Team.ReadBasic.All') }));
  fake.refuseScopes.push('Team.ReadBasic.All');
  assert.match(await ok(['connect', 'team-old', '--channel', link('team-old')]), /Your sign-in cannot read team names\. Run `eidos teams login` to update your sign-in\./);
  assert.equal((await sandbox.route<{ account: { can_name_teams: boolean } }>('GET', 'state')).account.can_name_teams, false);
  // the page's one try, in the background, is refused too
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal((await sandbox.route<{ account: { can_name_teams: boolean } }>('GET', 'state')).account.can_name_teams, false);
  fake.refuseScopes.length = 0;

  // signing in again names the channels added without a team
  await signIn(false);
  assert.equal(await team('team-out'), 'Engineering');
  assert.equal(await team('team-old'), 'Engineering');

  // signed in: named as it is added, shown wherever the channel is listed
  const added = await ok(['connect', 'team-in', '--channel', link('team-in')]);
  assert.match(added, /Added team-in, the General channel in Engineering\.\n$/);
  assert.match(await ok(['destinations']), /team-in {2}Engineering \/ General/);
  await assert.rejects(ok(['connect', '--channel', link('team-in')]), /already added, as Engineering \/ General/);

  // a channel saved without a team, as a teammate's older sign-in leaves one, is named when the page next loads
  const current = readFileSync(credentials(), 'utf8');
  const parsed = JSON.parse(current) as { scopes: string[] };
  writeFileSync(credentials(), JSON.stringify({ ...parsed, scopes: parsed.scopes.filter((scope) => scope !== 'Team.ReadBasic.All') }));
  await ok(['connect', 'team-shared', '--channel', link('team-shared')]);
  writeFileSync(credentials(), current);
  await team('team-shared');
  for (let tries = 0; tries < 50 && (await team('team-shared')) === undefined; tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await team('team-shared'), 'Engineering');

  // a team that cannot be found leaves the channel added, under its own name, and the page does not keep asking
  const unknown = 'https://teams.microsoft.com/l/channel/19%3Ateam-gone%40thread.tacv2/General?groupId=99999999-2222-3333-4444-555555555555';
  assert.match(await ok(['connect', 'team-gone', '--channel', unknown]), /Added team-gone, the General channel\.\n$/);
  assert.equal(await team('team-gone'), undefined);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const asked = fake.teamLookups.filter((id) => id.startsWith('99999999')).length;
  assert.equal(await team('team-gone'), undefined);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(fake.teamLookups.filter((id) => id.startsWith('99999999')).length, asked);

  for (const name of ['team-out', 'team-old', 'team-in', 'team-shared', 'team-gone']) await ok(['disconnect', name]);
});

test('the page reads and writes its settings in words, and a local one stays local', async () => {
  const defaults = await sandbox.route<{ reply: boolean; reply_min_chars: number }>('GET', 'options');
  assert.equal(defaults.reply, true);
  assert.equal(defaults.reply_min_chars, 120);
  const changed = await sandbox.route<{ reply: boolean; reply_min_chars: number }>('POST', 'options', { body: { name: 'reply_min_chars', value: '40' } });
  assert.equal(changed.reply_min_chars, 40);
  assert.equal((await sandbox.route<{ reply: boolean }>('POST', 'options', { body: { name: 'reply', value: false } })).reply, false);
  await assert.rejects(sandbox.route('POST', 'options', { body: { name: 'reply_min_chars', value: 'lots' } }), /whole number/);
  await assert.rejects(sandbox.route('POST', 'options', { body: { name: 'destinations', value: [] } }), /no setting called/);
  await sandbox.route('POST', 'options', { body: { name: 'reply', value: true } });
  await sandbox.route('POST', 'options', { body: { name: 'reply_min_chars', value: 120 } });
});

test('a first post mentions who was chosen, an edit keeps them, and a reply names nobody', async () => {
  await signIn(true);
  const name = await destination();
  writeDoc('# Overview\n\nFirst words.\n');
  const search = await sandbox.route<{ mentions: Array<{ kind: string; id: string; name: string }>; tags: string }>('POST', 'mentions', { body: { destination: name, query: 'project' } });
  assert.deepEqual(search, { mentions: [{ kind: 'tag', id: 'tag-1', name: 'Project Managers', scope: '11111111-2222-3333-4444-555555555555' }], tags: 'ok' });
  const found = search.mentions;
  const people = (await sandbox.route<{ mentions: Array<{ kind: string; name: string }> }>('POST', 'mentions', { body: { destination: name, query: 'janelle' } })).mentions;
  assert.deepEqual(people.map((held) => held.name), ['Janelle Reyes']);
  assert.doesNotMatch(fake.lookups.join(), /no consistency level/);
  fake.graph.length = 0;
  const chosen = [found[0], { kind: 'person', id: 'user-1', name: 'Janelle <Reyes>' }, { kind: 'channel', id: '19:abc@thread.tacv2', name: 'General' }];
  await sandbox.route('POST', 'publish', { body: { file: DOC, destination: name, mentions: chosen } });
  const posted = fake.graph[0]!.body;
  assert.equal(posted.body.content, '<h1>Overview</h1><p>First words.</p><p><at id="0">Project Managers</at> <at id="1">Janelle &lt;Reyes&gt;</at> <at id="2">General</at></p>');
  assert.deepEqual(posted.mentions?.map((held) => held.mentioned), [
    { tag: { id: 'tag-1', displayName: 'Project Managers' } },
    { user: { id: 'user-1', displayName: 'Janelle <Reyes>', userIdentityType: 'aadUser' } },
    { conversation: { id: '19:abc@thread.tacv2', displayName: 'General', conversationIdentityType: 'channel' } },
  ]);
  assert.equal((JSON.parse(await ok(['publish', DOC, '--to', name, '--dry-run', '--json'])) as { action: string }).action, 'none', 'who is mentioned is not a change to the file');

  fake.graph.length = 0;
  writeDoc(`# Overview\n\nFirst words.\n\n## New\n\n${'x'.repeat(200)}\n`);
  await ok(['publish', DOC, '--to', name]);
  assert.equal(fake.graph[0]?.method, 'PATCH');
  assert.equal(fake.graph[0]?.body.mentions?.length, 3, 'an edit that left them out would strip them');
  assert.match(fake.graph[1]?.path ?? '', /replies$/);
  assert.equal(fake.graph[1]?.body.mentions, undefined);

  writeDoc('# Overview\n\nFirst words.\n');
  await assert.rejects(run(['publish', DOC, '--to', name, '--mention', 'Nobody']).then((result) => (result.status === 0 ? null : Promise.reject(new Error(result.stderr)))), /Nobody/);
});

test('a project default starts each first post, can be changed, and leaves out a tag of another team', async () => {
  await signIn(true);
  const name = await destination();
  const [tag] = (await sandbox.route<{ mentions: Array<{ kind: string; id: string; name: string; scope: string }> }>('POST', 'mentions', { body: { query: 'project' } })).mentions;
  assert.equal(tag?.scope, '11111111-2222-3333-4444-555555555555');
  const person = { kind: 'person', id: 'user-1', name: 'Janelle Reyes' };
  await sandbox.route('POST', 'options', { body: { name: 'default_mentions', value: [tag, person] } });
  writeDoc('# Overview\n\nFirst words.\n');
  const plan = await sandbox.route<{ first: { mentions: Array<{ name: string }> } }>('POST', 'plan', { body: { file: DOC, destination: name } });
  assert.deepEqual(plan.first.mentions.map((held) => held.name), ['Project Managers', 'Janelle Reyes']);

  const elsewhere = 'other-team';
  await ok(['connect', elsewhere, '--channel', 'https://teams.microsoft.com/l/channel/19%3Aelse%40thread.tacv2/Else?groupId=99999999-2222-3333-4444-555555555555']);
  const there = await sandbox.route<{ first: { mentions: Array<{ name: string }> } }>('POST', 'plan', { body: { file: DOC, destination: elsewhere } });
  assert.deepEqual(there.first.mentions.map((held) => held.name), ['Janelle Reyes'], 'the tag means nothing in another team');
  await ok(['disconnect', elsewhere]);

  fake.graph.length = 0;
  await sandbox.route('POST', 'publish', { body: { file: DOC, destination: name, mentions: [person] } });
  assert.equal(fake.graph[0]?.body.mentions?.length, 1, 'what the person chose wins');
  assert.equal((await sandbox.route<{ default_mentions: unknown[] }>('GET', 'options')).default_mentions.length, 2, 'changing it for one post leaves the default');
  await sandbox.route('POST', 'options', { body: { name: 'default_mentions', value: [] } });
});

test('a plain sign-in mentions people and the channel with no administrator, and tags come with the approval', async () => {
  await signIn(false);
  const name = await destination();
  type Search = { mentions: Array<{ kind: string; name: string }>; tags: string };
  const found = await sandbox.route<Search>('POST', 'mentions', { body: { destination: name, query: 'project' } });
  assert.deepEqual(found, { mentions: [], tags: 'unavailable' }, 'a plain sign-in says tags cannot be searched, rather than finding none');
  const people = await sandbox.route<Search>('POST', 'mentions', { body: { destination: name, query: 'janelle' } });
  assert.deepEqual(people.mentions, [{ kind: 'person', id: 'user-1', name: 'Janelle Reyes' }]);
  const channel = await sandbox.route<Search>('POST', 'mentions', { body: { destination: name, query: 'general' } });
  assert.equal(channel.mentions[0]?.kind, 'channel');
  const account = (await sandbox.route<{ account: { can_mention_tags: boolean } }>('GET', 'state')).account;
  assert.equal(account.can_mention_tags, false);
});

test('a first post shares the properties chosen, and later edits keep sharing them', async () => {
  await signIn(true);
  const name = await destination();
  writeDoc('---\ndate: 2026-08-12 14:00\nstatus: Draft\nowners: [Ada, Grace]\nnested: { a: 1 }\n---\n# Overview\n\nFirst words.\n');
  const plan = await sandbox.route<{ action: string; first: { properties: Array<{ name: string; label: string; value: string }>; chosen: string[] } }>('POST', 'plan', { body: { file: DOC, destination: name } });
  assert.deepEqual(plan.first.properties, [
    { name: 'date', label: 'Date', value: '2026-08-12 14:00' },
    { name: 'status', label: 'Status', value: 'Draft' },
    { name: 'owners', label: 'Owners', value: 'Ada, Grace' },
  ]);
  assert.deepEqual(plan.first.chosen, []);
  const chosen = await sandbox.route<{ message: string }>('POST', 'plan', { body: { file: DOC, destination: name, properties: ['date', 'owners'] } });
  assert.equal(chosen.message, '<h1>Overview</h1><p><strong>Date:</strong> 2026-08-12 14:00<br><strong>Owners:</strong> Ada, Grace</p><p>First words.</p>');
  fake.graph.length = 0;
  await sandbox.route('POST', 'publish', { body: { file: DOC, destination: name, properties: ['date', 'owners'] } });
  assert.match(fake.graph[0]?.body.body.content ?? '', /Date:<\/strong> 2026-08-12 14:00/);

  fake.graph.length = 0;
  writeDoc('---\ndate: 2026-08-13 09:00\nstatus: Final\nowners: [Ada, Grace]\n---\n# Overview\n\nFirst words.\n');
  const edit = await sandbox.route<{ action: string; first?: unknown; reply: string[]; message: string }>('POST', 'plan', { body: { file: DOC, destination: name } });
  assert.equal(edit.action, 'edit');
  assert.equal(edit.first, undefined, 'the choice is a first post\'s');
  assert.deepEqual(edit.reply, ['Date: 2026-08-12 14:00 → 2026-08-13 09:00']);
  assert.match(edit.message, /2026-08-13 09:00/);
  writeDoc('---\ndate: 2026-08-13 09:00\nstatus: Draft\nowners: [Ada, Grace]\n---\n# Overview\n\nFirst words.\n');
  writeDoc('# Overview\n\nFirst words.\n');
});

test('Automations can publish: the step runs anywhere and says it leaves the machine', async () => {
  await signIn(true);
  const name = await destination();
  writeDoc('# Overview\n\nFrom an automation.\n');
  const catalog = JSON.parse((await sandbox.run(['automations', 'catalog', '--json'], { env })).stdout) as { actions: Array<{ id: string; title: string; leaves: boolean; where: string; fields: Array<{ name: string; options?: string[] }> }> };
  const step = catalog.actions.find((held) => held.id === 'teams.publish');
  assert.equal(step?.title, 'Publish to Teams');
  assert.equal(step?.leaves, true);
  assert.equal(step?.where, 'anywhere');
  assert.ok(step?.fields.find((field) => field.name === 'channel')?.options?.includes(name));
  const file = path.join(sandbox.root, 'publish-automation.yaml');
  writeFileSync(file, `name: Send it\nwhen: { on: by-name }\nask: never\nsteps:\n  - do: teams.publish\n    channel: ${name}\n    file: ${DOC}\n`);
  const saved = await sandbox.run(['automations', 'save', '--file', file], { env });
  assert.equal(saved.status, 0, saved.stderr);
  const on = await sandbox.run(['automations', 'on', 'Send it'], { env });
  assert.equal(on.status, 0, on.stderr);
  fake.graph.length = 0;
  const running = await sandbox.run(['automations', 'run', 'Send it', '--json'], { env });
  assert.notEqual(running.stdout, '', running.stderr);
  const started = (JSON.parse(running.stdout) as { run: { n: number; state: string } }).run;
  assert.equal(started.state, 'waiting', 'the first run to leave this machine asks');
  assert.equal(fake.graph.length, 0);
  const answered = await sandbox.run(['automations', 'answer', String(started.n), 'continue'], { env });
  assert.equal(answered.status, 0, answered.stderr);
  assert.equal(fake.graph[0]?.method, 'POST');
  assert.match(published(), new RegExp(name));
});

test('REQ5: a dry run needs no sign-in and sends nothing', async () => {
  await ok(['logout']);
  const name = await destination();
  const plan = JSON.parse(await ok(['publish', DOC, '--to', name, '--dry-run', '--json'])) as { action: string; message: string; dry_run: boolean };
  assert.equal(plan.action, 'post');
  assert.equal(plan.message, '<h1>Overview</h1><p>First words.</p>');
  assert.equal(fake.graph.length, 0);
  assert.equal(existsSync(path.join(sandbox.root, '.eidos/plugins/teams/published.yaml')) && published().includes(name), false);
});

test('REQ12: a sign-in keeps its token in the owner-only file, and asks for only what was asked', async () => {
  await ok(['logout']);
  fake.forms.length = 0;
  fake.authorizes.length = 0;
  const said = await ok(['login']);
  assert.match(said, /Opening your browser/);
  assert.match(said, /posts a new message/);
  const asked = fake.authorizes[0];
  assert.equal(asked?.['code_challenge_method'], 'S256');
  assert.equal(asked?.['prompt'], 'select_account');
  assert.match(asked?.['redirect_uri'] ?? '', /^http:\/\/localhost:\d+$/);
  assert.equal('client_secret' in (fake.forms[0] ?? {}), false);
  const scope = fake.forms[0]?.['scope'] ?? '';
  assert.match(scope, /ChannelMessage\.Send/);
  assert.doesNotMatch(scope, /ReadWrite/);
  assert.match(scope, /offline_access/);
  const file = credentials();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  // the sign-in names the channels earlier tests left without a team, which may already have turned the token over
  assert.ok([REFRESH, REFRESH_ROTATED].includes((JSON.parse(readFileSync(file, 'utf8')) as { refresh_token: string }).refresh_token));
  fake.forms.length = 0;
  await signIn(true);
  assert.match(fake.forms[0]?.['scope'] ?? '', /ChannelMessage\.ReadWrite/);
  assert.match(await ok(['whoami']), /Ada Test, can edit messages/);
});

test('REQ12: --device signs in with a code for a machine with no browser', async () => {
  await ok(['logout']);
  fake.forms.length = 0;
  fake.pollAnswers.push({ status: 400, body: { error: 'authorization_pending' } });
  const said = await ok(['login', '--device']);
  assert.match(said, /ABCD-EFGH/);
  assert.match(fake.forms[0]?.['scope'] ?? '', /ChannelMessage\.Send/);
  assert.match(await ok(['whoami']), /Ada Test/);
});

test('REQ12: a device code the organization blocks says to sign in with the browser', async () => {
  await ok(['logout']);
  fake.pollAnswers.push({ status: 400, body: { error: 'invalid_grant', error_description: 'AADSTS530035: Access has been blocked by security defaults' } });
  const result = await run(['login', '--device']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /blocks signing in with a code/);
  assert.match(result.stderr, /without --device/);
  assert.equal(existsSync(credentials()), false);
});

test('REQ13: a sign-in the organization refuses says so, with the address for the administrator', async () => {
  await ok(['logout']);
  fake.authorizeAnswers.push({ error: 'consent_required', error_description: 'AADSTS65001: The user or administrator has not consented' });
  const result = await run(['login', '--edit']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /organization has to approve/);
  assert.match(result.stderr, /adminconsent\?client_id=e1c53a47-293c-422b-a75c-4aaddfe910c7/);
  assert.match(result.stderr, /ChannelMessage\.ReadWrite/);
  assert.equal(existsSync(credentials()), false);
});

test('REQ4, REQ5, REQ6: post, nothing on no change, edit in place, and a reply past the threshold', async () => {
  await signIn(true);
  const name = await destination();
  const before = readFileSync(path.join(sandbox.root, DOC), 'utf8');
  const first = JSON.parse(await ok(['publish', DOC, '--to', name, '--json'])) as { outcome: string; message_id: string; url: string };
  assert.equal(first.outcome, 'posted');
  assert.equal(fake.graph[0]?.method, 'POST');
  assert.equal(fake.graph[0]?.path, `/v1.0/teams/11111111-2222-3333-4444-555555555555/channels/${encodeURIComponent('19:abc@thread.tacv2')}/messages`);
  assert.deepEqual(fake.graph[0]?.body, { body: { contentType: 'html', content: '<h1>Overview</h1><p>First words.</p>' } });
  assert.match(published(), new RegExp(first.message_id));
  assert.equal(readFileSync(path.join(sandbox.root, DOC), 'utf8'), before, 'the published file is never written');

  fake.graph.length = 0;
  assert.equal((JSON.parse(await ok(['publish', DOC, '--to', name, '--json'])) as { outcome: string }).outcome, 'unchanged');
  assert.equal(fake.graph.length, 0);

  writeDoc('# Overview\n\nFirst word.\n');
  const small = JSON.parse(await ok(['publish', DOC, '--to', name, '--json'])) as { outcome: string; replied: boolean };
  assert.deepEqual([small.outcome, small.replied], ['edited', false]);
  assert.deepEqual(
    fake.graph.map((request) => request.method),
    ['PATCH'],
  );
  assert.equal(fake.messages.get(first.message_id), '<h1>Overview</h1><p>First word.</p>');

  fake.graph.length = 0;
  writeDoc('# Overview\n\nFirst word.\n\n## New section\n\nMore.\n');
  const dry = JSON.parse(await ok(['publish', DOC, '--to', name, '--dry-run', '--json'])) as { action: string; reply: string[] };
  assert.equal(dry.action, 'edit');
  assert.deepEqual(dry.reply, ['Added: New section']);
  assert.equal(fake.graph.length, 0);
  const big = JSON.parse(await ok(['publish', DOC, '--to', name, '--json'])) as { replied: boolean };
  assert.equal(big.replied, true);
  assert.deepEqual(
    fake.graph.map((request) => request.method),
    ['PATCH', 'POST'],
  );
  assert.match(fake.graph[1]?.path ?? '', new RegExp(`/messages/${first.message_id}/replies$`));
  assert.equal(fake.graph[1]?.body.body.content, '<p><strong>Updated</strong></p><ul><li>Added: New section</li></ul>');
});

test('REQ5: the page shows the update a publish will post, and a person may leave it out', async () => {
  await signIn(true);
  const name = await destination();
  await sandbox.route('POST', 'publish', { body: { file: DOC, destination: name } });
  fake.graph.length = 0;
  writeDoc('# Overview\n\nFirst words.\n\n## Another\n\nText.\n');
  const plan = await sandbox.route<{ action: string; reply: string[] | null }>('POST', 'plan', { body: { file: DOC, destination: name } });
  assert.equal(plan.action, 'edit');
  assert.deepEqual(plan.reply, ['Added: Another']);
  assert.equal(fake.graph.length, 0);
  const left = await sandbox.route<{ replied: boolean }>('POST', 'publish', { body: { file: DOC, destination: name, no_reply: true } });
  assert.equal(left.replied, false);
  assert.deepEqual(
    fake.graph.map((request) => request.method),
    ['PATCH'],
  );
});

test('REQ6: a small edit offers its update and posts it only when a person chooses to', async () => {
  await signIn(true);
  const name = await destination();
  await sandbox.route('POST', 'publish', { body: { file: DOC, destination: name } });
  fake.graph.length = 0;
  writeDoc('# Overview\n\nFirst word.\n');
  const plan = await sandbox.route<{ reply: string[] | null; reply_offered?: string[] }>('POST', 'plan', { body: { file: DOC, destination: name } });
  assert.equal(plan.reply, null);
  assert.deepEqual(plan.reply_offered, ['Changed: Overview']);
  const chosen = await sandbox.route<{ replied: boolean }>('POST', 'publish', { body: { file: DOC, destination: name, post_reply: true } });
  assert.equal(chosen.replied, true);
  assert.deepEqual(
    fake.graph.map((request) => request.method),
    ['PATCH', 'POST'],
  );
  fake.graph.length = 0;
  writeDoc('# Overview\n\nFirst words.\n');
  assert.equal((await sandbox.route<{ replied: boolean }>('POST', 'publish', { body: { file: DOC, destination: name } })).replied, false);
  assert.deepEqual(
    fake.graph.map((request) => request.method),
    ['PATCH'],
  );
});

test('REQ6: turning replies off for the project offers no update', async () => {
  await signIn(true);
  const name = await destination();
  await sandbox.route('POST', 'publish', { body: { file: DOC, destination: name } });
  await sandbox.route('POST', 'options', { body: { name: 'reply', value: false } });
  writeDoc('# Overview\n\nFirst word.\n');
  const plan = await sandbox.route<{ reply: string[] | null; reply_offered?: string[] }>('POST', 'plan', { body: { file: DOC, destination: name } });
  await sandbox.route('POST', 'options', { body: { name: 'reply', value: true } });
  assert.equal(plan.reply, null);
  assert.equal(plan.reply_offered, undefined);
});

test('REQ5: --no-reply edits quietly, and --force edits an unchanged file', async () => {
  await signIn(true);
  const name = await destination();
  await ok(['publish', DOC, '--to', name]);
  fake.graph.length = 0;
  writeDoc('# Overview\n\nFirst words.\n\n## Another\n\nText.\n');
  await ok(['publish', DOC, '--to', name, '--no-reply']);
  assert.deepEqual(
    fake.graph.map((request) => request.method),
    ['PATCH'],
  );
  fake.graph.length = 0;
  assert.equal((JSON.parse(await ok(['publish', DOC, '--to', name, '--force', '--json'])) as { outcome: string; replied: boolean }).replied, false);
  assert.deepEqual(
    fake.graph.map((request) => request.method),
    ['PATCH'],
  );
});

test('REQ5: signed in without editing, a change posts a new message in place of the old, and says why', async () => {
  await signIn(false);
  const name = await destination();
  const first = JSON.parse(await ok(['publish', DOC, '--to', name, '--json'])) as { message_id: string };
  fake.graph.length = 0;
  writeDoc('# Overview\n\nOther words entirely.\n');
  const dry = JSON.parse(await ok(['publish', DOC, '--to', name, '--dry-run', '--json'])) as { action: string; reason: string };
  assert.equal(dry.action, 'repost');
  assert.match(dry.reason, /cannot edit/);
  const again = JSON.parse(await ok(['publish', DOC, '--to', name, '--json'])) as { outcome: string; message_id: string; replied: boolean };
  assert.equal(again.outcome, 'reposted');
  assert.notEqual(again.message_id, first.message_id);
  assert.deepEqual(
    fake.graph.map((request) => request.method),
    ['POST'],
  );
  assert.match(published(), new RegExp(again.message_id));
  assert.equal(new RegExp(`message_id: ${first.message_id}\\n`).test(published()), false);
});

test('REQ8: a deleted message is replaced and recorded', async () => {
  await signIn(true);
  const name = await destination();
  await ok(['publish', DOC, '--to', name]);
  writeDoc('# Overview\n\nChanged.\n');
  fake.failNext.push({ status: 404 });
  const done = JSON.parse(await ok(['publish', DOC, '--to', name, '--json'])) as { outcome: string; message_id: string };
  assert.equal(done.outcome, 'replaced');
  assert.match(published(), new RegExp(`message_id: ${done.message_id}\\n`));
});

test("REQ5: another person's message is warned about, and a second message goes only when confirmed", async () => {
  await signIn(true);
  const name = await destination();
  await ok(['publish', DOC, '--to', name]);
  const file = path.join(sandbox.root, '.eidos/plugins/teams/published.yaml');
  const theirs = readFileSync(file, 'utf8').replace(new RegExp(`(${name}:[\\s\\S]*?by: ).*`), '$1janelle');
  writeFileSync(file, theirs);
  fake.graph.length = 0;

  assert.equal((JSON.parse(await ok(['publish', DOC, '--to', name, '--dry-run', '--json'])) as { action: string }).action, 'none', 'an unchanged file has nothing to warn about');
  writeDoc('# Overview\n\nSomeone else changed this.\n');
  for (const edit of [true, false]) {
    await signIn(edit);
    const plan = JSON.parse(await ok(['publish', DOC, '--to', name, '--dry-run', '--json'])) as { action: string; reason: string; posted_by_other: string };
    assert.equal(plan.action, 'repost');
    assert.equal(plan.posted_by_other, 'janelle');
    assert.match(plan.reason, /janelle posted this message/);
    assert.match(await ok(['publish', DOC, '--to', name, '--dry-run']), /asks you to confirm/);
    const unconfirmed = await run(['publish', DOC, '--to', name]);
    assert.equal(unconfirmed.status, 1);
    assert.match(unconfirmed.stderr, /--take-over/);
    await assert.rejects(sandbox.route('POST', 'publish', { body: { file: DOC, destination: name } }), /--take-over/);
  }
  assert.equal(fake.graph.length, 0, 'nothing reached Teams without the confirmation');
  assert.equal(readFileSync(file, 'utf8'), theirs, 'the record is untouched');

  const taken = JSON.parse(await ok(['publish', DOC, '--to', name, '--json', '--take-over'])) as { outcome: string };
  assert.equal(taken.outcome, 'reposted');
  assert.deepEqual(
    fake.graph.map((request) => request.method),
    ['POST'],
  );
  assert.doesNotMatch(readFileSync(file, 'utf8'), new RegExp(`${name}:[\\s\\S]*?by: janelle`));
  writeDoc('# Overview\n\nFirst words.\n');
});

test('REQ8, REQ21: a 403 and a 500 post nothing and record nothing, and say who and why', async () => {
  await signIn(true);
  const name = await destination();
  await ok(['publish', DOC, '--to', name]);
  const held = published();
  writeDoc('# Overview\n\nChanged.\n');
  for (const status of [403, 500]) {
    fake.graph.length = 0;
    fake.failNext.push({ status, message: 'no way' });
    const result = await run(['publish', DOC, '--to', name]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`${name}: ${DOC}: Teams answered ${status}: no way`));
    assert.deepEqual(
      fake.graph.map((request) => request.method),
      ['PATCH'],
    );
    assert.equal(published(), held);
  }
});

test('REQ21: a 429 waits as Retry-After says and tries again, then fails without a duplicate', async () => {
  await signIn(true);
  const name = await destination();
  fake.failNext.push({ status: 429, retryAfter: '1' });
  await ok(['publish', DOC, '--to', name]);
  assert.deepEqual(
    fake.graph.map((request) => request.method),
    ['POST', 'POST'],
  );
  fake.graph.length = 0;
  writeDoc('# Overview\n\nChanged.\n');
  for (let i = 0; i < 5; i += 1) fake.failNext.push({ status: 429, retryAfter: '1' });
  const result = await run(['publish', DOC, '--to', name]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /429/);
  assert.equal(
    fake.graph.every((request) => request.method === 'PATCH'),
    true,
  );
});

test('a reply that fails leaves the edit recorded, so the next publish sends nothing twice', async () => {
  await signIn(true);
  const name = await destination();
  await ok(['publish', DOC, '--to', name]);
  writeDoc('# Overview\n\nFirst words.\n\n## Added\n\nText.\n');
  fake.graph.length = 0;
  fake.failReplies = 1;
  const result = await run(['publish', DOC, '--to', name]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Edited/);
  assert.match(result.stdout, /reply did not send/);
  fake.graph.length = 0;
  assert.equal((JSON.parse(await ok(['publish', DOC, '--to', name, '--json'])) as { outcome: string }).outcome, 'unchanged');
  assert.equal(fake.graph.length, 0);
});

test('REQ19: a message over the limit is refused before anything is sent, with its size and the limit', async () => {
  await signIn(true);
  const name = await destination();
  writeDoc(`# Overview\n\n${'word '.repeat(6000)}\n`);
  fake.graph.length = 0;
  const dry = await run(['publish', DOC, '--to', name, '--dry-run']);
  assert.equal(dry.status, 1);
  assert.match(dry.stdout, /Refused/);
  const result = await run(['publish', DOC, '--to', name]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /30,0\d\d bytes and Teams allows 28,000/);
  assert.equal(fake.graph.length, 0);
});

test('REQ2: a destination moved to another channel takes a new message', async () => {
  await signIn(true);
  const name = await destination();
  await ok(['publish', DOC, '--to', name]);
  await ok(['disconnect', name]);
  await ok(['connect', name, '--channel', OTHER]);
  const plan = JSON.parse(await ok(['publish', DOC, '--to', name, '--dry-run', '--json'])) as { action: string };
  assert.equal(plan.action, 'post');
});

test('REQ9: status reads the root alone', async () => {
  await signIn(true);
  const name = await destination();
  await ok(['publish', DOC, '--to', name]);
  fake.graph.length = 0;
  fake.forms.length = 0;
  const row = (rows: Array<{ destination: string; state: string }>) => rows.find((held) => held.destination === name)?.state;
  assert.equal(row(JSON.parse(await ok(['status', '--json'])) as never), 'current');
  writeDoc('# Overview\n\nChanged.\n');
  assert.equal(row(JSON.parse(await ok(['status', name, '--json'])) as never), 'changed');
  assert.equal(fake.graph.length + fake.forms.length, 0);
});

test('REQ4: a blueprint publishes by its id, its file is never written, and its record follows eidos reid', async () => {
  await signIn(true);
  const name = await destination();
  const added = await sandbox.run(['configure:collection', 'add', 'Specs', '--unit', 'spec', '--yes'], { env });
  assert.equal(added.status, 0, added.stderr);
  const made = await sandbox.run(['new', 'specs', 'A Spec', '--json'], { env });
  assert.equal(made.status, 0, made.stderr);
  const listed = JSON.parse((await sandbox.run(['list', '--json'], { env })).stdout) as Array<{ id: string; path: string }>;
  const blueprint = listed[0]!;
  const file = path.resolve(sandbox.root, blueprint.path);
  const before = readFileSync(file, 'utf8');
  const done = JSON.parse(await ok(['publish', blueprint.id, '--to', name, '--json'])) as { file: string; outcome: string };
  assert.deepEqual([done.file, done.outcome], [blueprint.id, 'posted']);
  assert.match(fake.graph.at(-1)?.body.body.content ?? '', /^<h1>A Spec<\/h1>/);
  assert.doesNotMatch(fake.graph.at(-1)?.body.body.content ?? '', /B-|variant:/);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.match(published(), new RegExp(`${blueprint.id}:`));
  const moved = await sandbox.run(['reid', `@${blueprint.id}`, '--yes'], { env });
  assert.equal(moved.status, 0, moved.stderr + moved.stdout);
  const renewed = (JSON.parse((await sandbox.run(['list', '--json'], { env })).stdout) as Array<{ id: string }>)[0]!.id;
  assert.notEqual(renewed, blueprint.id);
  assert.doesNotMatch(published(), new RegExp(`${blueprint.id}:`));
  assert.match(published(), new RegExp(`${renewed}:`));
  fake.graph.length = 0;
  assert.equal((JSON.parse(await ok(['publish', renewed, '--to', name, '--json'])) as { outcome: string }).outcome, 'unchanged');
  assert.equal(fake.graph.length, 0);
});

test('REQ3: only a blueprint or a top-level doc publishes', async () => {
  const name = await destination();
  const result = await run(['publish', 'README.md', '--to', name, '--dry-run']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a blueprint or a top-level doc/);
});

test('REQ20: no token reaches output, the settings, or the root, and a rotated refresh token is kept', async () => {
  await signIn(true);
  const name = await destination();
  const output = [await ok(['publish', DOC, '--to', name, '--json']), await ok(['whoami', '--json']), await ok(['status', '--json'])].join('');
  const held = JSON.parse(readFileSync(credentials(), 'utf8')) as { refresh_token: string };
  assert.equal(held.refresh_token, REFRESH_ROTATED);
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
  const root = walk(sandbox.root)
    .map((file) => readFileSync(file, 'utf8'))
    .join('');
  for (const secret of [ACCESS, REFRESH, REFRESH_ROTATED]) {
    assert.equal(output.includes(secret), false);
    assert.equal(root.includes(secret), false);
  }
});

test('the page publishes through the same code, and a route never answers a token', async () => {
  await signIn(true);
  const name = await destination();
  const state = await sandbox.route<{ destinations: Array<{ name: string }>; account: { can_edit: boolean } }>('GET', 'state');
  assert.equal(state.account.can_edit, true);
  assert.equal(
    state.destinations.some((held) => held.name === name),
    true,
  );
  const plan = await sandbox.route<{ action: string }>('POST', 'plan', { body: { file: DOC, destination: name } });
  assert.equal(plan.action, 'post');
  await sandbox.route('POST', 'publish', { body: { file: DOC, destination: name } });
  const standing = await sandbox.route<{ rows: Array<{ destination: string; state: string; url: string | null }> }>('GET', 'standing', { query: { file: DOC } });
  const row = standing.rows.find((held) => held.destination === name);
  assert.equal(row?.state, 'current');
  assert.match(row?.url ?? '', /teams\.microsoft\.com/);
  assert.equal(JSON.stringify([state, plan, standing]).includes('fake-'), false);
});

test('the page starts a sign-in with the address alone in the answer, and a refusal is shown whole', async () => {
  const start = await sandbox.route<Record<string, unknown>>('POST', 'login/start', { body: { edit: true } });
  assert.match(String(start['address']), /\/oauth2\/v2\.0\/authorize\?/);
  assert.equal('code_verifier' in start, false);
  assert.equal((await sandbox.route<{ state: string }>('POST', 'login/poll')).state, 'pending');
  fake.authorizeAnswers.push({ error: 'access_denied', error_description: 'AADSTS65004: User declined to consent' });
  await fetch(String(start['address']));
  const poll = await sandbox.route<{ state: string; address: string }>('POST', 'login/poll');
  assert.equal(poll.state, 'refused');
  assert.match(poll.address, /adminconsent/);
});

// ---- what a message leaves out ------------------------------------------------------------

const MEETING_TEMPLATE = '<!-- How to use this template. -->\n# {{title}}\n\n## Agenda\n\n_What the meeting covers._\n\n-\n\n## Recap\n\n_What happened._\n\n-\n';
const content = (): string => fake.graph.filter((request) => !request.path.endsWith('/replies')).at(-1)?.body.body.content ?? '';

test('a meeting whose sections still hold only its template text is refused, and a section a person fills in is sent', async () => {
  await signIn(true);
  const name = await destination();
  for (const args of [
    ['configure:collection', 'add', 'Meetings', '--unit', 'meeting', '--yes'],
    ['configure:variant', 'add', 'meetings', 'standard', '--yes'],
    ['configure:variant', 'set-default', 'meetings', 'standard', '--yes'],
  ]) {
    const result = await sandbox.run(args, { env });
    assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr}${result.stdout}`);
  }
  const templates = path.join(sandbox.root, '.eidos/templates');
  const template = readdirSync(templates).find((file) => /standard/.test(file));
  assert.ok(template, readdirSync(templates).join(', '));
  writeFileSync(path.join(templates, template), MEETING_TEMPLATE);
  const made = await sandbox.run(['new', 'meetings', 'Standup', '--json'], { env });
  assert.equal(made.status, 0, made.stderr);
  const meeting = (JSON.parse((await sandbox.run(['list', '--json'], { env })).stdout) as Array<{ id: string; path: string; title?: string }>).find((held) => /standup/i.test(held.path))!;
  const file = path.resolve(sandbox.root, meeting.path);
  const untouched = readFileSync(file, 'utf8');
  assert.match(untouched, /## Agenda\n\n-\n\n## Recap\n\n-\n/, 'the meeting starts as its template has it');

  // untouched: nothing to send, said plainly, and nothing reaches Teams
  const refused = await run(['publish', meeting.id, '--to', name, '--dry-run', '--json']);
  assert.equal(refused.status, 1);
  const plan = JSON.parse(refused.stdout) as { action: string; reason: string; skipped: string[] };
  assert.equal(plan.action, 'refused');
  assert.match(plan.reason, /only its template's text/);
  assert.deepEqual(plan.skipped, ['Agenda', 'Recap']);
  fake.graph.length = 0;
  assert.equal((await run(['publish', meeting.id, '--to', name])).status, 1);
  assert.equal(fake.graph.length, 0);

  // one section changed: that one is sent, the other left out
  writeFileSync(file, untouched.replace('## Agenda\n\n-\n', '## Agenda\n\n- Plan the release\n'));
  assert.match(await ok(['publish', meeting.id, '--to', name, '--dry-run']), /Left out, still as the template has them or empty: Recap\./);
  await ok(['publish', meeting.id, '--to', name]);
  assert.match(content(), /<h2>Agenda<\/h2><ul><li>Plan the release<\/li><\/ul>/);
  assert.doesNotMatch(content(), /Recap/);
  const page = await sandbox.route<{ action: string }>('POST', 'plan', { body: { file: meeting.id, destination: name } });
  assert.equal(page.action, 'none', 'the page and the command agree on what was sent');

  // filled in later: the section joins the message, and the reply says so
  fake.graph.length = 0;
  writeFileSync(file, untouched.replace('## Agenda\n\n-\n', '## Agenda\n\n- Plan the release\n').replace('## Recap\n\n-\n', '## Recap\n\n- Shipped 0.4\n'));
  const edited = JSON.parse(await ok(['publish', meeting.id, '--to', name, '--json'])) as { outcome: string; replied: boolean };
  assert.deepEqual([edited.outcome, edited.replied], ['edited', true]);
  assert.match(content(), /<h2>Recap<\/h2><ul><li>Shipped 0\.4<\/li><\/ul>/);
  assert.match(fake.graph.find((request) => request.path.endsWith('/replies'))?.body.body.content ?? '', /Recap/);

  // emptied back to the template: refused, and its rows still read
  writeFileSync(file, untouched);
  assert.equal((JSON.parse((await run(['publish', meeting.id, '--to', name, '--dry-run', '--json'])).stdout) as { action: string }).action, 'refused');
  const rows = JSON.parse(await ok(['status', name, '--json'])) as Array<{ file: string; state: string }>;
  assert.equal(rows.find((row) => row.file === meeting.id)?.state, 'changed');
  const standing = await sandbox.route<{ rows: Array<{ destination: string; state: string }> }>('GET', 'standing', { query: { file: meeting.id } });
  assert.equal(standing.rows.find((row) => row.destination === name)?.state, 'changed');
});

test('a top-level doc with no template leaves out an empty section, and one with only empty sections is refused', async () => {
  await signIn(true);
  const name = await destination();
  writeDoc('# Overview\n\nFirst words.\n\n## Later\n\n- \n- [ ]\n');
  await ok(['publish', DOC, '--to', name]);
  assert.equal(content(), '<h1>Overview</h1><p>First words.</p>');
  writeDoc('# Overview\n\n## Later\n\n<!-- to fill in -->\n');
  const plan = JSON.parse((await run(['publish', DOC, '--to', name, '--dry-run', '--json'])).stdout) as { action: string };
  assert.equal(plan.action, 'refused');
});

// ---- a sign-in made by an older version ---------------------------------------------------

const stored = (): { scopes: string[]; refresh_token: string } => JSON.parse(readFileSync(credentials(), 'utf8')) as { scopes: string[]; refresh_token: string };
const strip = (...scopes: string[]): void => {
  const held = stored();
  writeFileSync(credentials(), JSON.stringify({ ...held, scopes: held.scopes.filter((scope) => !scopes.includes(scope)) }));
};
const until = async (done: () => Promise<boolean> | boolean): Promise<void> => {
  for (let tries = 0; tries < 100 && !(await done()); tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
};

test('an older sign-in gains what it lacks, once, at its own level, and team names fill in', async () => {
  await signIn(false);
  strip('Team.ReadBasic.All', 'User.ReadBasic.All');
  // added while Microsoft would not extend it: the channel has no team yet
  fake.refuseScopes.push('Team.ReadBasic.All');
  const link = 'https://teams.microsoft.com/l/channel/19%3Aupgrade%40thread.tacv2/General?groupId=11111111-2222-3333-4444-555555555555';
  await ok(['connect', 'upgrade-me', '--channel', link]);
  fake.refuseScopes.length = 0;
  assert.equal(stored().scopes.includes('Team.ReadBasic.All'), false);

  const team = async (): Promise<string | undefined> => (await sandbox.route<{ destinations: Array<{ name: string; team_name?: string }> }>('GET', 'state')).destinations.find((held) => held.name === 'upgrade-me')?.team_name;
  await team();
  await until(async () => (await team()) === 'Engineering');
  assert.equal(await team(), 'Engineering');
  const now = stored();
  assert.ok(now.scopes.includes('Team.ReadBasic.All') && now.scopes.includes('User.ReadBasic.All'), now.scopes.join(' '));
  assert.equal(now.scopes.includes('ChannelMessage.ReadWrite'), false, 'a plain sign-in stays plain');
  assert.equal(now.refresh_token, REFRESH_ROTATED);
  const account = (await sandbox.route<{ account: { can_name_teams: boolean; can_mention: boolean } }>('GET', 'state')).account;
  assert.deepEqual([account.can_name_teams, account.can_mention], [true, true]);
  await ok(['disconnect', 'upgrade-me']);
});

test('an editing sign-in asks for the editing level, and a refusal leaves it working as it was', async () => {
  await signIn(true);
  const name = await destination();
  strip('TeamworkTag.Read');
  fake.refuseScopes.push('TeamworkTag.Read');
  const before = fake.forms.length;
  type Search = { mentions: Array<{ kind: string; name: string }>; tags: string };
  const found = await sandbox.route<Search>('POST', 'mentions', { body: { destination: name, query: 'janelle' } });
  assert.deepEqual([found.mentions.map((held) => held.name), found.tags], [['Janelle Reyes'], 'unavailable']);
  const upgrade = fake.forms.slice(before).filter((form) => form['grant_type'] === 'refresh_token' && (form['scope'] ?? '').includes('TeamworkTag.Read'));
  assert.equal(upgrade.length, 1);
  assert.match(upgrade[0]!['scope'] ?? '', /ChannelMessage\.ReadWrite/, 'editing stays editing');
  assert.equal(stored().scopes.includes('TeamworkTag.Read'), false);
  const account = (await sandbox.route<{ account: { can_edit: boolean; can_mention_tags: boolean } }>('GET', 'state')).account;
  assert.deepEqual([account.can_edit, account.can_mention_tags], [true, false]);
  await sandbox.route('POST', 'mentions', { body: { destination: name, query: 'janelle' } });
  assert.equal(fake.forms.slice(before).filter((form) => form['grant_type'] === 'refresh_token' && (form['scope'] ?? '').includes('TeamworkTag.Read')).length, 1, 'one try per sign-in');
  await ok(['publish', DOC, '--to', name]);
  const tagless = await run(['publish', DOC, '--to', name, '--mention', 'Project Managers', '--dry-run']);
  assert.equal(tagless.status, 1);
  assert.match(tagless.stderr, /this sign-in cannot search tags/);

  // granted instead: the tags come
  fake.refuseScopes.length = 0;
  await signIn(true);
  strip('TeamworkTag.Read');
  const granted = await sandbox.route<Search>('POST', 'mentions', { body: { destination: name, query: 'project' } });
  assert.deepEqual([granted.mentions.map((held) => held.name), granted.tags], [['Project Managers'], 'ok']);
  assert.ok(stored().scopes.includes('TeamworkTag.Read'));

  // a sign-in that cannot mention says to update it at its level
  strip('User.ReadBasic.All');
  fake.refuseScopes.push('User.ReadBasic.All');
  const refusedPeople = await run(['publish', DOC, '--to', name, '--mention', 'Janelle Reyes', '--dry-run']);
  assert.match(refusedPeople.stderr, /Your sign-in cannot mention people\. Run `eidos teams login --edit` to update your sign-in\./);
});

test('tags that cannot be read leave the people found, and say so', async () => {
  await signIn(true);
  const name = await destination();
  fake.failTags = 1;
  const found = await sandbox.route<{ mentions: Array<{ name: string }>; tags: string; tags_error?: string }>('POST', 'mentions', { body: { destination: name, query: 'janelle' } });
  assert.deepEqual(found.mentions.map((held) => held.name), ['Janelle Reyes']);
  assert.equal(found.tags, 'failed');
  assert.match(found.tags_error ?? '', /403/);
  fake.failTags = 5;
  const result = await run(['publish', DOC, '--to', name, '--mention', 'Project Managers', '--dry-run']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Nobody called Project Managers can be mentioned here, and the team's tags could not be read \(Teams answered 403/);
});

// ---- the sidebar ---------------------------------------------------------------------------

interface SidebarRow {
  destination: string;
  state: string;
  at: string | null;
  by: string | null;
  posted_at: string | null;
  posted_by: string | null;
  replies: number | null;
  mentions: Array<{ name: string }>;
  shared: string[];
  posted_by_other: string | null;
  since: { added: string[]; edited: string[]; removed: string[] } | null;
  sent_text: string | null;
  sections: string[];
  skipped: Array<{ heading: string; reason: string }>;
}
const publishedPath = (): string => path.join(sandbox.root, '.eidos/plugins/teams/published.yaml');
const editRecord = (key: string, name: string, edit: (sent: Record<string, unknown>) => Record<string, unknown>): void => {
  const held = parseYaml(readFileSync(publishedPath(), 'utf8')) as { files: Record<string, Record<string, Record<string, unknown>>> };
  held.files[key]![name] = edit(held.files[key]![name]!);
  writeFileSync(publishedPath(), stringifyYaml(held));
};

test('the sidebar reads each channel from the root alone: its history, replies, what changed, and what is left out', async () => {
  await signIn(true);
  const name = await destination();
  const row = async (): Promise<SidebarRow> => (await sandbox.route<{ rows: SidebarRow[] }>('GET', 'standing', { query: { file: DOC } })).rows.find((held) => held.destination === name)!;
  writeDoc('---\nstatus: Draft\n---\n# Overview\n\nFirst words.\n\n## Plan\n\n- One\n\n## Later\n\n-\n');

  // not published: what a first post would send
  let now = await row();
  assert.deepEqual([now.state, now.sections, now.skipped, now.sent_text, now.posted_at], ['unpublished', ['Plan'], [{ heading: 'Later', reason: 'empty' }], null, null]);

  // a new message starts its history
  await ok(['publish', DOC, '--to', name, '--property', 'status']);
  now = await row();
  assert.equal(now.state, 'current');
  assert.equal(now.posted_at, now.at);
  assert.equal(now.posted_by, now.by);
  assert.equal(now.replies, 0);
  assert.deepEqual(now.shared, ['Status']);
  assert.equal(now.sent_text, '# Overview\nStatus: Draft\nFirst words.\n## Plan\n- One');

  // changed: said as the reply will say it, and the message shown is still the one sent
  writeDoc(`---\nstatus: Draft\n---\n# Overview\n\nFirst words.\n\n## Plan\n\n- One\n- Two\n\n## Notes\n\n${'x'.repeat(200)}\n`);
  now = await row();
  assert.equal(now.state, 'changed');
  assert.deepEqual(now.since, { added: ['Notes', 'Plan: Two'], edited: [], removed: [] });
  assert.match(now.sent_text ?? '', /- One$/);

  // an edit carries the history, and a reply counts
  const posted = now.posted_at;
  assert.equal((JSON.parse(await ok(['publish', DOC, '--to', name, '--json'])) as { replied: boolean }).replied, true);
  now = await row();
  assert.deepEqual([now.posted_at, now.replies, now.since], [posted, 1, null]);
  assert.notEqual(now.at, now.posted_at);

  // a message gone from Teams is replaced, and the new one starts over
  writeDoc(`---\nstatus: Draft\n---\n# Overview\n\nFirst words.\n\n## Plan\n\n- One\n- Two\n- Three\n`);
  fake.failNext.push({ status: 404 });
  assert.equal((JSON.parse(await ok(['publish', DOC, '--to', name, '--json'])) as { outcome: string }).outcome, 'replaced');
  now = await row();
  assert.equal(now.replies, 0);
  assert.notEqual(now.posted_at, posted);

  // a record an older version wrote knows only its latest publish, and stays unknown through an edit
  editRecord(DOC, name, ({ posted_at: _at, posted_by: _by, replies: _replies, ...rest }) => rest);
  now = await row();
  assert.deepEqual([now.posted_at, now.posted_by, now.replies, now.state], [null, null, null, 'current']);
  assert.ok(now.at);
  writeDoc(`---\nstatus: Draft\n---\n# Overview\n\nFirst words.\n\n## Plan\n\n- One\n\n## Gone\n\n${'y'.repeat(200)}\n`);
  await ok(['publish', DOC, '--to', name]);
  now = await row();
  assert.deepEqual([now.posted_at, now.replies], [null, null]);

  // someone else's message: named, and a change takes a second message
  editRecord(DOC, name, (sent) => ({ ...sent, by: 'Maya Ortiz' }));
  writeDoc('---\nstatus: Draft\n---\n# Overview\n\nOther words.\n');
  now = await row();
  assert.equal(now.posted_by_other, 'Maya Ortiz');
});
