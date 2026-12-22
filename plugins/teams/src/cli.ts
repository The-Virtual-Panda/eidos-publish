// The Teams plugin's CLI entry: the core's commands and API over Microsoft Graph,
// and the sign-in, in the browser or with a device code. Built as a CommonJS bundle whose one import from the
// CLI is `eidosmd/plugin`.
import { randomUUID } from 'node:crypto';
import type { CliEntry, Host } from 'eidosmd/plugin';
import { action, automationSteps, print, publishApi, registerPublish, type PublishApi } from '../../../packages/core/src/commands.ts';
import { credentials } from '../../../packages/core/src/credentials.ts';
import { ProviderError } from '../../../packages/core/src/errors.ts';
import { destinations, type Account, type Provider } from '../../../packages/core/src/publish.ts';
import { teamsHtml, teamsReply } from './html.ts';
import {
  canEdit,
  canMention,
  canMentionTags,
  canNameTeams,
  DEFAULT_CLIENT_ID,
  graph,
  missingPermissions,
  openInBrowser,
  permissionsFor,
  pollDeviceCode,
  readChannelLink,
  refresh,
  startBrowserSignIn,
  startDeviceCode,
  TEAMS_LIMIT_BYTES,
  type Channel,
  type Graph,
  type Poll,
  type Sign,
  type Tokens,
} from './microsoft.ts';

interface TeamsSignIn {
  refresh_token: string;
  // the permissions Microsoft granted, by their short names
  scopes: string[];
  name: string;
  username: string;
  tenant: string;
  client_id: string;
  // which sign-in this is, so one made again gets its own try at what it lacks; absent on one made before 0.4.4
  id?: string;
}

export type LoginStart = { address: string; interval: number; expires_in: number } | { user_code: string; verification_uri: string; interval: number; expires_in: number };

export type LoginPoll = { state: 'pending' | 'slower' } | { state: 'done'; account: Account };

export interface TeamsApi extends PublishApi {
  loginStart(edit: boolean, device?: boolean): Promise<LoginStart>;
  loginPoll(): Promise<LoginPoll>;
}

