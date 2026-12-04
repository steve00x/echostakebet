// The game's back arrow: return to the page you came from, like the phone's back
// button. Old match pages are skipped (they'd show a finished game), and with no
// in-app history (opened from a link or a notification) it goes to the Pool lobby.
import type { Router } from 'vue-router';

export function goBack(router: Router) {
  const back = (window.history.state as { back?: string | null } | null)?.back;
  if (back && !back.startsWith('/pool/match/')) router.back();
  else void router.push('/pool');
}
