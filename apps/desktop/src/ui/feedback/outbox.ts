// The page's feedback outbox (feedback 16.11.2026, F15/F22: nothing written on a phone may be lost to a reload, a crash,
// a company switch or a dead connection). Two things live in this page's IndexedDB (pwa/idb.ts's store; memory where
// IndexedDB is blocked – then only until the page closes):
// - the draft (draft.ts) under 'feedback-draft', kept DRAFT_SAVE_MS after each change and restored on the next start;
// - each report the person sent, under 'feedback:<clientId>', written BEFORE any upload or call. deliver() uploads its
//   image and recordings, calls feedback.create with the clientId (the runtime answers the same clientId with the report
//   it already has, so a lost answer never makes a second one) and – where the button said Send – feedback.send, then
//   deletes the entry. A report the PC could not be reached for stays ('held'); every (re)connect flushes the entries,
//   oldest first, one round at a time. A report the runtime refuses as invalid is deleted and put back into an empty
//   draft, so its words are still there. Entries older than OUTBOX_MAX_AGE_MS go.
// 18.11.2026 (owner: "das soll doch einfach direkt zu uns gehen"): on a phone and in a browser a Send goes straight to
// the team's mailbox (direct.ts) – the PC is only the way where this page cannot seal it, or when the mailbox refused it.
// Such a report is not kept on the PC; it waits in this page until the mailbox has it (flushed at start, on every
// (re)connect and when the device is online again).
// Upstream e9ae38bb (owner 24.11.2026: after a lost connection to the runtime the dock said "Not sent" and nothing helped;
// "kein PC hat Vorrang, jeder PC ist gleich"), ported to Plus 27.11.2026: the desktop window never waits for its runtime –
// while the link is away it seals the report itself and drops it straight into the mailbox like a phone (directRoute); the
// waiting entries are flushed at start, on every (re)connect, when the device is online again and every FLUSH_EVERY_MS,
// in every page. The mailbox's document id is the clientId and the runtime's letter of the same report uses it too
// (runtime/feedback/delivery.ts), so a report that went by both routes is one letter (409 = it is there). Plus keeps the
// window's runtime route while the link is open: the report stays on the PC (Settings › Feedback, its AF-003 number,
// Report issue → GitHub) and the runtime adds its own diagnostics there – upstream's feedback.context is not needed.
// Owns: the outbox entries, the kept draft and their delivery. Never: sends a report without the person's Send/Save, or
// keeps an entry after the PC holds its report.

import { effect } from '@preact/signals';
import type { ParamsOf } from '../../shared/api/methods.ts';
import type { FeedbackReport } from '../../shared/model/system.ts';
import { errorText, RpcError, rpc } from '../lib/rpc.ts';
import { uploadRef } from '../lib/files.ts';
import { pushToast } from '../lib/toasts.ts';
import type { KeyValue } from '../lib/take-store.ts';
import { idbDelete, idbGet, idbSet, idbSweep } from '../pwa/idb.ts';
import { dataUrlToBlob } from './bridge.ts';
import { sendDirect } from './direct.ts';
import { bridge } from '../lib/platform.ts';
import { announceSent, notSentLine } from './delivery.ts';
import { FEEDBACK_AUDIO_MAX } from '../../shared/model/feedback-delivery.ts';
import { CRASH_ONLY_TEXT, EMPTY_DRAFT, UNTRANSCRIBED_TEXT, feedbackDraft, isEmptyDraft } from './draft.ts';
import type { DraftKind, DraftPlace, FeedbackDraft } from './draft.ts';
import { REPORT_IMAGE_NAME } from './paint.ts';
import type { RecordedTake } from './recording.ts';

const ENTRY_PREFIX = 'feedback:';
const DRAFT_KEY = 'feedback-draft';
/** A report that waits in this page is tried again this often, besides every (re)connect (upstream 24.11.2026). */
export const FLUSH_EVERY_MS = 60_000;
/** A report that could not go for a month is no longer worth sending. */
export const OUTBOX_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** The draft is kept this long after the last change (typing does not write every key). */
export const DRAFT_SAVE_MS = 400;

