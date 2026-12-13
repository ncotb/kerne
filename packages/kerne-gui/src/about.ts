// The About dialog (File's About...): who made the viewer, its license, where its source is; and the model open, its
// file, objects and triangles, with links to its metadata and its errors and warnings; and buttons to mesh the model
// again and to clear the mesh cache.

/// <reference types="vite/client" />

import type { Properties } from '@ncotb/cad-scene';
import { showDialog } from './dialog.ts';
import { showFileDetails } from './file-details.ts';
import { updateText, type UpdateCheck } from './update-check.ts';
import { VERSION } from './version.ts';

export const REPOSITORY = 'https://github.com/ncotb/kerne';

/**
 * Shows it, with the model open (rows of a table, its metadata behind a details link: file-details.ts, and its errors
 * and warnings behind another: `problems`, problems.ts's dialog), if any, and with `updates` Check for updates (only
 * when pressed: update-check.ts), saying whether the server has another version (`updates`' state, shared with the
 * controls' badge) with Reload (`reload`, by default a plain reload); with `client`, a Client details link
 * (client-info.ts's dialog). With `clearCache`, Clear mesh cache (the dialog left open, the button disabled once
 * pressed, its label kept); with a model, Mesh again, which closes it. Resolves when it's closed, with `meshAgain` if
 * that closed it.
 */
export async function showAbout(model?: { rows: [string, string][]; properties: Properties;
  stretched?: string; file?: { name: string; subtree?: string; published?: [string, string][] };
  problems: () => void;
  benchmark?: () => void },
  updates?: UpdateCheck, reload: () => void = () => location.reload(), client?: () => void,
  clearCache?: () => Promise<void>): Promise<'meshAgain' | undefined> {
  const update = document.createElement('p');
  update.className = 'update';
  update.hidden = !updates;
  const text = document.createElement('span');
  const button = (key: string, label: string, f: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset.action = key;
    b.addEventListener('click', f);
    return b;
  };
  // What the last check here found, when it wasn't another version (that's said by the state), or that it's checking.
  let said = '';
  let failed = false;
  let checking = false;
  const show = () => {
    const t = updates && updateText(updates.state);
    text.textContent = checking ? 'Checking...' : failed ? said : t ?? said;
    text.classList.toggle('available', !checking && !failed && !!t);
    text.classList.toggle('failed', !checking && failed);
    reloadButton.hidden = checking || !t;
    reloadButton.disabled = !updates?.state.ready;
  };
  const check = button('checkUpdates', 'Check for updates', () => {
    checking = check.disabled = true;
    show();
    void updates?.check(true).then((r) => {
      // (An error is said even with another version seen, which stays when the server isn't reached: Reload with it.)
      failed = typeof r === 'object';
      said = typeof r === 'object' ? r.error : r === 'same' ? 'This is the latest version.' : '';
      checking = check.disabled = false;
      show();
    });
  });
  const reloadButton = button('reload', 'Reload', reload);
  // The button first and the result beside it (index.html), so the button never moves as the result changes.
  update.append(check, text, reloadButton);
  show();
  // (Another version found ends Checking... before its check resolves, which waits for the worker to download it; a
  // change, by this check or the badge's, replaces an error said.)
  const changed = () => {
    checking = failed = false;
    show();
  };
  updates?.listeners.add(changed);
  try {
    const r = await showDialog({ key: 'about',
      title: 'kerne',
      body: [
        'Views STEP, glTF and 3MF models in the browser: kerne\'s GUI. kerne is a toolkit for working with ' +
          'CAD files, STEP above all, from the command line and in the browser, and the libraries beneath it, in ' +
          'TypeScript. Nothing you open is uploaded.',
        ...(VERSION ? [`Version ${VERSION}.`] : []),
        update,
        'By Marsette Vona and Claude (Anthropic).',
        [{ text: 'Licensed under AGPL-3.0-only, except the OCCT tessellation backend, LGPL-2.1 with the Open ' +
          'CASCADE exception; the demo models (Load Demo or URL...) each under its own, which Model Details names.' },
        // A build has licenses.md beside the page (vite.config.ts); the dev server doesn't.
        ...(import.meta.env.PROD ? [{ text: ' What the viewer bundles, and under which licenses: ' },
          { text: 'licenses.md', href: new URL('licenses.md', document.baseURI).href }, { text: '.' }] : [])],
        // (The libraries' API reference and the documents as PDFs beside the page: a deploy's api/ and pdf/, the dev
        // server's /api/ and /pdf/, both relative.)
        [{ text: 'Source: ' }, { text: REPOSITORY.replace('https://', ''), href: REPOSITORY }, { text: '; the ' +
          'libraries\' ' }, { text: 'API reference', href: new URL('api/', document.baseURI).href },
        { text: '; the ' }, { text: 'documents (PDF)', href: new URL('pdf/', document.baseURI).href }, { text: '.' }],
        ...(client ? [[{ text: 'Client details', action: client, key: 'clientDetails' }]] : []),
        ...(model ? [[{ text: 'Current model (' }, { text: 'details', key: 'modelDetails', action: () =>
          void showFileDetails(model.properties, model.stretched, model.file) }, { text: ', ' },
        { text: 'errors/warnings', action: model.problems, key: 'problems' },
        ...(model.benchmark ? [{ text: ', ' }, { text: 'rendering benchmark', action: model.benchmark,
          key: 'benchmark' }] : []), { text: '):' }], model.rows]
          : ['No model open.']),
      ],
      buttons: [
        ...(model ? [{ label: 'Mesh again', value: 'meshAgain' }] : []),
        // (Disabled once pressed, its label kept, so the row doesn't move on a narrow screen; the status line says
        // it's done, or why not, when the button comes back.)
        ...(clearCache ? [{ label: 'Clear mesh cache', value: 'clear', action: (b: HTMLButtonElement) => {
          b.disabled = true;
          void clearCache().catch(() => { b.disabled = false; });
        } }] : []),
        { label: 'Close', value: 'close', primary: true }],
    });
    return r.button === 'meshAgain' ? 'meshAgain' : undefined;
  } finally {
    updates?.listeners.delete(changed);
  }
}
