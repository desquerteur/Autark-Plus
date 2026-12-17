// Chooses a chat's lead agent: the one that answers a person's un-addressed group message when no
// responder pick decides (B-050 round 4: an agent's then wakes nobody) and picks an owner for team tasks. Order: explicit choice → a clear project lead in a person’s group → a manager among the members → the creating
// agent → the most senior agent (shortest chain of command) → the first agent.
// Owns: that rule only. Never: writes to the DB (the chat service stores the member role).

import type { OrgService, RuntimeServices } from '../contracts.ts';
import { currentLead, PROJECTS_NS, projectId, type ProjectRecord } from '../projects/service.ts';
import { KvRepo } from '../store/kv.ts';

export type ProjectHomes = Pick<RuntimeServices, 'db'> & Partial<Pick<RuntimeServices, 'agentCore'>>;

/** #127: only one visible home project among the members. No folder scans or changes to the roster. */
function projectLead(ids: string[], deps: ProjectHomes, org: OrgService): string | undefined {
  const homes = deps.agentCore?.homes;
  if (!homes) return undefined;
  try {
    const kv = new KvRepo(deps.db);
    let project: string | undefined;
    let record: ProjectRecord | undefined;
    const members: Array<{ id: string }> = [];
    for (const id of ids) {
      const member = org.get(id);
      if (!member || member.archivedAt !== undefined) continue;
      const folder = homes.stored(id);
      if (!folder) continue;
      const key = projectId(folder);
      if (key !== project) {
        const candidate = kv.get<ProjectRecord>(PROJECTS_NS, key);
        if (candidate?.hidden) continue;
        if (project) return undefined;
        project = key;
        record = candidate;
      }
      members.push({ id });
    }
    return currentLead(record, members) ?? (members.length === 1 ? members[0].id : undefined);
  } catch { return undefined; } // unknown project context: use the original rule
}

export function pickLead(input: { agentIds: string[]; createdBy: string; explicit?: string; org?: OrgService; projects?: ProjectHomes }): string | undefined {
  const { agentIds, createdBy, explicit, org } = input;
  if (!agentIds.length) return undefined;
  if (explicit && agentIds.includes(explicit)) return explicit;
  if (agentIds.length === 1) return agentIds[0];
  if (org) {
    const project = input.projects && projectLead(agentIds, input.projects, org);
    if (project) return project;
    // A manager of another member, or an agent in manager mode.
    const managerOfMember = agentIds.find(id => agentIds.some(other => other !== id && org.get(other)?.managerId === id));
    if (managerOfMember) return managerOfMember;
    const managerMode = agentIds.find(id => org.get(id)?.mode === 'manager');
    if (managerMode) return managerMode;
  }
  if (agentIds.includes(createdBy)) return createdBy;
  if (org) {
    const depth = (id: string) => {
      try { return org.managers(id).length; } catch { return Number.MAX_SAFE_INTEGER; }
    };
    return [...agentIds].sort((a, b) => depth(a) - depth(b))[0];
  }
  return agentIds[0];
}
