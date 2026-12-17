// The person's unsent lines at the end of a chat (pending-sends.ts): the own bubble as it will
// stand, with a clock while it is on its way. Sent while dictating, it shows the typed text and the words heard so far
// ("Transcribing…"), so the chat is never empty between the tap and the stored message (owner 24.11.2026). A failed line
// says so, with Send again (the retry keeps the whole send).
// Owns: those bubbles. Never: sending (composer/send.ts) or deciding which still show (receipts.ts).

import { useState } from 'preact/hooks';
import type { Message } from '../../shared/model/chat.ts';
import { Icon } from '../lib/ui.tsx';
import { time } from '../lib/format.ts';
import { pendingSends, unsentLines, type PendingSend } from './pending-sends.ts';
import { keysIn, maskedBody } from './message-keys.ts';
import { resendPending } from './composer/send.ts';
import { redactText } from '../../shared/secrets/redact-text.ts';
import { session } from '../lib/session.ts';
import { systemInfo } from '../lib/store.ts';
import { rpc } from '../lib/rpc.ts';
import { decideHeld, held, reviewOpen } from './outbox.ts';
import { ReceiptMark } from './Receipt.tsx';

/** The words a line shows: while transcribing, the typed text and the take's words heard so far. */
function shownText(line: PendingSend): string {
  const body = [line.body, line.preview?.()].filter(Boolean).join(' ');
  return maskedBody(body, keysIn({ kind: 'text', body }));
}

function PendingLine(props: { line: PendingSend }) {
  const { line } = props;
  const [busy, setBusy] = useState(false);
  const waiting = held.value.find(l => l.clientId === line.clientId);
  const text = line.deviceId && (!waiting || waiting.memoryOnly) ? redactText(shownText(line)) : shownText(line);
  const earlier = waiting && held.value.find(l => l.deviceId === waiting.deviceId && l.params.conversationId === line.conversationId) !== waiting;
  const again = async () => { setBusy(true); await resendPending(line.clientId); setBusy(false); };
  return (
    <article class={`message human pending-line state-${line.state}`} data-pending-id={line.clientId} aria-busy={waiting ? !!waiting.busy : line.state !== 'failed'}>
      <div class="message-content">
        {text ? <div class="md pending-text">{text}</div> : null}
        {line.attachments.length > 0 && (
          <div class="pending-files">{line.attachments.map((file) => <span key={file.fileId} class="pending-file"><Icon name="paperclip" size={12} />{file.name}</span>)}</div>
        )}
        {!text && !line.attachments.length && <div class="pending-text muted">{line.state === 'transcribing' ? 'Transcribing…' : ' '}</div>}
      </div>
      {waiting && !waiting.busy && (
        <div class="message-failure state-stopped" role="status">
          {!waiting.refused && <span>{rpc.status.value !== 'open' ? 'Waiting for the PC' : waiting.review ? 'Waiting for your decision' : earlier ? 'Waiting for an earlier message' : 'Waiting for the PC'}</span>}
          {waiting.memoryOnly && <span>Memory only · Lost when this app closes</span>}
          {waiting.review && rpc.status.value === 'open' && <button type="button" class="text-button" onClick={() => { reviewOpen.value = true; }}>Review</button>}
          <button type="button" class="text-button" onClick={() => void decideHeld([line.clientId], 'delete')}>Delete</button>
        </div>
      )}
      {line.state === 'failed' && (
        <div class="message-failure state-failed" role="status">
          <Icon name="warning-circle" size={14} />
          <span>{line.error ? `Not confirmed: ${line.error}` : 'Not confirmed'}</span>
          <button type="button" class="text-button" disabled={busy} onClick={() => void again()}>Send again</button>
        </div>
      )}
      <div class="message-actions">
        {line.state === 'transcribing' && (text || line.attachments.length > 0) && <span class="pending-note">Transcribing…</span>}
        <time class="tabular" dateTime={new Date(line.createdAt).toISOString()}>{time(line.createdAt)}</time>
        <ReceiptMark state={line.state} />
      </div>
    </article>
  );
}

/** The unsent lines of `conversationId` that its loaded `list` does not hold yet. */
export function PendingMessages(props: { conversationId: string; list: readonly Message[] }) {
  const lines = unsentLines(pendingSends.value.filter(line => line.conversationId === props.conversationId
    && (!line.deviceId || (session.value?.kind === 'device' && line.deviceId === systemInfo.value?.deviceId))), props.list);
  if (!lines.length) return null;
  return <>{lines.map((line) => <PendingLine key={line.clientId} line={line} />)}</>;
}
