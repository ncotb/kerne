// serve's login page: one form, posted to /login, with a button that shows the password typed. It stands alone (no
// file of the viewer's build, which a client not logged in isn't served), so it holds the viewer's colours
// (kerne-gui's index.html: the view behind, a dialog's panel, inputs and buttons) for light and dark, as the device
// asks, and the viewer's icon (kerne-gui's public/icon.svg, the tree's part cube).

/** What the login page shows. */
export interface LoginPageOptions {
  /** Whether users log in by name (else one password, and no name field). */
  names: boolean;
  /** Why the login just posted was refused, in words (a refusal's message), where one was. */
  problem?: string;
}

/** The viewer's icon's paths (viewBox 0 0 64 64), stroked by the page's own colours. */
const CUBE = '<g fill="none" stroke-width="4.5" stroke-linejoin="round" stroke-linecap="round">'
  + '<path d="M32 5.44L55 18.72V45.28L32 58.56L9 45.28V18.72Z"/><path d="M9 18.72L32 32L55 18.72M32 32V58.56"/></g>';

/** The icon as a file of its own, for the tab: its lines darker on light schemes, lighter on dark ones. */
const FAVICON = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
  + '<style>g { stroke: #4f6a84 } @media (prefers-color-scheme: dark) { g { stroke: #a9c1d8 } }</style>' + CUBE
  + '</svg>');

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
<link rel="icon" href="${FAVICON}">
<style>
:root { --view-bg: #ffffff; --panel-bg: #f4f4f4; --panel-fg: #222; --panel-border: #c4c4c4; --dim: #666;
  --input-fg: #111; --input-bg: #fff; --border: #bbb; --button-bg: #e8e8e8; --button-hover: #dcdcdc;
  --link: #1a5fb4; --problem: #c62828; --icon: #4f6a84; }
@media (prefers-color-scheme: dark) {
  :root { --view-bg: #404040; --panel-bg: #1f1f1f; --panel-fg: #ddd; --panel-border: #111; --dim: #aaa;
    --input-fg: #eee; --input-bg: #2a2a2a; --border: #555; --button-bg: #333; --button-hover: #3c3c3c;
    --link: #8ab4f8; --problem: #ff6b6b; --icon: #a9c1d8; }
}
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--view-bg);
  color: var(--panel-fg); font: 16px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { width: 100%; max-width: 340px; padding: 20px 24px 24px; background: var(--panel-bg);
  border: 1px solid var(--panel-border); border-radius: 6px; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35); }
h1 { display: flex; align-items: center; gap: 10px; margin: 0 0 4px; font-size: 22px; font-weight: 600; }
h1 svg { width: 30px; height: 30px; stroke: var(--icon); }
main > p { margin: 0 0 18px; color: var(--dim); font-size: 14px; }
label { display: block; margin: 14px 0 4px; font-size: 14px; color: var(--dim); }
input { width: 100%; min-width: 0; padding: 8px 9px; font: inherit; color: var(--input-fg);
  background: var(--input-bg); border: 1px solid var(--border); border-radius: 3px; }
input:focus-visible, button:focus-visible { outline: 2px solid var(--link); outline-offset: 1px; }
.row { display: flex; gap: 6px; }
button { padding: 8px 14px; font: inherit; color: var(--panel-fg); background: var(--button-bg);
  border: 1px solid var(--border); border-radius: 3px; cursor: pointer; }
button:hover { background: var(--button-hover); }
#show { flex: none; min-width: 4.2em; font-size: 14px; }
#go { width: 100%; margin-top: 20px; font-weight: 600; }
#problem { margin: 14px 0 0; color: var(--problem); font-size: 14px; }
</style>
</head>
<body>
<main>
<h1><svg viewBox="0 0 64 64" aria-hidden="true">${CUBE}</svg>kerne</h1>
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
