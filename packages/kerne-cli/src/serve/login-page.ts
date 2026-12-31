// serve's login page: one form, posted to /login, with a button that shows the password typed. It stands alone (no
// file of the viewer's build, which a client not logged in isn't served), in the viewer's colours, light or dark as
// the device asks.

/** What the login page shows. */
export interface LoginPageOptions {
  /** Whether users log in by name (else one password, and no name field). */
  names: boolean;
  /** Why the login just posted was refused, in words (a refusal's message), where one was. */
  problem?: string;
}

const escaped = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The login page's HTML. */
export function loginPage(o: LoginPageOptions): string {
  const name = o.names ? `<label for="user">Name</label>
<input id="user" name="user" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false"
  required autofocus>
` : '';
  const problem = o.problem !== undefined ? `<p id="problem" role="alert">${escaped(o.problem)}</p>
` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>kerne: log in</title>
<style>
:root { --bg: #f2f2f2; --card: #fff; --fg: #1c1c1c; --dim: #666; --line: #c8c8c8; --accent: #ff9a2e;
  --problem: #b3261e; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #1b1b1b; --card: #262626; --fg: #e6e6e6; --dim: #a0a0a0; --line: #4a4a4a; --problem: #ff8a80; }
}
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--bg);
  color: var(--fg); font: 16px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { width: 100%; max-width: 340px; padding: 24px; background: var(--card); border: 1px solid var(--line);
  border-radius: 10px; }
h1 { margin: 0 0 4px; font-size: 22px; font-weight: 600; }
h1 span { color: var(--accent); }
main > p { margin: 0 0 18px; color: var(--dim); font-size: 14px; }
label { display: block; margin: 14px 0 4px; font-size: 14px; color: var(--dim); }
input { width: 100%; min-width: 0; padding: 9px 10px; font: inherit; color: inherit; background: var(--bg);
  border: 1px solid var(--line); border-radius: 6px; }
input:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.row { display: flex; gap: 6px; }
button { padding: 9px 12px; font: inherit; color: inherit; background: var(--bg); border: 1px solid var(--line);
  border-radius: 6px; cursor: pointer; }
#show { flex: none; min-width: 4.2em; font-size: 14px; }
#go { width: 100%; margin-top: 20px; color: #1c1c1c; background: var(--accent); border-color: var(--accent);
  font-weight: 600; }
#problem { margin: 14px 0 0; color: var(--problem); font-size: 14px; }
</style>
</head>
<body>
<main>
<h1><span>k</span>erne</h1>
<p>Log in to this server's session.</p>
<form method="post" action="/login">
${name}<label for="password">Password</label>
<div class="row">
<input id="password" name="password" type="password" autocomplete="current-password" autocapitalize="none"
  autocorrect="off" spellcheck="false" required${o.names ? '' : ' autofocus'}>
<button type="button" id="show" aria-controls="password" aria-pressed="false">Show</button>
</div>
${problem}<button id="go">Log in</button>
</form>
</main>
<script>
const password = document.getElementById('password'), show = document.getElementById('show');
show.addEventListener('click', () => {
  const shown = password.type === 'password';
  password.type = shown ? 'text' : 'password';
  show.textContent = shown ? 'Hide' : 'Show';
  show.setAttribute('aria-pressed', String(shown));
  password.focus();
});
</script>
</body>
</html>
`;
}
