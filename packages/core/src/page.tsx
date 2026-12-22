// The page half every publishing plugin has in common (Publish REQ10), drawn with
// the kit the Eidos MD page hands a plugin (`eidosmd/page`): a Publish… command on
// an open blueprint or top-level doc, a view in the Auxiliary Sidebar listing the
// channels it is published to, and the settings page holding the channels, with a
// plugin's own sign-in above them. Nothing sends until the person has seen what the
// dry run would send.
import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { isNested, REPLY_TITLE } from './change.ts';
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  Notice,
  Row,
  Select,
  SettingRow,
  SettingsHead,
  SkeletonBar,
  Stack,
  Text,
  useFileChanges,
  useOpen,
  usePluginEvent,
  usePluginHost,
  type PagePlugin,
  type PluginHost,
  Switch,
  Checkbox,
} from 'eidosmd/page';
import { channelLabel } from './label.ts';
import { PUBLISH_STRINGS } from './page-strings.ts';

interface Destination {
  name: string;
  channel_name: string;
  team_name?: string;
}
export interface Account {
  name: string;
  detail: string;
  can_edit: boolean;
  can_mention?: boolean;
  can_name_teams?: boolean;
  can_mention_tags?: boolean;
}
interface Mention {
  kind: 'person' | 'tag' | 'channel';
  id: string;
  name: string;
  scope?: string;
}

interface State {
  destinations: Destination[];
  account: Account | null;
  // a channel's team is being looked up
  naming_teams?: boolean;
}
interface StandingRow {
  destination: string;
  label: string;
  channel_name: string;
  team_name: string | null;
  state: 'current' | 'changed' | 'unpublished';
  url: string | null;
  at: string | null;
  by: string | null;
  posted_at: string | null;
  posted_by: string | null;
  replies: number | null;
  mentions: Mention[];
  shared: string[];
  posted_by_other: string | null;
  since: { added: string[]; edited: string[]; removed: string[] } | null;
  sent_text: string | null;
  sections: string[];
  skipped: Array<{ heading: string; reason: 'template' | 'empty' }>;
}
interface Standing {
  file: string;
  title: string;
  rows: StandingRow[];
}
interface Plan {
  title: string;
  action: 'post' | 'edit' | 'repost' | 'none' | 'refused';
  posted_by_other?: string;
  first?: { properties: Array<{ name: string; label: string; value: string }>; chosen: string[]; mentions: Mention[]; can_mention: boolean };
  reason: string;
  message: string;
  reply: string[] | null;
  reply_offered?: string[];
}
interface Done {
  url: string | null;
  reply_error?: string;
}
interface OpenFile {
  kind: string;
  id?: string;
  path?: string;
}

export const reason = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));
const fileOf = (open: OpenFile): string | null => (open.kind === 'blueprint' ? (open.id ?? open.path ?? null) : open.kind === 'doc' ? (open.path ?? null) : null);
const publishable = (open: { kind: string }): boolean => open.kind === 'blueprint' || open.kind === 'doc';

// The dialog is opened from a palette command and from the view, wherever the person is, so it lives in the page's layer.
let openDialog: ((file: string, destination?: string) => void) | null = null;

export function useHostRef(host: PluginHost): { current: PluginHost } {
  const ref = useRef(host);
  ref.current = host;
  return ref;
}

interface MentionSearch {
  mentions: Mention[];
  tags: 'ok' | 'unavailable' | 'failed';
  tags_error?: string;
}
// One search, for the query it was made for: never shown under another.
type Search = { query: string; state: 'searching' } | { query: string; state: 'done'; answer: MentionSearch } | { query: string; state: 'failed'; error: string };

