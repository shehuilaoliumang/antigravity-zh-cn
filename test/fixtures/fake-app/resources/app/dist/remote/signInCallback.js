// Synthetic stub for test fixture only.
const SIGNED_IN = page('You have successfully authenticated.', 'You can close this tab and return to Antigravity.');
function unreachablePage(host) {
  return page("Sign-in didn't finish", `Antigravity couldn't reach ${host} to finish signing in. ` +
        'Sign in again from Antigravity.');
}
