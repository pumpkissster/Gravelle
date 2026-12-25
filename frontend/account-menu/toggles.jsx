import { createRoot } from 'react-dom/client';
import { SwitchTrack } from '@/components/base/switch/switch';

// Keep the form input as the source of truth for the existing DOM form and route handlers.
export function mirrorProperty(input, name, update) {
  const { get, set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, name);
  Object.defineProperty(input, name, {
    configurable: true,
    get() { return get.call(this); },
    set(value) {
      const previous = get.call(this);
      set.call(this, value);
      if (previous !== get.call(this)) update();
    },
  });
}

// Keep the original input inside its label. It owns focus, form submission and
// change events. React only renders the BoardUI visual beside it.
export function mountSwitch(input, options) {
  mountToggleVisual(input, SwitchTrack, options);
}

export function mountToggleVisual(input, Visual, { scope } = {}) {
  if (input.dataset.boardToggle) return;
  const isSwitch = Visual === SwitchTrack;
  const host = document.createElement('span');
  host.className = isSwitch ? 'board-switch-host' : 'board-toggle-host';
  host.setAttribute('aria-hidden', 'true');
  const wrapper = isSwitch ? document.createElement('span') : null;
  if (wrapper) {
    input.setAttribute('role', 'switch');
    wrapper.className = 'board-switch';
    input.replaceWith(wrapper);
    wrapper.append(input, host);
  } else {
    input.after(host);
  }
  input.dataset.boardToggle = isSwitch ? 'switch' : 'checkbox';
  const root = createRoot(host);
  const controller = new AbortController();
  const signal = controller.signal;
  const label = input.closest('label');
  let previousState;
  const render = () => {
    if (signal.aborted) return;
    const state = {
      isSelected: input.checked,
      isDisabled: input.disabled,
      isFocusVisible: input.matches(':focus-visible'),
      isIndeterminate: !isSwitch && input.indeterminate,
      isHovered: !isSwitch && label?.matches(':hover'),
    };
    if (previousState && Object.keys(state).every(key => state[key] === previousState[key])) return;
    previousState = state;
    root.render(<Visual state={state} />);
  };
  mirrorProperty(input, 'checked', render);
  if (!isSwitch) mirrorProperty(input, 'indeterminate', render);
  const observer = new MutationObserver(render);
  observer.observe(input, { attributes: true, attributeFilter: ['disabled', 'checked'] });
  for (const event of ['change', 'focus', 'blur']) input.addEventListener(event, render, { signal });
  if (!isSwitch) {
    for (const event of ['pointerenter', 'pointerleave']) label?.addEventListener(event, render, { signal });
  }
  input.form?.addEventListener('reset', () => queueMicrotask(render), { signal });
  if (scope) cleanupToggleOnRemoval(scope, host, () => {
    controller.abort();
    observer.disconnect();
    root.unmount();
    host.remove();
    delete input.dataset.boardToggle;
    if (wrapper) wrapper.replaceWith(input);
    delete input.checked;
    if (!isSwitch) delete input.indeterminate;
  });
  render();
}

const toggleScopes = new WeakMap();
function cleanupToggleOnRemoval(scope, host, cleanup) {
  if (toggleScopes.has(scope)) {
    toggleScopes.get(scope).set(host, cleanup);
    return;
  }
  const toggles = new Map([[host, cleanup]]);
  toggleScopes.set(scope, toggles);
  new MutationObserver(records => {
    for (const { removedNodes } of records) {
      for (const removed of removedNodes) {
        if (removed.nodeType !== Node.ELEMENT_NODE) continue;
        for (const toggle of [removed, ...removed.querySelectorAll('.board-toggle-host, .board-switch-host')]) {
          if (scope.contains(toggle) || !toggles.has(toggle)) continue;
          toggles.get(toggle)();
          toggles.delete(toggle);
        }
      }
    }
  }).observe(scope, { childList: true, subtree: true });
}