// Who to mention, found by typing. `destination` narrows it to one channel; left out, it looks across all of them.
// `editing` is whether the sign-in is the editing one: a plain one cannot search tags, by design.
function MentionPicker({ destination, chosen, onChange, editing }: { destination?: string; chosen: Mention[]; onChange: (next: Mention[]) => void; editing: boolean }): JSX.Element {
  const host = usePluginHost();
  const hostRef = useHostRef(host);
  const { t } = host;
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<Search | null>(null);
  useEffect(() => {
    const asked = query.trim();
    if (asked === '') {
      setSearch(null);
      return;
    }
    // searching from the first keystroke, the wait before asking included
    setSearch({ query: asked, state: 'searching' });
    let live = true;
    const timer = setTimeout(() => {
      hostRef.current.post<MentionSearch>('mentions', { ...(destination ? { destination } : {}), query: asked }).then(
        (answer) => {
          if (live) setSearch({ query: asked, state: 'done', answer });
        },
        (cause) => {
          if (live) setSearch({ query: asked, state: 'failed', error: reason(cause) });
        },
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [hostRef, destination, query]);
  const current = search !== null && search.query === query.trim() ? search : null;
  const answer = current?.state === 'done' ? current.answer : null;
  const found = (answer?.mentions ?? []).filter((held) => !chosen.some((other) => other.kind === held.kind && other.id === held.id));
  const tagsNote = answer === null ? null : answer.tags === 'failed' ? t('mentionTagsFailed') : answer.tags === 'unavailable' ? t(editing ? 'mentionTagsMissing' : 'mentionTagsPlain') : null;
  return (
    <Stack gap="xs">
      {chosen.length > 0 && (
        <Row gap="xs" wrap>
          {chosen.map((held) => (
            <Button key={`${held.kind}:${held.id}`} size="sm" aria-label={t('mentionRemove', { name: held.name })} onClick={() => onChange(chosen.filter((other) => other !== held))}>
              {`@${held.name} ×`}
            </Button>
          ))}
        </Row>
      )}
      <Input aria-label={t('mentionTitle')} placeholder={t('mentionPlaceholder')} value={query} data-testid="publish-mention" onChange={(event: { target: HTMLInputElement }) => setQuery(event.target.value)} />
      {found.length > 0 && (
        <Row gap="xs" wrap>
          {found.map((held) => (
            <Button
              key={`${held.kind}:${held.id}`}
              size="sm"
              onClick={() => {
                onChange([...chosen, held]);
                setQuery('');
              }}
            >
              {held.kind === 'person' ? held.name : `${held.name} (${t(held.kind === 'tag' ? 'mentionTag' : 'mentionChannel')})`}
            </Button>
          ))}
        </Row>
      )}
      <div role="status" aria-live="polite" data-testid="publish-mention-state">
        {current?.state === 'searching' && (
          <Text size="sm" tone="muted" block>
            {t('mentionSearching')}
          </Text>
        )}
        {answer && answer.mentions.length === 0 && (
          <Text size="sm" tone="muted" block>
            {t('mentionNone')}
          </Text>
        )}
        {current?.state === 'failed' && (
          <Text size="sm" tone="error" block>
            {current.error}
          </Text>
        )}
        {tagsNote && (
          <Text size="sm" tone="faint" block>
            {tagsNote}
          </Text>
        )}
      </div>
    </Stack>
  );
}

function PublishDialog({ service, mentionable, SignIn, MessagePreview }: { service: string; mentionable: boolean; SignIn: SignIn; MessagePreview: (props: { message: string }) => JSX.Element }): JSX.Element | null {
  const host = usePluginHost();
  const hostRef = useHostRef(host);
  const { t } = host;
  const [target, setTarget] = useState<{ file: string; destination?: string } | null>(null);
  const [destinations, setDestinations] = useState<Destination[] | null>(null);
  // who sends it, undefined until the state is read and null while signed out, when the sign-in is offered in place
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  // read again once the person signs in, so the plan (mentions, editing) follows the account
  const [signedAt, setSignedAt] = useState(0);
  const [destination, setDestination] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);
  // the plan is being worked out again (another channel, property, or sign-in), so the one shown may be stale
  const [planning, setPlanning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // what the person chose for a first post, null until they touch it, which leaves the channel's last choice
  const [properties, setProperties] = useState<string[] | null>(null);
  const [mentions, setMentions] = useState<Mention[] | null>(null);
  // whether the update goes in the thread, for this publish alone; null until they touch it, which leaves it on when the change is big enough to reply
  const [postUpdate, setPostUpdate] = useState<boolean | null>(null);

  useEffect(() => {
    openDialog = (file, chosen) => {
      setTarget({ file, ...(chosen ? { destination: chosen } : {}) });
      setDestinations(null);
      setAccount(undefined);
      setPlan(null);
      setProblem(null);
      setProperties(null);
      setMentions(null);
      setPostUpdate(null);
    };
    return () => {
      openDialog = null;
    };
  }, []);

  useEffect(() => {
    if (!target) return;
    hostRef.current.get<State>('state').then(
      (state) => {
        setDestinations(state.destinations);
        setAccount(state.account);
        setDestination(target.destination ?? state.destinations[0]?.name ?? '');
      },
      (cause) => setProblem(reason(cause)),
    );
  }, [hostRef, target]);

  // a channel's team may arrive after the dialog opens; the channel chosen stays chosen
  usePluginEvent('changed', () => {
    if (target)
      hostRef.current.get<State>('state').then(
        (state) => {
          setDestinations(state.destinations);
          setAccount(state.account);
        },
        () => undefined,
      );
  });
  // signed in from the dialog: the account read again, the plan with it, and every choice made so far kept
  const signedIn = useCallback(() => {
    hostRef.current.get<State>('state').then(
      (state) => {
        setAccount(state.account);
        setSignedAt((at) => at + 1);
      },
      (cause) => setProblem(reason(cause)),
    );
  }, [hostRef]);

  useEffect(() => {
    if (!target || !destination) return;
    let live = true;
    setProblem(null);
    setPlanning(true);
    hostRef.current.post<Plan>('plan', { file: target.file, destination, ...(properties ? { properties } : {}) }).then(
      (next) => {
        if (!live) return;
        setPlan(next);
        setPlanning(false);
      },
      (cause) => {
        if (!live) return;
        // the plan shown was another choice's, so it must not stay there to be sent
        setPlan(null);
        setProblem(reason(cause));
        setPlanning(false);
      },
    );
    return () => {
      live = false;
    };
  }, [hostRef, target, destination, properties, signedAt]);

  if (!target) return null;
  const first = plan?.first;
  const chosenProperties = properties ?? first?.chosen ?? [];
  const chosenMentions = mentions ?? first?.mentions ?? [];
  const update = plan?.reply ?? plan?.reply_offered ?? null;
  const posting = postUpdate ?? Boolean(plan?.reply);
  const close = (): void => setTarget(null);
  const send = async (): Promise<void> => {
    setSending(true);
    setProblem(null);
    try {
      const done = await host.post<Done>('publish', { file: target.file, destination, ...(plan?.posted_by_other ? { take_over: true } : {}), ...(plan?.reply && !posting ? { no_reply: true } : {}), ...(plan?.reply_offered && posting ? { post_reply: true } : {}), ...(first ? { properties: chosenProperties, mentions: chosenMentions } : {}) });
      if (done.reply_error) host.toast(t('replyFailed'), 'error', done.reply_error);
      else host.toast(t('sent', { destination }), 'success');
      // the app's posted sound, on an app new enough to play one (host.sound, eidosmd 0.30)
      if ('sound' in host && typeof host.sound === 'function') host.sound('posted');
      close();
    } catch (cause) {
      setProblem(reason(cause));
    } finally {
      setSending(false);
    }
  };
  const said = plan && { post: t('actionPost'), edit: t('actionEdit'), repost: t('actionRepost'), none: t('actionNone'), refused: t('actionRefused') }[plan.action];
  const sendable = plan !== null && plan.action !== 'none' && plan.action !== 'refused';
  const signedOut = account === null;
  return (
    <Modal
      title={t('dialogTitle', { title: plan?.title ?? '' })}
      size="lg"
      onClose={close}
      foot={
        <Row justify="end" gap="sm">
          <Button onClick={close}>{sendable ? t('cancel') : t('close')}</Button>
          {sendable && (
            <Button
              variant="primary"
              disabled={sending || planning || signedOut}
              data-testid="publish-send"
              {...(signedOut ? { 'data-tip': t('signInFirst', { service }), 'data-tip-pos': 'top' } : {})}
              onClick={() => void send()}
            >
              {sending ? t('sending') : plan?.posted_by_other ? t('sendAnyway') : t('send', { service })}
            </Button>
          )}
        </Row>
      }
    >
      <Stack gap="md" pad="md">
        {destinations?.length === 0 ? (
          <Notice>
            <Stack gap="sm">
              <Text size="sm">{t('noDestinations')}</Text>
              <Row>
                <Button
                  size="sm"
                  onClick={() => {
                    close();
                    host.navigate(`/plugins/${host.name}`);
                  }}
                >
                  {t('openSettings')}
                </Button>
              </Row>
            </Stack>
          </Notice>
        ) : (
          <SettingRow
            label={t('destination')}
            control={
              <Select
                aria-label={t('destination')}
                value={destinations === null ? '' : destination}
                disabled={destinations === null}
                aria-busy={destinations === null}
                onChange={(event: { target: HTMLSelectElement }) => {
                  setDestination(event.target.value);
                  setPostUpdate(null);
                }}
              >
                {destinations === null ? (
                  <option value="">{t('loading')}</option>
                ) : (
                  destinations.map((held) => (
                    <option key={held.name} value={held.name}>
                      {channelLabel(held)}
                    </option>
                  ))
                )}
              </Select>
            }
          />
        )}
        {signedOut && sendable && (
          <Stack gap="sm" data-testid="publish-sign-in">
            <Notice tone="warn">{t('signInToSend', { service })}</Notice>
            <SignIn account={null} reload={signedIn} />
          </Stack>
        )}
        {problem && <Notice tone="error">{problem}</Notice>}
        {!plan && !problem && destinations?.length !== 0 && <SkeletonBar height={120} />}
        {plan && (
          <Stack gap="sm">
            <Row gap="sm" justify="between">
              <Text size="sm" weight="strong">
                {said}
              </Text>
              <div role="status" aria-live="polite">
                {planning && (
                  <Text size="sm" tone="muted" data-testid="publish-updating">
                    {t('updating')}
                  </Text>
                )}
              </div>
            </Row>
            {plan.posted_by_other ? (
              <Notice tone="warn">{plan.reason}</Notice>
            ) : (
              <Text size="sm" tone="muted" block>
                {plan.reason}
              </Text>
            )}
            {/* mentions are searched as the account, so they wait for the sign-in offered above */}
            {first && !signedOut && (first.can_mention || mentionable) && (
              <Stack gap="xs">
                <Text size="sm" weight="strong" block>
                  {t('mentionTitle')}
                </Text>
                {first.can_mention ? (
                  <>
                    <MentionPicker destination={destination} chosen={chosenMentions} onChange={setMentions} editing={account?.can_edit === true} />
                    <Text size="sm" tone="muted" block>
                      {t('mentionHint')}
                    </Text>
                  </>
                ) : (
                  <Text size="sm" tone="muted" block>
                    {t('mentionSignIn')}
                  </Text>
                )}
              </Stack>
            )}
            {first && first.properties.length > 0 && (
              <Stack gap="xs">
                <Text size="sm" weight="strong" block>
                  {t('propertiesTitle')}
                </Text>
                {first.properties.map((property) => (
                  <Row key={property.name} gap="sm">
                    <Checkbox
                      aria-label={property.label}
                      checked={chosenProperties.includes(property.name)}
                      onChange={(event: { target: HTMLInputElement }) =>
                        setProperties(event.target.checked ? [...chosenProperties, property.name] : chosenProperties.filter((name) => name !== property.name))
                      }
                    />
                    <Text size="sm">{property.label}</Text>
                    <Text size="sm" tone="muted">
                      {property.value}
                    </Text>
                  </Row>
                ))}
              </Stack>
            )}
            {update && (
              <Stack gap="xs">
                <Row gap="sm">
                  <Checkbox aria-label={t('replyPost')} checked={posting} data-testid="publish-post-update" onChange={(event: { target: HTMLInputElement }) => setPostUpdate(event.target.checked)} />
                  <Text size="sm" weight="strong">
                    {t('replyPost')}
                  </Text>
                </Row>
                {posting && (
                  <Card>
                    <Stack gap="xs" data-testid="publish-update">
                      <Text size="sm" weight="strong" block>
                        {REPLY_TITLE}
                      </Text>
                      {update.map((line, index) => (
                        <Text key={`${index}:${line}`} size="sm" block>
                          {isNested(line) ? `\u00a0\u00a0\u00a0\u00a0◦ ${line.trimStart()}` : `• ${line}`}
                        </Text>
                      ))}
                    </Stack>
                  </Card>
                )}
              </Stack>
            )}
            {plan.action !== 'none' && plan.action !== 'refused' && (
              <Stack gap="xs">
                <Text size="sm" tone="faint" block>
                  {t('preview')}
                </Text>
                <Card>
                  <MessagePreview message={plan.message} />
                </Card>
              </Stack>
            )}
          </Stack>
        )}
      </Stack>
    </Modal>
  );
}

// ---- the sidebar: the open file against each channel ------------------------------------

// The page's language, as the host draws it.
const pageLanguage = (): string => (typeof document !== 'undefined' && document.documentElement.lang) || (typeof navigator !== 'undefined' ? navigator.language : 'en');

// Relative only for today; any other day as its date and time, `Dec 21, 2026, 9:02 AM` in English.
export function stamp(iso: string, language: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  if (at.toDateString() === now.toDateString()) {
    const minutes = Math.round((at.getTime() - now.getTime()) / 60_000);
    const relative = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
    return Math.abs(minutes) < 60 ? relative.format(minutes, 'minute') : relative.format(Math.round(minutes / 60), 'hour');
  }
  return new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at);
}

const box = { border: '1px solid var(--color-line)', borderRadius: 'var(--radius-lg, 10px)', background: 'var(--color-canvas)' } as const;

function Chevron({ open }: { open: boolean }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: 'none', transform: open ? 'rotate(90deg)' : undefined }}>
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function OpenOut(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  );
}

// A person by their real name, set apart when it is whoever is reading.
function Person({ name }: { name: string }): JSX.Element {
  const { user } = usePluginHost();
  const me = user !== null && (name === user.alias || name === user.name);
  const shown = me && name === user.alias ? user.name : name;
  return <span style={me ? { color: 'var(--color-accent)', fontWeight: 500 } : undefined}>{shown}</span>;
}

function Chips({ mentions }: { mentions: Mention[] }): JSX.Element {
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }}>
      {mentions.map((mention) => (
        <span key={`${mention.kind}:${mention.id}`} style={{ borderRadius: 3, padding: '0 4px', background: 'var(--color-accent-soft)', color: 'var(--color-accent)' }}>
          {`@${mention.name}`}
        </span>
      ))}
    </span>
  );
}

