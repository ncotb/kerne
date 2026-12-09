// What an address (or a state applied through cadViewer) couldn't use, as data: each problem a record of its kind,
// what tests, automation and the replay compare; its words only from addressProblemText, for the status line.

/** The forms a malformed parameter's value should take, each with its words in addressProblemText. */
export type AddressForm = 'camera' | 'cut' | 'atLeastZero' | 'hexColour' | 'tri' | 'alpha' | 'degreesFromZero' |
  'positiveMm' | 'positiveMillimetres' | 'degreesAboveZero';

export type AddressProblem =
  /** A value not among those the parameter takes. */
  | { kind: 'notOneOf'; param: string; value: string; allowed: readonly string[] }
  /** A value not of the parameter's form (`max`: the form's bound, where it has one). */
  | { kind: 'malformed'; param: string; value: string; form: AddressForm; max?: number }
  /** minAngle= or keepFailing= where tess-kerne doesn't mesh: ignored. */
  | { kind: 'kerneOnly'; param: 'minAngle' | 'keepFailing' }
  /** heal=0 with healOn=, healOff= or healFit=: those ignored. */
  | { kind: 'healOff' }
  /** A fix both in healOn= and healOff=: left as it is. */
  | { kind: 'onAndOff'; fix: string }
  /** profile= other than custom with a deflection: custom. */
  | { kind: 'custom'; profile: string }
  /** model= and url= both given: url= ignored. */
  | { kind: 'modelAndUrl' }
  /** part= or face= ids nothing in the model has. */
  | { kind: 'nothingHas'; param: 'part' | 'face'; ids: number[] }
  /** part= or face= values that aren't STEP ids. */
  | { kind: 'notIds'; param: 'part' | 'face'; values: string[] }
  /** part= or face= with no model to find them in. */
  | { kind: 'noModel' }
  /** A node path that names nothing (hide=, select=, a state's overrides...). */
  | { kind: 'noNode'; path: string }
  /** model= (or url=) neither a URL nor a path within the content root: nothing opened. */
  | { kind: 'notAUrl'; value: string };

/** The problem in words, as the status line says it. */
export function addressProblemText(p: AddressProblem): string {
  switch (p.kind) {
    case 'notOneOf': return `${p.param}: not one of ${p.allowed.join(', ')}: ${p.value}`;
    case 'malformed': return `${p.param}: ${formText(p.form, p.max)}: ${p.value}`;
    case 'kerneOnly': return `${p.param}: only tess-kerne (backend=kerne or fallback=kerne) `
      + `${p.param === 'minAngle' ? 'reads' : 'has'} it: ignored`;
    case 'healOff': return 'heal=0 with healOn, healOff or healFit: ignored';
    case 'onAndOff': return `healOn and healOff: ${p.fix} in both, left as it is`;
    case 'custom': return `profile=${p.profile} with a deflection: custom`;
    case 'modelAndUrl': return 'model and url both given: url ignored';
    case 'nothingHas': return `${p.param}=: nothing has ${p.ids.map((id) => `#${id}`).join(', ')}`;
    case 'notIds': return `${p.param}=: not STEP ids: ${p.values.join(', ')}`;
    case 'noModel': return 'part= and face=: no model to find them in';
    case 'noNode': return `no node at ${p.path}`;
    case 'notAUrl': return `model=${p.value}: not a URL nor a path within the content root`;
  }
}

/** A form's words. */
function formText(form: AddressForm, max?: number): string {
  switch (form) {
    case 'camera': return '10 or 12 numbers expected (position, target, up, height > 0, pan)';
    case 'cut': return '<x|y|z>:<position>[:flip] expected';
    case 'atLeastZero': return 'a number >= 0 expected';
    case 'hexColour': return 'six hex digits expected';
    case 'tri': return '<on or off>:<path> expected';
    case 'alpha': return '<opacity 0 to 1, or default>:<path> expected';
    case 'degreesFromZero': return `not a number of degrees from 0 to ${max}`;
    case 'positiveMm': return 'not a positive number of mm';
    case 'positiveMillimetres': return 'not a positive number of millimetres';
    case 'degreesAboveZero': return `not a number of degrees above 0, at most ${max}`;
  }
}
