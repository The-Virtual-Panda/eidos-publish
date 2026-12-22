// The Teams plugin's page half: the core's, with Microsoft's sign-in in the browser,
// and the message previewed as the HTML Teams will show.
import { useEffect, useState, type JSX } from 'react';
import { Button, Card, Input, Markdown, Notice, Row, SettingRow, SettingsHead, Stack, Text, usePluginHost } from 'eidosmd/page';
import { publishPage, reason, useHostRef, type Account } from '../../../packages/core/src/page.tsx';
import { TEAMS_STRINGS } from './page-strings.ts';

type Signing = { address: string; interval: number };
type Refused = { message: string; address: string; permissions: string[] };

function SignIn({ account, reload }: { account: Account | null; reload: () => void }): JSX.Element {
  const host = usePluginHost();
  const hostRef = useHostRef(host);
  const { t } = host;
  const [signing, setSigning] = useState<Signing | null>(null);
  const [refusal, setRefusal] = useState<Refused | null>(null);
  // what is under way: starting a sign-in, or signing out
  const [busy, setBusy] = useState<'in' | 'out' | null>(null);

  // the sign-in is finished in the browser, so this asks until Microsoft answers
  useEffect(() => {
    if (!signing) return;
    let live = true;
    let interval = signing.interval;
    let timer: ReturnType<typeof setTimeout>;
    const ask = (): void => {
      hostRef.current.post<{ state: string } & Partial<Refused>>('login/poll').then(
        (poll) => {
          if (!live) return;
          if (poll.state === 'done') {
            setSigning(null);
            reload();
            return;
          }
          if (poll.state === 'refused') {
            setSigning(null);
            setRefusal({ message: poll.message ?? '', address: poll.address ?? '', permissions: poll.permissions ?? [] });
            return;
          }
          if (poll.state === 'slower') interval += 5;
          timer = setTimeout(ask, interval * 1000);
        },
        (cause) => {
          if (!live) return;
          setSigning(null);
          hostRef.current.toast(t('failed'), 'error', reason(cause));
        },
      );
    };
    timer = setTimeout(ask, interval * 1000);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [hostRef, signing, reload, t]);

  const act = async (doing: 'in' | 'out', work: () => Promise<unknown>): Promise<void> => {
    setBusy(doing);
    try {
      await work();
    } catch (cause) {
      host.toast(t('failed'), 'error', reason(cause));
    } finally {
      setBusy(null);
    }
  };
  // at the level asked for: updating a sign-in that edits keeps it editing
  const signIn = (edit: boolean): Promise<void> =>
    act('in', async () => {
      setRefusal(null);
      setSigning(await host.post<Signing>('login/start', { edit }));
    });

  const signingIn = busy === 'in' || signing !== null;
  // what this sign-in should cover at its level and does not: one made by an older version, or granted less
  const lacking = account
    ? [account.can_name_teams === false ? t('lackTeamNames') : null, account.can_edit && account.can_mention_tags === false ? t('lackTags') : null, account.can_mention === false ? t('lackMentions') : null].filter(
        (what): what is string => what !== null,
      )
    : [];
  return (
    <Card>
      <SettingsHead>{t('account')}</SettingsHead>
      <SettingRow
        label={account ? t('signedInAs', { name: account.name }) : t('notSignedIn')}
        {...(account ? { hint: account.can_edit ? t('canEdit') : t('cannotEdit') } : {})}
        control={
          account ? (
            <Button disabled={busy !== null} aria-busy={busy === 'out'} onClick={() => void act('out', () => host.post('logout').then(reload))}>
              {busy === 'out' ? t('signingOut') : t('signOut')}
            </Button>
          ) : (
            <Button variant="primary" disabled={busy !== null || signing !== null} aria-busy={signingIn} data-testid="teams-sign-in" onClick={() => void signIn(false)}>
              {signingIn ? t('signingInButton') : t('signIn')}
            </Button>
          )
        }
      />
      {account && lacking.length > 0 && (
        <Notice tone="warn">
          <Row justify="between" gap="sm" align="center">
            <Text size="sm" data-testid="teams-lacking">
              {t('lacking', { what: lacking.join(', ') })}
            </Text>
            <Button size="sm" disabled={busy !== null || signing !== null} aria-busy={signingIn} data-testid="teams-update-sign-in" onClick={() => void signIn(account.can_edit)}>
              {signingIn ? t('signingInButton') : t('updateSignIn')}
            </Button>
          </Row>
        </Notice>
      )}
      {account && !account.can_edit && (
        <SettingRow
          label={t('enableEdit')}
          hint={t('enableEditHint')}
          control={
            <Button disabled={busy !== null || signing !== null} onClick={() => void signIn(true)}>
              {t('enableEdit')}
            </Button>
          }
        />
      )}
      {signing && (
        <Notice>
          <Stack gap="xs">
            <Text size="sm" block>
              {t('signingIn')}
            </Text>
            <Row>
              <Button variant="primary" data-testid="teams-open-sign-in" onClick={() => window.open(signing.address, '_blank', 'noopener')}>
                {t('openSignIn')}
              </Button>
            </Row>
            <Text size="sm" tone="muted" block>
              {t('waiting')}
            </Text>
          </Stack>
        </Notice>
      )}
      {refusal && (
        <Notice tone="error">
          <Stack gap="xs">
            <Text size="sm" weight="strong" block>
              {t('refusedTitle')}
            </Text>
            <Text size="sm" block>
              {t('refusedHint', { permissions: refusal.permissions.join(', ') })}
            </Text>
            <Input readOnly value={refusal.address} aria-label={t('refusedTitle')} />
          </Stack>
        </Notice>
      )}
    </Card>
  );
}

// a speech bubble holding a T
function Icon(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 3h11v8H7l-3 2.5V11H2.5z" />
      <path d="M5.5 5.5h5" />
      <path d="M8 5.5v3.25" />
    </svg>
  );
}

export const page = publishPage({
  name: 'teams',
  service: 'Teams',
  strings: TEAMS_STRINGS,
  SignIn,
  Icon,
  linkNamesChannel: true,
  mentionable: true,
  MessagePreview: ({ message }) => <Markdown html={message} />,
});