/** One report on its way to the PC. */
export interface OutboxEntry {
  clientId: string;
  /** When the person sent it (epoch ms). */
  at: number;
  /** feedback.send follows feedback.create (the button said Send); false: only saved on the PC (Save). */
  send: boolean;
  text: string;
  /** AF-003 (Autark-Plus): Bug or Idea, chosen in the form (absent in an entry kept by an older build: a bug). */
  kind?: DraftKind;
  where: DraftPlace;
  /** Where it was written (client.ts). */
  client: string;
  /** The report's one image (the flattened JPEG data URL). */
  image?: string;
  audio: readonly RecordedTake[];
  clientDiagnostics?: string;
  /** feedback.create answered: only feedback.send is left. */
  reportId?: string;
}

export type ReportLine = Pick<FeedbackReport, 'id' | 'status'> & Partial<Pick<FeedbackReport, 'receiptId'>>;

/** What one delivery did: sent (confirmed), saved on the PC (not sent), held in this page, or refused as invalid. */
export type Outcome =
  | { kind: 'sent' | 'saved'; report: ReportLine; error?: unknown }
  | { kind: 'held'; error?: unknown }
  | { kind: 'refused'; error: unknown };

type CreateParams = ParamsOf<'feedback.create'>;
type CreateFiles = { screenshotFileId?: string; audioFileIds?: string[] };

export interface OutboxDeps {
  /** This page's storage (null: memory only). */
  kv: KeyValue | null;
  create(params: CreateParams): Promise<FeedbackReport>;
  send(id: string): Promise<FeedbackReport>;
  /** Uploads a file; its file id. */
  upload(blob: Blob, name: string): Promise<string>;
  /** Straight to the team (direct.ts sendDirect): the sent line, null when this page cannot (the PC sends). */
  direct?(entry: OutboxEntry): Promise<ReportLine | null>;
  /** The link to the PC is open now. */
  online(): boolean;
  now(): number;
}

/**
 * The report never goes, however often: the PC answered that it is invalid or not this device's to file, or this page
 * itself failed on it while the link was up (an unreadable stored file).
 */
function refusedForGood(error: unknown, online: boolean): boolean {
  if (error instanceof RpcError) return error.code === 'bad_request' || error.code === 'forbidden';
  return online;
}

function validEntry(value: unknown): value is OutboxEntry {
  const entry = value as Partial<OutboxEntry> | null;
  return !!entry && typeof entry.clientId === 'string' && typeof entry.at === 'number' && typeof entry.text === 'string' && Array.isArray(entry.audio);
}

/** A refused report's content as a draft again (its words, image and attachments). */
export function draftOf(entry: OutboxEntry): FeedbackDraft {
  const words = entry.text === UNTRANSCRIBED_TEXT || entry.text === CRASH_ONLY_TEXT ? '' : entry.text;
  return {
    ...EMPTY_DRAFT, text: words, shot: entry.image ?? null, withShot: true, where: entry.where, audio: [...entry.audio],
    ...(entry.kind ? { kind: entry.kind } : {}),
    ...(entry.clientDiagnostics ? { diagnostics: entry.clientDiagnostics } : {}),
  };
}

