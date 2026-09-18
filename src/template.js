// A built-in example card template. A Favro board that has its own default card
// template applies it automatically, even over the API, so you do NOT need
// --template there. This constant is the fallback for a board with no default
// template, or to force a specific skeleton.
//
// Override it without a code change: save an editable copy with
// "favro template save", then edit ~/.favrocli/card-template.md. See
// resolveTemplate in src/cli.js for the order.
//
// "favro template info" prints these. "favro template sync" refreshes the saved
// copy from a board's default template.
export const CARD_TEMPLATE_CAPTURED = 'n/a';
export const CARD_TEMPLATE_SOURCE = 'built-in example template';

export const CARD_TEMPLATE = [
  '## Why is this task a priority?',
  '',
  '"This task matters because ..."',
  '',
  '---',
  '',
  '## What needs to be done?',
  '',
  '- [ ] In this task you will ...',
  '',
  '- [ ] ',
  '',
  '<br>',
  '',
  '## Solution outline',
  '',
  '"... A short, specific description of the solution.',
  '',
  'Examples of what to include, depending on the work:',
  '',
  '* Logic and rules',
  '',
  '* Validation and error messages',
  '',
  '* Flow',
  '',
  '..."',
  '',
  '<br>',
  '',
  '---',
  '',
  '## Design and references',
  '',
  'Link to a mockup or screenshot',
  '',
  '<br>',
  '',
  '---',
  '',
  '## From test review',
  '',
  '**Scenario 1:** lorem ipsum',
  '',
  '**Link:** ',
  '',
  '<br>',
].join('\n');
