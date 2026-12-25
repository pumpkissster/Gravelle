import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Button } from '@/components/base/buttons/button';
import { cx } from '@/utils/cx';

// These actions are stateless. Render each BoardUI variant once, then clone
// its actual button element before the DOM controllers attach their handlers.
// No wrapper or long-lived React root is needed per row in a large list.
let templates;
function renderTemplates() {
  const fragment = document.createDocumentFragment();
  const root = createRoot(fragment);
  const variants = ['primary', 'secondary', 'danger'];
  flushSync(() => root.render(variants.map(variant =>
    <Button key={variant} variant={variant} data-board-button={variant} className="board-action" />
  )));
  const buttons = new Map(Array.from(fragment.children, button =>
    [button.dataset.boardButton, button.cloneNode(false)]));
  root.unmount();
  return buttons;
}

export function createActionButton(className, text) {
  const match = className?.match(/(?:^|\s)button-(primary|secondary|danger)(?=\s|$)/);
  if (!match) return null;
  templates ??= renderTemplates();
  const button = templates.get(match[1]).cloneNode(false);
  // Keep layout hooks, but don't let the old variant's :hover shorthand
  // clear the component's gradient while the hover layer fades in.
  button.className = cx(button.className, className.replace(match[0], ''));
  if (text != null) button.textContent = String(text);
  return button;
}

export function mountActionButtons(scope) {
  for (const source of scope.querySelectorAll('button.button:not([data-board-button])')) {
    const button = createActionButton(source.className);
    if (!button) continue;
    for (const { name, value } of source.attributes) {
      if (name !== 'class') button.setAttribute(name, value);
    }
    // The app updates these text nodes, nested spans and SVGs in place.
    button.append(...source.childNodes);
    source.replaceWith(button);
  }
}