function Heading({ children }: { children: string }): JSX.Element {
  return (
    <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--color-muted)' }} role="heading" aria-level={3}>
      {children}
    </div>
  );
}

// Labels beside values, the labels a column of their own.
function Facts({ rows, width = 84 }: { rows: Array<[string, JSX.Element | string]>; width?: number }): JSX.Element | null {
  if (rows.length === 0) return null;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `${width}px minmax(0, 1fr)`, columnGap: 12, rowGap: 6 }}>
      {rows.map(([label, value], index) => (
        <div key={index} style={{ display: 'contents' }}>
          <Text size="sm" tone="muted">
            {label}
          </Text>
          <Text size="sm">{value}</Text>
        </div>
      ))}
    </div>
  );
}

// The message as last sent, from its plain text: every line drawn as text, none of it as markup.
function SentMessage({ text, mentions }: { text: string; mentions: Mention[] }): JSX.Element {
  const lines = text.split('\n');
  const blocks: JSX.Element[] = [];
  let items: Array<{ key: number; text: string }> = [];
  let beforeHeading = true;
  const flush = (key: number): void => {
    if (items.length === 0) return;
    blocks.push(
      <ul key={`list-${key}`} style={{ margin: 0, paddingLeft: 16, listStyle: 'disc', display: 'flex', flexDirection: 'column', gap: 4 }}>
        {items.map((item) => (
          <li key={item.key}>
            <Text size="sm">{item.text}</Text>
          </li>
        ))}
      </ul>,
    );
    items = [];
  };
  lines.forEach((line, index) => {
    const heading = /^(#{1,6}) (.*)$/.exec(line);
    const item = /^\s*- (?:\[([ xX])\] )?(.*)$/.exec(line);
    if (item) {
      items.push({ key: index, text: `${item[1] === undefined ? '' : item[1] === ' ' ? '☐ ' : '☑ '}${item[2] ?? ''}` });
      return;
    }
    flush(index);
    if (heading) {
      const title = index === 0;
      if (!title) beforeHeading = false;
      blocks.push(
        <Text key={index} size={title ? 'md' : 'sm'} weight="strong" block>
          {heading[2]}
        </Text>,
      );
      return;
    }
    if (line.trim() === '') return;
    // the shared properties sit under the title, `Label: value`
    blocks.push(
      <Text key={index} size="sm" tone={beforeHeading && /^[^:]{1,60}: /.test(line) ? 'muted' : 'default'} block>
        {line.replace(/^\\#/, '#')}
      </Text>,
    );
  });
  flush(lines.length);
  return (
    <div style={{ ...box, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="publish-sent-message">
      {blocks}
      {mentions.length > 0 && (
        <div>
          <Chips mentions={mentions} />
        </div>
      )}
    </div>
  );
}

function ChannelDetail({ row, file, service, mentionable, folded }: { row: StandingRow; file: string; service: string; mentionable: boolean; folded: boolean }): JSX.Element {
  const host = usePluginHost();
  const { t } = host;
  const language = pageLanguage();
  const [messageOpen, setMessageOpen] = useState(false);
  const when = (iso: string): string => stamp(iso, language);
  const by = (name: string | null): JSX.Element | null =>
    name ? (
      <>
        <br />
        {`${t('by')} `}
        <Person name={name} />
      </>
    ) : null;
  const facts: Array<[string, JSX.Element | string]> = [];
  if (row.state === 'unpublished') {
    if (mentionable) facts.push([t('willMention'), row.mentions.length > 0 ? <Chips mentions={row.mentions} /> : t('nobody')]);
    facts.push([t('willShare'), row.shared.length > 0 ? row.shared.join(', ') : t('nothing')]);
  } else {
    // an older record knows only its latest publish, so that is all it says
    if (row.posted_at)
      facts.push([
        t('factPosted'),
        <>
          {when(row.posted_at)}
          {by(row.posted_by)}
        </>,
      ]);
    if (row.at && row.at !== row.posted_at)
      facts.push([
        t('factUpdated'),
        <>
          {when(row.at)}
          {row.posted_at ? null : by(row.by)}
        </>,
      ]);
    if (mentionable) facts.push([t('factMentioned'), row.mentions.length > 0 ? <Chips mentions={row.mentions} /> : t('nobody')]);
    facts.push([t('factShared'), row.shared.length > 0 ? row.shared.join(', ') : t('nothing')]);
    if (row.replies !== null) facts.push([t('factReplies'), row.replies === 0 ? t('repliesNone') : row.replies === 1 ? t('repliesOne') : t('repliesMany', { count: row.replies })]);
  }
  const since: Array<[string, string]> | null = row.since && [
    ...row.since.added.map((line): [string, string] => [t('added'), line]),
    ...row.since.edited.map((line): [string, string] => [t('edited'), line]),
    ...row.since.removed.map((line): [string, string] => [t('removed'), line]),
  ];
  const publish = row.state !== 'current' && (
    <Button size="sm" variant={row.posted_by_other ? 'default' : 'primary'} data-testid="publish-now" onClick={() => openDialog?.(file, row.destination)}>
      {row.posted_by_other ? t('sendAnyway') : row.state === 'changed' ? t('publishUpdate') : t('publish')}
    </Button>
  );
  return (
    <Stack gap="md">
      {row.posted_by_other && (
        <div style={{ border: '1px solid var(--color-line)', borderRadius: 'var(--radius-control, 7px)', background: 'var(--color-raised)', padding: '8px 10px' }}>
          <Text size="sm">{t('otherAuthor', { name: row.posted_by_other })}</Text>
        </div>
      )}
      {(publish || row.url) && (
        <Row gap="sm" wrap>
          {!row.posted_by_other && publish}
          {row.url && (
            <Button size="sm" onClick={() => window.open(row.url!, '_blank', 'noopener')}>
              <OpenOut />
              {` ${t('openIn', { service })}`}
            </Button>
          )}
          {row.posted_by_other && publish}
        </Row>
      )}
      {since && since.length > 0 && (
        <Stack gap="xs">
          <Heading>{t('sinceTitle')}</Heading>
          <div style={{ ...box, padding: '10px 12px' }} data-testid="publish-since">
            <Facts rows={since} width={64} />
          </div>
        </Stack>
      )}
      <Facts rows={facts} />
      {row.state === 'unpublished' && row.sections.length > 0 && (
        <Stack gap="xs">
          <Heading>{t('willSend')}</Heading>
          {row.sections.map((section) => (
            <Text key={section} size="sm" block>
              {section}
            </Text>
          ))}
        </Stack>
      )}
      {row.sent_text !== null &&
        (folded ? (
          <Stack gap="xs">
            <button
              type="button"
              aria-expanded={messageOpen}
              onClick={() => setMessageOpen((open) => !open)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: 0, background: 'transparent', padding: 0, cursor: 'pointer', color: 'var(--color-accent)', font: 'inherit', fontSize: 13 }}
            >
              <Chevron open={messageOpen} />
              {t('messageIn', { service })}
            </button>
            {messageOpen && <SentMessage text={row.sent_text} mentions={row.mentions} />}
          </Stack>
        ) : (
          <Stack gap="xs">
            <Heading>{t('messageIn', { service })}</Heading>
            <SentMessage text={row.sent_text} mentions={row.mentions} />
          </Stack>
        ))}
      {row.skipped.length > 0 && (
        <Stack gap="xs">
          <Heading>{t('notSent')}</Heading>
          {row.skipped.map((held) => (
            <Row key={held.heading} justify="between" gap="sm">
              <Text size="sm">{held.heading}</Text>
              <Text size="sm" tone="faint">
                {held.reason === 'template' ? t('onlyTemplate') : t('emptySection')}
              </Text>
            </Row>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

function StateBadge({ state }: { state: StandingRow['state'] }): JSX.Element {
  const { t } = usePluginHost();
  return <Badge tone={state === 'current' ? 'ok' : state === 'changed' ? 'warn' : 'default'}>{{ current: t('stateCurrent'), changed: t('stateChanged'), unpublished: t('stateUnpublished') }[state]}</Badge>;
}

function ChannelHead({ row }: { row: StandingRow }): JSX.Element {
  return (
    <Row justify="between" gap="sm" align="start">
      <div style={{ minWidth: 0 }}>
        <Text weight="strong" block>
          {row.channel_name || row.destination}
        </Text>
        {row.team_name && (
          <Text size="sm" tone="muted" block>
            {row.team_name}
          </Text>
        )}
      </div>
      <StateBadge state={row.state} />
    </Row>
  );
}

// The open file against each channel, beside it in the Auxiliary Sidebar: one channel drawn open, several each folded
// to a line, the one that needs attention open first. Nothing sends from here: every action opens the dialog.
function PublishedView({ service, mentionable }: { service: string; mentionable: boolean }): JSX.Element {
  const host = usePluginHost();
  const hostRef = useHostRef(host);
  const { t } = host;
  const file = fileOf(useOpen() as OpenFile);
  const [standing, setStanding] = useState<Standing | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // the channel the person opened, '' for none; null until they choose, which opens the one needing attention
  const [open, setOpen] = useState<string | null>(null);
  // the file the view is on now: an answer for one the person has left is dropped
  const fileRef = useRef(file);
  fileRef.current = file;
  const load = useCallback(() => {
    if (!file) return;
    hostRef.current.get<Standing>(`standing?file=${encodeURIComponent(file)}`).then(
      (next) => {
        if (fileRef.current !== file) return;
        setStanding(next);
        setProblem(null);
      },
      (cause) => {
        if (fileRef.current === file) setProblem(reason(cause));
      },
    );
  }, [hostRef, file]);
  useEffect(() => {
    // another file: its own channels, drawn fresh
    setStanding(null);
    setProblem(null);
    setOpen(null);
    load();
  }, [load]);
  usePluginEvent('changed', load);
  useFileChanges(load);
  if (!standing)
    return problem ? (
      <Notice tone="error">{problem}</Notice>
    ) : (
      <Stack pad="sm" gap="sm">
        <SkeletonBar height={16} />
        <SkeletonBar height={16} />
      </Stack>
    );
  if (standing.rows.length === 0)
    return (
      <Stack pad="sm" gap="sm">
        <Text size="sm" tone="faint" block>
          {t('noDestinations')}
        </Text>
        <Row>
          <Button size="sm" onClick={() => host.navigate(`/plugins/${host.name}`)}>
            {t('openSettings')}
          </Button>
        </Row>
      </Stack>
    );
  const error = problem && <Notice tone="error">{problem}</Notice>;
  if (standing.rows.length === 1) {
    const row = standing.rows[0]!;
    return (
      <Stack pad="sm" gap="md" data-testid="publish-view">
        {error}
        <ChannelHead row={row} />
        <ChannelDetail row={row} file={standing.file} service={service} mentionable={mentionable} folded={false} />
      </Stack>
    );
  }
  const opened = open ?? (standing.rows.find((row) => row.state === 'changed') ?? standing.rows[0]!).destination;
  const language = pageLanguage();
  return (
    <Stack pad="sm" gap="md" data-testid="publish-view">
      {error}
      {standing.rows.map((row) =>
        row.destination === opened ? (
          <div key={row.destination} style={{ ...box, padding: 12 }}>
            <Stack gap="md">
              <button type="button" aria-expanded onClick={() => setOpen('')} style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer', color: 'inherit', font: 'inherit' }}>
                <ChannelHead row={row} />
              </button>
              <ChannelDetail row={row} file={standing.file} service={service} mentionable={mentionable} folded />
            </Stack>
          </div>
        ) : (
          <button
            key={row.destination}
            type="button"
            aria-expanded={false}
            onClick={() => setOpen(row.destination)}
            style={{ ...box, display: 'flex', width: '100%', alignItems: 'center', gap: 8, padding: '8px 12px', textAlign: 'left', cursor: 'pointer', color: 'inherit', font: 'inherit' }}
          >
            <span style={{ color: 'var(--color-faint)' }}>
              <Chevron open={false} />
            </span>
            <span style={{ minWidth: 0, flex: 1 }}>
              <Text weight="strong" block>
                {row.channel_name || row.destination}
              </Text>
              <Text size="sm" tone="muted" block>
                {row.at ? t('updatedWhen', { when: stamp(row.at, language) }) : (row.team_name ?? '')}
              </Text>
            </span>
            <StateBadge state={row.state} />
          </button>
        ),
      )}
    </Stack>
  );
}

export type SignIn = (props: { account: Account | null; reload: () => void }) => JSX.Element;

function MentionDefaults({ channels, account }: { channels: number; account: Account | null }): JSX.Element {
  const host = usePluginHost();
  const hostRef = useHostRef(host);
  const { t } = host;
  const [chosen, setChosen] = useState<Mention[] | null>(null);
  // saves in flight, so the last one to finish says when they are all done
  const [saving, setSaving] = useState(0);
  useEffect(() => {
    hostRef.current.get<{ default_mentions: Mention[] }>('options').then(
      (options) => setChosen(options.default_mentions),
      (cause) => hostRef.current.toast(t('failed'), 'error', reason(cause)),
    );
  }, [hostRef, t]);
  const save = (next: Mention[]): void => {
    setChosen(next);
    setSaving((count) => count + 1);
    host
      .post('options', { name: 'default_mentions', value: next })
      .catch((cause: unknown) => host.toast(t('failed'), 'error', reason(cause)))
      .finally(() => setSaving((count) => count - 1));
  };
  const canMention = account?.can_mention === true;
  return (
    <Card>
      <Row justify="between">
        <SettingsHead>{t('defaultMentions')}</SettingsHead>
        <div role="status" aria-live="polite">
          {saving > 0 && (
            <Text size="sm" tone="muted">
              {t('saving')}
            </Text>
          )}
        </div>
      </Row>
      <Text size="sm" tone="muted" block>
        {t('defaultMentionsHint')}
      </Text>
      {chosen === null ? (
        <SkeletonBar height={32} />
      ) : canMention && channels > 0 ? (
        <MentionPicker chosen={chosen} onChange={save} editing={account?.can_edit === true} />
      ) : (
        <Text size="sm" tone="faint" block>
          {t(canMention ? 'defaultMentionsNoChannel' : 'defaultMentionsSignIn')}
        </Text>
      )}
    </Card>
  );
}

function ReplySettings(): JSX.Element | null {
  const host = usePluginHost();
  const hostRef = useHostRef(host);
  const { t } = host;
  const [options, setOptions] = useState<{ reply: boolean; reply_min_chars: number } | null>(null);
  const [size, setSize] = useState('');
  const take = useCallback((next: { reply: boolean; reply_min_chars: number }) => {
    setOptions(next);
    setSize(String(next.reply_min_chars));
  }, []);
  useEffect(() => {
    hostRef.current.get<{ reply: boolean; reply_min_chars: number }>('options').then(take, (cause) => hostRef.current.toast(t('failed'), 'error', reason(cause)));
  }, [hostRef, take, t]);
  const save = (name: string, value: unknown): void => {
    host.post<{ reply: boolean; reply_min_chars: number }>('options', { name, value }).then(take, (cause) => {
      host.toast(t('failed'), 'error', reason(cause));
      if (options) setSize(String(options.reply_min_chars));
    });
  };
  if (!options) return <SkeletonBar height={80} />;
  return (
    <Card>
      <SettingsHead>{t('replies')}</SettingsHead>
      <SettingRow
        label={t('replyLabel')}
        hint={t('replyHint')}
        control={<Switch aria-label={t('replyLabel')} checked={options.reply} data-testid="publish-reply" onChange={(event: { target: HTMLInputElement }) => save('reply', event.target.checked)} />}
      />
      {options.reply && (
        <SettingRow
          label={t('replySizeLabel')}
          hint={t('replySizeHint')}
          control={
            <Input
              aria-label={t('replySizeLabel')}
              type="number"
              value={size}
              data-testid="publish-reply-size"
              onChange={(event: { target: HTMLInputElement }) => setSize(event.target.value)}
              onBlur={() => {
                if (size !== String(options.reply_min_chars)) save('reply_min_chars', size);
              }}
            />
          }
        />
      )}
    </Card>
  );
}

function PublishSettings({ SignIn, linkNamesChannel, mentionable }: { SignIn: SignIn; linkNamesChannel: boolean; mentionable: boolean }): JSX.Element {
  const host = usePluginHost();
  const hostRef = useHostRef(host);
  const { t } = host;
  const [state, setState] = useState<State | null>(null);
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  // what is under way: `add`, or the channel being removed
  const [working, setWorking] = useState<{ adding: true } | { removing: string } | null>(null);
  const load = useCallback(() => {
    hostRef.current.get<State>('state').then(setState, (cause) => hostRef.current.toast(t('failed'), 'error', reason(cause)));
  }, [hostRef, t]);
  useEffect(load, [load]);
  usePluginEvent('changed', load);

  const act = async (doing: { adding: true } | { removing: string }, work: () => Promise<unknown>): Promise<void> => {
    setWorking(doing);
    try {
      await work();
    } catch (cause) {
      host.toast(t('failed'), 'error', reason(cause));
    } finally {
      setWorking(null);
    }
  };

  if (!state) return <SkeletonBar height={120} />;
  const { account, destinations } = state;
  const adding = working !== null && 'adding' in working;
  return (
    <Stack gap="lg">
      <SignIn account={account} reload={load} />
      <Card>
        <SettingsHead>{t('channels')}</SettingsHead>
        <Text size="sm" tone="muted" block>
          {t('channelsHint')}
        </Text>
        {destinations.length === 0 && (
          <Text size="sm" tone="faint" block>
            {t('noChannelsYet')}
          </Text>
        )}
        {destinations.map((destination) => {
          const removing = working !== null && 'removing' in working && working.removing === destination.name;
          return (
            <SettingRow
              key={destination.name}
              label={channelLabel(destination)}
              {...(state.naming_teams && !destination.team_name ? { hint: t('teamLookingUp') } : {})}
              control={
                <Button
                  disabled={working !== null}
                  aria-busy={removing}
                  onClick={() =>
                    void host.dialog.confirm(t('removeConfirm', { name: channelLabel(destination) }), { danger: true, ok: t('remove') }).then((sure) => {
                      if (!sure) return;
                      return act({ removing: destination.name }, async () => {
                        await host.post('disconnect', { name: destination.name });
                        load();
                      });
                    })
                  }
                >
                  {removing ? t('removing') : t('remove')}
                </Button>
              }
            />
          );
        })}
        <SettingRow
          label={t('link')}
          hint={t('linkHint')}
          control={<Input aria-label={t('link')} value={link} data-testid="publish-link" onChange={(event: { target: HTMLInputElement }) => setLink(event.target.value)} />}
        />
        {!linkNamesChannel && (
          <SettingRow
            label={t('name')}
            control={
              <Input aria-label={t('name')} placeholder={t('namePlaceholder')} value={name} data-testid="publish-name" onChange={(event: { target: HTMLInputElement }) => setName(event.target.value)} />
            }
          />
        )}
        <Row justify="end">
          <Button
            variant="primary"
            data-testid="publish-add"
            disabled={working !== null || link.trim() === ''}
            aria-busy={adding}
            onClick={() =>
              void act({ adding: true }, async () => {
                await host.post('connect', { name, link });
                setName('');
                setLink('');
                load();
              })
            }
          >
            {adding ? t('adding') : t('add')}
          </Button>
        </Row>
      </Card>
      {mentionable && <MentionDefaults channels={destinations.length} account={account} />}
      <ReplySettings />
    </Stack>
  );
}

export interface PublishPage {
  name: string;
  service: string;
  strings: { en: Record<string, string>; es?: Record<string, string>; pt?: Record<string, string> };
  SignIn: SignIn;
  // the view's mark in the sidebar
  Icon: () => JSX.Element;
  // a channel's link says what it is called, so nobody is asked to name it
  linkNamesChannel?: boolean;
  // a person can mention people and tags on a first post
  mentionable?: boolean;
  // what people will see, in the form the service shows it
  MessagePreview: (props: { message: string }) => JSX.Element;
}

// A plugin's page half: the core's words with its own over them, and its service throughout.
export function publishPage({ name, service, strings, SignIn, Icon, MessagePreview, linkNamesChannel = false, mentionable = false }: PublishPage): PagePlugin {
  return {
    name,
    strings: {
      en: { ...PUBLISH_STRINGS.en, ...strings.en },
      es: { ...PUBLISH_STRINGS.es, ...strings.es },
      pt: { ...PUBLISH_STRINGS.pt, ...strings.pt },
    },
    // the host keys a view by its name across every plugin, so this one carries the plugin's
    views: [{ sector: 'auxiliary', name: `${name}-published`, title: service, icon: Icon, render: () => <PublishedView service={service} mentionable={mentionable} />, when: publishable }],
    commands: [
      {
        id: 'publish',
        title: 'Publish…',
        when: publishable,
        run: (open: OpenFile) => {
          const file = fileOf(open);
          if (file) openDialog?.(file);
        },
      },
    ],
    layer: () => <PublishDialog service={service} mentionable={mentionable} SignIn={SignIn} MessagePreview={MessagePreview} />,
    settings: () => <PublishSettings SignIn={SignIn} linkNamesChannel={linkNamesChannel} mentionable={mentionable} />,
    settingsDrawn: ['destinations', 'reply', 'reply_min_chars', ...(mentionable ? ['default_mentions'] : [])],
  };
}