/** A new client id (≤ 64 characters; Web Crypto works on plain http too, randomUUID does not). */
export function newClientId(now: number = Date.now()): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return `fc-${now.toString(36)}-${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export class FeedbackOutbox {
  private readonly deps: OutboxDeps;
  private readonly memory = new Map<string, OutboxEntry>();
  private readonly busy = new Set<string>();
  private flushing: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: OutboxDeps) {
    this.deps = deps;
  }

  /** Keeps an entry (memory at once, storage when it can) – before anything goes out. */
  put(entry: OutboxEntry): Promise<void> {
    this.memory.set(entry.clientId, entry);
    return this.serial(() => this.deps.kv?.set(ENTRY_PREFIX + entry.clientId, entry));
  }

  /** The entries waiting, oldest first; those older than OUTBOX_MAX_AGE_MS are deleted. */
  async pending(): Promise<OutboxEntry[]> {
    const all = new Map(this.memory);
    const stored = await this.serial(() => this.deps.kv?.values(ENTRY_PREFIX)) ?? [];
    for (const value of stored) if (validEntry(value) && !all.has(value.clientId)) all.set(value.clientId, value);
    const now = this.deps.now();
    const live: OutboxEntry[] = [];
    for (const entry of all.values()) {
      if (now - entry.at > OUTBOX_MAX_AGE_MS) await this.remove(entry.clientId);
      else live.push(entry);
    }
    return live.sort((a, b) => a.at - b.at);
  }

  /** Uploads and files one entry (see the header); never two deliveries of the same entry at once. */
  async deliver(entry: OutboxEntry): Promise<Outcome> {
    if (this.busy.has(entry.clientId)) return { kind: 'held' };
    this.busy.add(entry.clientId);
    try {
      if (entry.send && !entry.reportId && this.deps.direct) {
        try {
          const sent = await this.deps.direct(entry);
          if (sent) { await this.remove(entry.clientId); return { kind: 'sent', report: sent }; }
        } catch (error) {
          if (!this.deps.online()) return { kind: 'held', error }; // no way out now: it waits here and goes later
        } // refused or no connection from here while the PC is there: the PC tries
      }
      if (!this.deps.online()) return { kind: 'held' };
      let report: ReportLine | undefined;
      let id = entry.reportId;
      if (!id) {
        let created: FeedbackReport;
        try {
          created = await this.deps.create(this.params(entry, await this.files(entry)));
        } catch (error) {
          if (!refusedForGood(error, this.deps.online())) return { kind: 'held', error };
          await this.remove(entry.clientId);
          return { kind: 'refused', error };
        }
        report = created;
        id = created.id;
        if (!entry.send) { await this.remove(entry.clientId); return { kind: 'saved', report }; }
        await this.put({ ...entry, reportId: id });
      }
      try {
        const sent = await this.deps.send(id);
        await this.remove(entry.clientId);
        return { kind: sent.status === 'sent' ? 'sent' : 'saved', report: sent };
      } catch (error) {
        if (!this.deps.online()) return { kind: 'held', error }; // the link went away: the answer never came
        await this.remove(entry.clientId); // the PC answered: it holds the report (Settings › Feedback, Send again)
        return { kind: 'saved', report: report ?? { id, status: 'local' }, error };
      }
    } finally {
      this.busy.delete(entry.clientId);
    }
  }

  /** Delivers the waiting entries, oldest first; the first held one ends the round (the PC is still away). */
  flush(onOutcome: (outcome: Outcome, entry: OutboxEntry) => void): Promise<void> {
    this.flushing ??= (async () => {
      try {
        for (const entry of await this.pending()) {
          if (this.busy.has(entry.clientId)) continue; // on its way already (the form's own Send)
          const outcome = await this.deliver(entry);
          if (outcome.kind === 'held') return;
          onOutcome(outcome, entry);
        }
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }

  async remove(clientId: string): Promise<void> {
    this.memory.delete(clientId);
    await this.serial(() => this.deps.kv?.remove(ENTRY_PREFIX + clientId));
  }

  // ---------------------------------------------------------------- the kept draft

  saveDraft(draft: FeedbackDraft): Promise<void> {
    return this.serial(() => (isEmptyDraft(draft) ? this.deps.kv?.remove(DRAFT_KEY) : this.deps.kv?.set(DRAFT_KEY, { at: this.deps.now(), draft })));
  }

  async loadDraft(): Promise<FeedbackDraft | undefined> {
    const value = await this.serial(() => this.deps.kv?.get(DRAFT_KEY)) as { at?: unknown; draft?: Partial<FeedbackDraft> } | undefined;
    const draft = value?.draft;
    if (!draft || typeof value.at !== 'number' || this.deps.now() - value.at > OUTBOX_MAX_AGE_MS || typeof draft.text !== 'string') return undefined;
    const kept: FeedbackDraft = { ...EMPTY_DRAFT, ...draft, audio: Array.isArray(draft.audio) ? draft.audio : [], marks: Array.isArray(draft.marks) ? draft.marks : [] };
    return isEmptyDraft(kept) ? undefined : kept;
  }

  // ---------------------------------------------------------------- internals

  /** feedback.create's params (upstream sends no kind, feedback 16.11.2026; AF-003 in Autark-Plus: the form's Bug or Idea). */
  private params(entry: OutboxEntry, files: CreateFiles): CreateParams {
    return {
      text: entry.text, clientId: entry.clientId, client: entry.client, ...files,
      ...(entry.kind ? { kind: entry.kind } : {}),
      ...(entry.where.view ? { view: entry.where.view } : {}),
      ...(entry.where.conversationId ? { conversationId: entry.where.conversationId } : {}),
      ...(entry.clientDiagnostics ? { clientDiagnostics: entry.clientDiagnostics } : {}),
    };
  }

  /** Uploaded again on every try: a file of an earlier try may be gone. */
  private async files(entry: OutboxEntry): Promise<CreateFiles> {
    const files: CreateFiles = {};
    if (entry.image) files.screenshotFileId = await this.deps.upload(dataUrlToBlob(entry.image), REPORT_IMAGE_NAME);
    const audio = entry.audio.slice(0, FEEDBACK_AUDIO_MAX);
    if (audio.length) {
      files.audioFileIds = [];
      for (const [index, take] of audio.entries()) {
        files.audioFileIds.push(await this.deps.upload(take.blob, `feedback-recording-${index + 1}.${take.mime === 'audio/mp4' ? 'm4a' : 'webm'}`));
      }
    }
    return files;
  }

  /** Storage calls one after another; storage trouble keeps nothing there and never fails a report. */
  private serial<T>(task: () => Promise<T> | T | undefined): Promise<T | undefined> {
    const run = this.queue.then(task, task).then((value) => value, () => undefined);
    this.queue = run;
    return run;
  }
}

/**
 * Which way a Send takes from this page (OutboxDeps.direct): a phone or a browser always seals it itself; the desktop
 * window (`window`) leaves it to its runtime while that link is open (null: the runtime files it and keeps it on the PC)
 * and seals it itself when the link is away – it never waits for a runtime (upstream e9ae38bb, Plus route).
 */
export function directRoute(window: boolean, linkOpen: () => boolean, send: (entry: OutboxEntry) => Promise<ReportLine | null>): (entry: OutboxEntry) => Promise<ReportLine | null> {
  return async (entry) => (window && linkOpen() ? null : send(entry));
}

/** This page's IndexedDB as the store underneath. */
const pageStorage: KeyValue = {
  get: (key) => idbGet(key),
  set: (key, value) => idbSet(key, value),
  remove: (key) => idbDelete(key),
  values: async (prefix) => {
    const out: unknown[] = [];
    await idbSweep(prefix, (value) => { out.push(value); return false; }); // a read: nothing is deleted
    return out;
  },
};

const online = (): boolean => rpc.status.peek() === 'open';

/** This page's outbox. */
export const feedbackOutbox = new FeedbackOutbox({
  kv: typeof indexedDB === 'undefined' ? null : pageStorage,
  create: (params) => rpc.call('feedback.create', params),
  send: (id) => rpc.call('feedback.send', { id }),
  // every page can seal itself; the window only while the link to its runtime is away (directRoute)
  direct: directRoute(Boolean(bridge), online, (entry: OutboxEntry) => sendDirect(entry)),
  upload: async (blob, name) => (await uploadRef(blob, name)).id,
  online,
  now: () => Date.now(),
});

/** What the person learns of a report delivered while the form was not watching (the status line). */
export function announce(outcome: Outcome, entry?: OutboxEntry): void {
  if (outcome.kind === 'sent') { announceSent(outcome.report); return; }
  if (outcome.kind === 'saved') { pushToast({ title: 'Feedback saved on your PC', body: outcome.error === undefined ? undefined : notSentLine(outcome.error) }); return; }
  if (outcome.kind === 'refused') {
    if (entry && isEmptyDraft(feedbackDraft.peek())) feedbackDraft.value = draftOf(entry);
    pushToast({ title: 'Feedback was not accepted', body: `${errorText(outcome.error)} It is back in the feedback form.`, tone: 'error' });
  }
}

/** Delivers what waits in this page now (the next connect does it again). */
export function flushFeedback(): Promise<void> {
  return feedbackOutbox.flush(announce);
}

let restored: Promise<void> | null = null;

/**
 * Installed once by the feedback menu's host (the shell and the "only My day" screen): restores a kept draft into an
 * empty one, keeps the draft from then on, and flushes the waiting reports now and after every (re)connect. Resolves
 * once the kept draft is back (what joins the draft – a crash report – waits for it, so it is never written over).
 */
export function startFeedbackOutbox(): Promise<void> {
  if (restored) return restored;
  restored = (async () => {
    const kept = await feedbackOutbox.loadDraft();
    if (kept && isEmptyDraft(feedbackDraft.peek())) feedbackDraft.value = kept;
    let timer: ReturnType<typeof setTimeout> | undefined;
    effect(() => {
      const draft = feedbackDraft.value;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => { timer = undefined; void feedbackOutbox.saveDraft(draft); }, DRAFT_SAVE_MS);
    });
  })();
  rpc.onOpen(() => { void flushFeedback(); });
  if (typeof window !== 'undefined') window.addEventListener('online', () => { void flushFeedback(); });
  if (typeof setInterval === 'function') setInterval(() => { void flushFeedback(); }, FLUSH_EVERY_MS);
  void flushFeedback();
  return restored;
}
