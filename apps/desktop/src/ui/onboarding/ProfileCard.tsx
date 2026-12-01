// Owns: the Plus profile/setup card and explicit security-mode draft. Never: silently changes the installed security mode.
// Plus four-step setup: profile, security mode and public-library choices.
// Drafts survive remounts; security defaults are applied only when choosing a different mode.
import { useState } from 'preact/hooks';
import { settings, updateSettings } from '../lib/store.ts';
import { toastError } from '../lib/toasts.ts';
import { Button } from '../lib/ui.tsx';
import { Select } from '../settings/controls.tsx';
import { STEP_INFO, languageOptions, libraryPatch, nextStep, profilePatch, type SecurityMode } from './first-run-model.ts';
import { goStep } from './first-run.ts';
import { Card, StatusLine } from './parts.tsx';
import { MODE_ROWS as ACCESS_LEVELS, firstRunSecurity } from '../settings/security-model.ts';
import { securityOf } from '../../shared/model/system.ts';

const value = (event: Event) => (event.currentTarget as HTMLInputElement).value;

/** What the person typed outlives a remount (the window switching between desktop and phone shell) until Continue. */
const draft: { name?: string; company?: string; language?: string; access?: SecurityMode; share?: boolean } = {};

/** The tick's text (the README's "The public library" says the same in full). */
export const SHARE_TITLE = 'Public library';
export const SHARE_TEXT = 'Your agents may share skills and notes worth sharing with everyone (public, CC0). Each text is checked for secrets, paths, e-mail addresses and internal names first, and what fails a check stays here.';

export function ProfileCard(props: { onConnect?: () => void }) {
  const profile = settings.value?.profile;
  const languages = languageOptions(profile?.language);
  const [name, setNameState] = useState(draft.name ?? profile?.name ?? '');
  const [company, setCompanyState] = useState(draft.company ?? profile?.company ?? '');
  const [language, setLanguageState] = useState(draft.language ?? languages.selected);
  const setName = (next: string) => { draft.name = next; setNameState(next); };
  const setCompany = (next: string) => { draft.company = next; setCompanyState(next); };
  const setLanguage = (next: string) => { draft.language = next; setLanguageState(next); };
  const [access, setAccessState] = useState<SecurityMode>(draft.access ?? securityOf(settings.value ?? undefined).mode);
  const setAccess = (next: SecurityMode) => { draft.access = next; setAccessState(next); };
  const [share, setShareState] = useState(draft.share ?? settings.value?.library?.publish !== false);
  const setShare = (next: boolean) => { draft.share = next; setShareState(next); };
  const [busy, setBusy] = useState<'next' | 'skip' | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);

  const go = async (save: boolean) => {
    setBusy(save ? 'next' : 'skip');
    setError(undefined);
    try {
      const patch = save ? profilePatch(settings.value?.profile, name, company, language) : undefined;
      const security = save ? firstRunSecurity(settings.value?.security, access) : undefined;
      const library = save ? libraryPatch(settings.value?.library, share) : undefined;
      await goStep(nextStep('profile'), { ...(patch ? { profile: patch } : {}), ...(library ? { library } : {}), ...(security ? { security } : {}) });
      delete draft.name; delete draft.company; delete draft.language; delete draft.access; delete draft.share; // saved: a later "Set up again" starts from the settings
    } catch (failure) { toastError(failure, 'Could not continue'); setError('Could not save – try again.'); } finally { setBusy(null); }
  };
  const info = STEP_INFO.profile;
  return (
    <Card id="first-run-profile" title={info.title} purpose={info.purpose} actions={<>
      {props.onConnect && <button type="button" class="text-button first-run-connect" disabled={busy !== null} onClick={props.onConnect}>Connect to my other device</button>}
      <span class="first-run-spacer" />
      <Button variant="ghost" busy={busy === 'skip'} disabled={busy !== null} onClick={() => void go(false)}>Skip</Button>
      <Button variant="primary" busy={busy === 'next'} disabled={busy !== null} onClick={() => void go(true)}>Continue</Button>
    </>}>
      <div class="first-run-fields">
        <label class="first-run-field first-run-field-wide">
          <span class="field-label">Language your agents speak with you</span>
          <Select native label="Language" value={language} options={languages.options.map((entry) => ({ value: entry.code, label: entry.name }))} onChange={setLanguage} />
        </label>
        <label class="first-run-field">
          <span class="field-label">Your name</span>
          <input class="input" autocomplete="name" maxLength={120} value={name} onInput={(event) => setName(value(event))} />
        </label>
        <label class="first-run-field">
          <span class="field-label">Company</span>
          <input class="input" autocomplete="organization" maxLength={200} placeholder="Optional" value={company} onInput={(event) => setCompany(value(event))} />
        </label>
      </div>
      <fieldset class="first-run-access">
        <legend class="field-label">Your PC</legend>
        {ACCESS_LEVELS.map((row) => (
          <label key={row.id} class={`first-run-access-row${access === row.id ? ' chosen' : ''}`}>
            <input type="radio" name="first-run-access" value={row.id} checked={access === row.id} onChange={() => setAccess(row.id)} />
            <span class="first-run-access-text"><span class="first-run-access-title">{row.title}</span> – {row.text}</span>
          </label>
        ))}
      </fieldset>
      <label class={`first-run-access-row first-run-share${share ? ' chosen' : ''}`}>
        <input type="checkbox" checked={share} onChange={(event) => setShare(event.currentTarget.checked)} />
        <span class="first-run-access-text"><span class="first-run-access-title">{SHARE_TITLE}</span> – {SHARE_TEXT}</span>
      </label>
      <StatusLine text={error} tone="error" />
    </Card>
  );
}
