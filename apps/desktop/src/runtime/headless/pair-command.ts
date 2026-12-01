// AF-025: `runtime-cli pair [--data <dir>]` (`autark-headless pair`): a new pairing link and code from the headless
// runtime that runs on this data folder. Since upstream 0.3.18 a pairing link is the person's own step (security/rpc-map.ts
// PERSON_ONLY pwa.link): the command no longer fetches one with runtime.json's owner token – any agent's shell could do
// the same. It drops a request (pair-request.ts) and the runtime prints the new link and code to its own console
// (the terminal it runs in, or `journalctl -u autark` for the system service); this command never sees the code.
// The system service's folder belongs to its own user, so the wrapper runs this as that user.
// Owns: the command's flow and exit code. Never: prints the owner token or a pairing code, or pairs anything.

import { processAlive, readRuntimeNote, type RuntimeNote } from './local-runtime.ts';
import { flagValue, headlessDataDir, type HeadlessEnv } from './options.ts';
import { requestPair } from './pair-request.ts';

export interface PairIo extends HeadlessEnv {
  print(line: string): void;
  error(line: string): void;
  now(): number;
  /** Defaults: runtime.json of the folder, process.kill(pid, 0), the request file. */
  note?(dataDir: string): RuntimeNote | undefined;
  alive?(pid: number): boolean;
  request?(dataDir: string): Promise<boolean>;
}

/** Asks the running runtime for a new pairing on its console; 0 when it took the request, 1 when none runs or it did not answer. */
export async function pairCommand(argv: readonly string[], io: PairIo): Promise<number> {
  const dataDir = flagValue(argv, 'data') ?? headlessDataDir(io);
  const note = (io.note ?? readRuntimeNote)(dataDir);
  if (!note || (note.pid !== undefined && !(io.alive ?? processAlive)(note.pid))) {
    io.error(`No running Autark found in ${dataDir}. Start it first (systemctl start autark, or autark-headless run), or pass --data <folder>.`);
    return 1;
  }
  let taken = false;
  try { taken = await (io.request ?? requestPair)(dataDir); } catch (error) {
    io.error(`Could not ask the running Autark for a new pairing: ${error instanceof Error ? error.message.split(note.token).join('[token]') : String(error)}`);
    return 1;
  }
  if (!taken) {
    io.error(`The Autark running in ${dataDir} did not take the request. Is it a headless runtime of this version? Restarting it shows a new pairing while nothing is paired yet.`);
    return 1;
  }
  io.print('A new pairing link and code are now on the Autark console – the terminal it runs in, or for the system service: journalctl -u autark -n 20');
  io.print('They are shown there only, never to the command that asked (a pairing link is the person\'s own step).');
  return 0;
}