const entry: CliEntry = {
  register(host: Host) {
    const held = credentials<TeamsSignIn>('teams');
    const accountOf = (signIn: TeamsSignIn): Account => {
      const editing = canEdit(signIn.scopes);
      return {
        name: signIn.name || signIn.username,
        detail: editing ? 'can edit messages' : 'posts and replies only',
        can_edit: editing,
        can_mention: canMention(signIn.scopes),
        can_name_teams: canNameTeams(signIn.scopes),
        can_mention_tags: canMentionTags(signIn.scopes),
      };
    };
    const signFor = (permissions: string[]): Sign => {
      const known = destinations(host).find((destination) => destination['tenant'])?.['tenant'] as string | undefined;
      return { clientId: DEFAULT_CLIENT_ID, tenant: 'organizations', permissions, ...(known ? { consentTenant: known } : {}) };
    };
    // signing in again at the same level, never signing out first: a plain sign-in asks for less than an editing one
    const updateHint = (signIn: TeamsSignIn | null): string => `Run \`eidos teams login${signIn && canEdit(signIn.scopes) ? ' --edit' : ''}\` to update your sign-in.`;

    // One refresh at a time, since Microsoft may rotate the refresh token each one uses.
    let queue: Promise<unknown> = Promise.resolve();
    const serially = <T>(work: () => Promise<T>): Promise<T> => {
      const run = queue.then(work, work);
      queue = run.catch(() => undefined);
      return run;
    };
    // the sign-ins that have had their one try at what they lack, in this process
    const tried = new Set<string>();
    const whose = (signIn: TeamsSignIn): string => signIn.id ?? `${signIn.tenant}|${signIn.username}|${signIn.client_id}`;
    const stillHeld = (signIn: TeamsSignIn): TeamsSignIn | null => {
      const now = held.get();
      return now !== null && now.refresh_token === signIn.refresh_token ? now : null;
    };
    // A fresh access token for the sign-in kept now. One made by an older version, which lacks a permission of its own
    // level, first asks once for the whole of that level: Microsoft grants it where the person or their administrator
    // already consented, and a refusal leaves the sign-in working as it was. A sign-out or a sign-in made while the
    // request was out wins: nothing is written over it.
    const fresh = (): Promise<{ tokens: Tokens; signIn: TeamsSignIn }> =>
      serially(async () => {
        let signIn = held.get();
        if (!signIn) throw new ProviderError('You are not signed in to Teams. Run `eidos teams login`.', null);
        if (missingPermissions(signIn.scopes).length > 0 && !tried.has(whose(signIn))) {
          tried.add(whose(signIn));
          const upgraded = await refresh(signFor(permissionsFor(canEdit(signIn.scopes))), signIn.refresh_token).catch(() => null);
          const now = upgraded ? stillHeld(signIn) : null;
          if (upgraded && now) {
            const next = { ...now, refresh_token: upgraded.refresh_token, scopes: upgraded.scopes.length > 0 ? upgraded.scopes : now.scopes };
            held.set(next);
            if (next.scopes.join(' ') !== now.scopes.join(' ')) host.emit('changed', {});
            return { tokens: upgraded, signIn: next };
          }
          // signed out or in again meanwhile: what is kept now is the one to refresh
          signIn = held.get();
          if (!signIn) throw new ProviderError('You are not signed in to Teams. Run `eidos teams login`.', null);
        }
        const tokens = await refresh(signFor(signIn.scopes), signIn.refresh_token);
        const now = stillHeld(signIn);
        if (now && tokens.refresh_token !== signIn.refresh_token) held.set({ ...now, refresh_token: tokens.refresh_token });
        return { tokens, signIn: now ?? signIn };
      });
    // whether a permission this sign-in lacks could still come from its one try
    const mayGain = (signIn: TeamsSignIn): boolean => !tried.has(whose(signIn));

    const provider: Provider = {
      command: 'teams',
      service: 'Teams',
      limit: TEAMS_LIMIT_BYTES,
      limitUnit: 'bytes',
      render: teamsHtml,
      renderReply: teamsReply,
      readChannel: (link) => {
        const read = readChannelLink(link);
        return { channel_name: read.channel_name, key: `${read.team}/${read.channel}`, team: read.team, channel: read.channel, tenant: read.tenant };
      },
      channelHelp: "the channel's link from Teams (Get link to channel)",
      teamNames: async (channels) => {
        const kept = held.get();
        if (!kept || (!canNameTeams(kept.scopes) && !mayGain(kept))) return null;
        let client: Graph;
        try {
          const { tokens, signIn } = await fresh();
          if (!canNameTeams(signIn.scopes)) return null;
          client = graph(tokens.access_token);
        } catch {
          return null;
        }
        const teams = new Map<string, string>();
        const names: Record<string, string> = {};
        for (const channel of channels) {
          const team = String(channel['team']);
          // a team this person cannot read is left unnamed: the channel still works
          if (!teams.has(team)) teams.set(team, await client.teamName(team).catch(() => ''));
          if (teams.get(team)) names[String(channel['key'])] = teams.get(team) as string;
        }
        return names;
      },
      teamNameHelp: () => {
        const signIn = held.get();
        if (!signIn) return 'Sign in with `eidos teams login` to show which team it is in.';
        return canNameTeams(signIn.scopes) ? '' : `Your sign-in cannot read team names. ${updateHint(signIn)}`;
      },
      account: () => {
        const signIn = held.get();
        return signIn ? accountOf(signIn) : null;
      },
      cannotEdit: 'Your sign-in cannot edit messages, so this posts a new one and the old one stays. Run `eidos teams login --edit` to edit in place; your administrator must approve it.',
      signIn: 'Sign in with `eidos teams login --edit` to send it.',
      postsAsPerson: true,
      sender: async () => {
        const client = graph((await fresh()).tokens.access_token);
        const channel = (destination: { [field: string]: unknown }): Channel => ({ team: String(destination['team']), channel: String(destination['channel']) });
        return {
          post: (destination, message, mentions) => client.post(channel(destination), message, mentions),
          edit: (destination, id, message, mentions) => client.edit(channel(destination), id, message, mentions),
          reply: (destination, id, message) => client.reply(channel(destination), id, message),
        };
      },
      searchMentions: async (destination, query) => {
        const kept = held.get();
        if (!kept) throw new ProviderError('You are not signed in to Teams. Run `eidos teams login`.', null);
        const cannot = (signIn: TeamsSignIn): ProviderError => new ProviderError(`Your sign-in cannot mention people. ${updateHint(signIn)}`, null);
        if (!canMention(kept.scopes) && !mayGain(kept)) throw cannot(kept);
        const { tokens, signIn } = await fresh();
        if (!canMention(signIn.scopes)) throw cannot(signIn);
        return graph(tokens.access_token).search({ team: String(destination['team']), channel: String(destination['channel']) }, destination.channel_name, query, canMentionTags(signIn.scopes));
      },
      upgradeSignIn: async () => {
        const signIn = held.get();
        if (!signIn || missingPermissions(signIn.scopes).length === 0 || !mayGain(signIn)) return;
        await fresh();
      },
      mentionFits: (destination, mention) => (mention.kind === 'tag' ? mention.scope === destination['team'] : mention.kind === 'channel' ? mention.id === destination['channel'] : true),
      logout: () => held.drop(),
    };

    let pending: { sign: Sign; poll: () => Poll | Promise<Poll>; close: () => void } | null = null;
    const api: TeamsApi = {
      ...publishApi(host, provider),
      loginStart: async (edit, device = false) => {
        const sign = signFor(permissionsFor(edit));
        pending?.close();
        if (device) {
          const code = await startDeviceCode(sign);
          pending = { sign, poll: () => pollDeviceCode(sign, code.device_code), close: () => undefined };
          return { user_code: code.user_code, verification_uri: code.verification_uri, interval: code.interval, expires_in: code.expires_in };
        }
        const browser = await startBrowserSignIn(sign);
        pending = { sign, poll: browser.poll, close: browser.close };
        return { address: browser.address, interval: browser.interval, expires_in: browser.expires_in };
      },
      loginPoll: async () => {
        if (!pending) throw new ProviderError('No sign-in is under way.', null);
        const { sign } = pending;
        let poll;
        try {
          poll = await pending.poll();
        } catch (cause) {
          pending.close();
          pending = null;
          throw cause;
        }
        if (poll.state !== 'done') return { state: poll.state };
        pending = null;
        const { tokens } = poll;
        const signIn = { refresh_token: tokens.refresh_token, scopes: tokens.scopes, name: tokens.name, username: tokens.username, tenant: tokens.tenant, client_id: sign.clientId, id: randomUUID() };
        held.set(signIn);
        host.emit('changed', {});
        await api.fillTeamNames();
        return { state: 'done', account: accountOf(signIn) };
      },
    };

    host.command((command) => {
      command.description('Publish a blueprint or a top-level doc to a Microsoft Teams channel as one message, edited in place when the file changes');
      command
        .command('login')
        .option('--edit', 'also ask for permission to edit messages in place, which your administrator must approve')
        .option('--device', 'sign in with a code instead, for a machine with no browser; many organizations block this')
        .description('sign in to Microsoft in your browser; a message is posted as you')
        .action(
          action(async (options: { edit?: boolean; device?: boolean }) => {
            const start = await api.loginStart(options.edit === true, options.device === true);
            if ('address' in start) {
              print(`Opening your browser to sign in to Microsoft. If it does not open, go to ${start.address}`);
              openInBrowser(start.address);
            } else {
              print(`Go to ${start.verification_uri} and enter the code ${start.user_code}`);
            }
            let interval = start.interval;
            for (;;) {
              await new Promise((resolve) => setTimeout(resolve, interval * 1000));
              const poll = await api.loginPoll();
              if (poll.state === 'slower') interval += 5;
              if (poll.state !== 'done') continue;
              print(`Signed in as ${poll.account.name}. The sign-in is kept in ${held.where}.`);
              print(
                poll.account.can_edit
                  ? 'A change to a published file edits its message in place.'
                  : 'A change to a published file posts a new message. To edit in place instead, run `eidos teams login --edit`; your administrator must approve it.',
              );
              return;
            }
          }),
        );
    });
    registerPublish(host, provider, api);
    return { api: { ...api, automations: automationSteps(provider, api) } };
  },
};

export default entry;
