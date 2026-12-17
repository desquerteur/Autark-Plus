// #121: one review for all old lines. Closing it is not consent. The action always names the visible ids.
// Owns: the review dialog and its actions. Never: decides who may send, or persists a choice.
import { useState } from 'preact/hooks';
import { Button, Dialog, DialogActions } from '../lib/ui.tsx';
import { fullDate } from '../lib/format.ts';
import { chatTitle } from '../lib/chat-face.tsx';
import { conversationMap } from '../lib/store.ts';
import { redactText } from '../../shared/secrets/redact-text.ts';
import { decideHeld, held, reviewLines, reviewOpen } from './outbox.ts';

export function OutboxReview() {
  const [busy, setBusy] = useState(false);
  const lines = reviewLines.value;
  const close = () => { reviewOpen.value = false; };
  const act = async (ids: string[], action: 'send' | 'delete') => {
    if (busy) return;
    setBusy(true);
    try { await decideHeld(ids, action); } finally { setBusy(false); }
  };
  const ids = lines.map(l => l.clientId);
  return (
    <Dialog open={reviewOpen.value && !!lines.length} onClose={close} title="Send waiting messages?" width={500} class="outbox-review">
      <p>These messages are over three hours old. Close to leave them on this phone. Newer messages in each chat wait their turn.</p>
      {lines.map(l => {
        const chat = conversationMap.value.get(l.params.conversationId);
        const first = held.value.find(item => item.deviceId === l.deviceId && item.params.conversationId === l.params.conversationId);
        return (
          <section class="outbox-entry" key={l.clientId}>
            <strong>{chat ? chatTitle(chat) : l.params.conversationId}</strong>
            <time class="muted" dateTime={new Date(l.createdAt).toISOString()}>{fullDate(l.createdAt)}</time>
            <div class="outbox-body">{l.memoryOnly ? redactText(l.params.body) : l.params.body}</div>
            {l.memoryOnly && <small>Memory only · Lost when this app closes</small>}
            {first !== l && <small>Waiting for an earlier message in this chat</small>}
            <div class="outbox-buttons">
              <Button variant="secondary" disabled={busy} onClick={() => void act([l.clientId], 'delete')}>Delete</Button>
              <Button variant="secondary" disabled={busy || first !== l} onClick={() => void act([l.clientId], 'send')}>Send</Button>
            </div>
          </section>
        );
      })}
      <DialogActions>
        <Button variant="secondary" disabled={busy} onClick={() => void act(ids, 'delete')}>Delete all</Button>
        <Button disabled={busy} onClick={() => void act(ids, 'send')}>Send all</Button>
      </DialogActions>
    </Dialog>
  );
}
