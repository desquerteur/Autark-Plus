// Left rail: global destinations in the order of the phone tabs (by default My day – the person's own day, also the
// 'home' route, with the For-you badge – · Work – the task center – · Chats · Projects – AF-018 – · Schedules – #20 –
// · Team; feedback 20031F6D, Plus #49: the person arranges them by drag, Alt+Arrow or the right-click menu,
// rail-order.ts) and, from the bottom up, Profile → weekly quotas → Update (only when relevant).
// Owns: rail layout and destination highlighting. Never: sidebar content or the order rule (nav-order.ts, rail-order.ts).

import { IconButton } from '../lib/ui.tsx';
import type { IconName } from '../lib/ui.tsx';
import { forYouCount, route } from '../lib/store.ts';
import { navigate } from '../lib/router.ts';
import type { RouteView } from '../lib/router.ts';
import { useContextMenu } from '../lib/context-menu.tsx';
import { DESTINATIONS } from '../lib/vocab.ts';
import { openChats } from './navigation.ts';
import type { RailKey } from './nav-order.ts';
import { dropSide, isDragged, navDrag, navMenu, navOrder, onNavKey } from './rail-order.ts';
import { UpdateButton } from './UpdateButton.tsx';
import { QuotaRail } from './QuotaRail.tsx';
import { ProfileButton } from './ProfileMenu.tsx';
import { SidebarToggle } from './WindowBar.tsx';

interface Destination {
  icon: IconName;
  views: RouteView[];
  open: () => void;
}

const destinations: Readonly<Record<RailKey, Destination>> = {
  day: { icon: 'sun', views: ['home', 'day'], open: () => navigate({ view: 'day' }) },
  tasks: { icon: 'list-checks', views: ['tasks'], open: () => navigate({ view: 'tasks' }) },
  chats: { icon: 'chat-circle', views: ['chats', 'chat'], open: openChats },
  projects: { icon: 'folders', views: ['projects'], open: () => navigate({ view: 'projects' }) }, // AF-018
  schedules: { icon: 'alarm', views: ['schedules'], open: () => navigate({ view: 'schedules' }) }, // #20
  team: { icon: 'users-three', views: ['team'], open: () => navigate({ view: 'team' }) },
};

/** One destination: its button, My day's For-you badge, the drag and the right-click menu (rail-order.ts). */
function RailItem(props: { id: RailKey }) {
  const { id } = props;
  const destination = destinations[id];
  const current = destination.views.includes(route.value.view);
  const badge = id === 'day' ? forYouCount.value : 0;
  const menu = useContextMenu(() => navMenu(id));
  const side = dropSide(id);
  return (
    <div class={`rail-item${side ? ` drop-${side}` : ''}${isDragged(id) ? ' dragging' : ''}`} data-nav={id} data-tour={RAIL_TOUR[id]} {...menu} {...navDrag(id)}>
      <IconButton
        icon={destination.icon}
        label={DESTINATIONS[id]}
        pressed={current}
        aria-current={current ? 'page' : undefined}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        onClick={destination.open}
        onKeyDown={(event) => onNavKey(id, event)}
      />
      {badge > 0 && <span class="rail-badge tabular" aria-label={`${badge} in ${DESTINATIONS.day}`}>{badge > 99 ? '99+' : badge}</span>}
    </div>
  );
}

/** AF-002: the spotlight tour's names of the rail buttons (tour/spotlight-steps.ts). */
const RAIL_TOUR: Readonly<Record<RailKey, string>> = { day: 'my-day', tasks: 'tasks', chats: 'chats', projects: 'projects', schedules: 'schedules', team: 'team' };

export function Rail() {
  return (
    <nav class="rail" aria-label="Main">
      <div class="rail-header"><SidebarToggle /></div>
      <div class="rail-top">
        {navOrder.value.map((id) => <RailItem key={id} id={id} />)}
      </div>
      <div class="rail-bottom">
        <UpdateButton />
        <QuotaRail />
        <ProfileButton />
      </div>
    </nav>
  );
}
