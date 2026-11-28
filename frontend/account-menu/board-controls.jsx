import React, { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { CheckboxGlyph } from '@/components/base/checkbox/checkbox-glyph';
import { Pagination } from '@/components/base/pagination/pagination';
import { SearchField } from '@/components/base/search-field/search-field';
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control';
import { Tab, TabList, Tabs } from '@/components/base/tabs/tabs';
import { toast, Toaster } from '@/components/base/toast/toast';

// Keep the form input as the source of truth for the existing DOM form and route handlers.
function mirrorProperty(input, name, update) {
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

function mountSearch(input) {
  if (input.dataset.boardSource) return;
  const wrapper = input.closest('.search-box');
  const externalLabel = input.labels?.[0];
  const host = document.createElement('div');
  host.className = 'board-search-host';
  input.after(host);
  if (wrapper) {
    wrapper.classList.add('board-search-wrap');
    if (wrapper.tagName === 'LABEL') {
      // The shortcut surround also contains decoration, so use a div for the new field.
      const surround = document.createElement('div');
      for (const attribute of wrapper.attributes) surround.setAttribute(attribute.name, attribute.value);
      surround.append(...wrapper.childNodes);
      wrapper.replaceWith(surround);
    }
  }
  input.dataset.boardSource = 'search';
  const root = createRoot(host);
  const focus = options => host.querySelector('input')?.focus(options);
  input.focus = focus;
  if (externalLabel && externalLabel !== wrapper) {
    externalLabel.addEventListener('click', event => {
      event.preventDefault();
      focus();
    });
  }
  let composing = false;
  host.addEventListener('compositionstart', () => {
    composing = true;
    input.dispatchEvent(new CompositionEvent('compositionstart'));
  });
  host.addEventListener('compositionend', event => {
    composing = false;
    if (input.value !== event.target.value) {
      input.value = event.target.value;
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
    input.dispatchEvent(new CompositionEvent('compositionend'));
  });
  host.addEventListener('keydown', event => {
    if (event.target.localName !== 'input') return;
    const forwarded = new KeyboardEvent('keydown', {
      key: event.key, code: event.code, altKey: event.altKey, ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey, metaKey: event.metaKey, isComposing: event.isComposing,
      cancelable: true,
    });
    if (!input.dispatchEvent(forwarded)) event.preventDefault();
  }, true);
  const render = () => root.render(
    <SearchField aria-label={input.getAttribute('aria-label') || input.placeholder}
      placeholder={input.placeholder} shape="rounded" fieldClassName="board-search-field"
      clearLabel="清空搜索" maxLength={input.maxLength < 0 ? undefined : input.maxLength}
      autoComplete="off" value={input.value} onChange={value => {
        input.value = value;
        input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: composing }));
      }} />,
  );
  mirrorProperty(input, 'value', render);
  input.form?.addEventListener('reset', () => queueMicrotask(render));
  flushSync(render);
}

function LinkedTabList({ entries, name, host, showIndicator }) {
  const selected = entries.find(source => source.getAttribute('aria-selected') === 'true');
  useLayoutEffect(() => {
    for (const [index, source] of entries.entries()) {
      const tab = host.querySelector(`[data-tab-index="${index}"]`);
      const panel = document.getElementById(source.getAttribute('aria-controls'));
      if (!tab || !panel) continue;
      tab.setAttribute('aria-controls', panel.id);
      if (source === selected || selected?.getAttribute('aria-controls') !== panel.id) {
        panel.setAttribute('aria-labelledby', tab.id);
      }
    }
  });
  return (
    <Tabs selectedKey={selected?.id ?? entries[0]?.id}
      onSelectionChange={id => entries.find(source => source.id === id)?.click()}>
      <TabList aria-label={name} className="board-tab-list" showIndicator={showIndicator}>
        {entries.map((source, index) => (
          <Tab key={source.id} id={source.id} textValue={source.textContent}
            isDisabled={source.disabled} data-tab-index={index}>
            {source.textContent}
          </Tab>
        ))}
      </TabList>
    </Tabs>
  );
}

function mountTabs(container, { showIndicator } = {}) {
  if (container.classList.contains('board-tabs-wrap')) return;
  const sources = [...container.children].filter(child => child.getAttribute('role') === 'tab');
  const name = container.getAttribute('aria-label');
  const host = document.createElement('div');
  host.className = 'board-tabs-host';
  container.append(host);
  container.classList.add('board-tabs-wrap');
  container.removeAttribute('role');
  container.removeAttribute('aria-label');
  const root = createRoot(host);
  const visible = () => sources.filter(source => !source.hidden);
  const render = () => root.render(<LinkedTabList entries={visible()} name={name} host={host} showIndicator={showIndicator} />);
  const observer = new MutationObserver(render);
  for (const source of sources) {
    source.dataset.boardSource = 'tab';
    source.focus = options => {
      const index = visible().indexOf(source);
      const focus = () => host.querySelector(`[data-tab-index="${index}"]`)?.focus(options);
      queueMicrotask(() => {
        flushSync(render);
        focus();
      });
    };
    observer.observe(source, { attributes: true, attributeFilter: ['aria-selected', 'hidden', 'disabled'] });
  }
  flushSync(render);
}

function mountToggle(input, { scope, control = 'checkbox' } = {}) {
  if (input.dataset.boardToggle) return;
  const fallback = input.nextElementSibling?.matches('.profile-visibility-check') ? input.nextElementSibling : null;
  const host = document.createElement('span');
  host.className = control === 'switch' ? 'visibility-switch' : 'board-toggle-host';
  host.setAttribute('aria-hidden', 'true');
  input.after(host);
  input.dataset.boardToggle = 'true';
  if (control === 'switch') input.classList.add('visibility-input');
  if (fallback) fallback.dataset.boardSource = 'toggle';
  const root = createRoot(host);
  const controller = new AbortController();
  const signal = controller.signal;
  let previousState;
  const render = () => {
    if (signal.aborted) return;
    const state = {
      isSelected: input.checked,
      isDisabled: input.disabled,
      isFocusVisible: input.matches(':focus-visible'),
      isIndeterminate: input.indeterminate,
      isHovered: input.closest('label')?.matches(':hover') ?? false,
    };
    if (previousState && Object.keys(state).every(key => state[key] === previousState[key])) return;
    previousState = state;
    root.render(control === 'switch' ? null : <CheckboxGlyph state={state} />);
  };
  mirrorProperty(input, 'checked', render);
  mirrorProperty(input, 'indeterminate', render);
  const observer = new MutationObserver(render);
  observer.observe(input, { attributes: true, attributeFilter: ['disabled', 'checked'] });
  for (const event of ['change', 'focus', 'blur']) input.addEventListener(event, render, { signal });
  const label = input.closest('label');
  for (const event of ['pointerenter', 'pointerleave']) label?.addEventListener(event, render, { signal });
  input.form?.addEventListener('reset', () => queueMicrotask(render), { signal });
  if (scope) cleanupToggleOnRemoval(scope, host, () => {
    controller.abort();
    observer.disconnect();
    root.unmount();
    host.remove();
    delete input.dataset.boardToggle;
    if (control === 'switch') input.classList.remove('visibility-input');
    delete input.checked;
    delete input.indeterminate;
    if (fallback) delete fallback.dataset.boardSource;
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
        for (const toggle of [removed, ...removed.querySelectorAll('.board-toggle-host')]) {
          if (scope.contains(toggle) || !toggles.has(toggle)) continue;
          toggles.get(toggle)();
          toggles.delete(toggle);
        }
      }
    }
  }).observe(scope, { childList: true, subtree: true });
}

function mountDuration(container, labelId, onChange) {
  container.replaceChildren();
  container.removeAttribute('role');
  container.removeAttribute('aria-labelledby');
  container.classList.add('board-duration-wrap');
  const root = createRoot(container);
  const durations = [1, 3, 7];
  container.addEventListener('keydown', event => {
    const radios = [...container.querySelectorAll('[role="radio"]:enabled')];
    const index = radios.indexOf(event.target);
    if (index < 0) return;
    const { key } = event;
    let next;
    if (key === 'Home') next = 0;
    else if (key === 'End') next = radios.length - 1;
    else if (['ArrowLeft', 'ArrowUp'].includes(key)) next = (index + radios.length - 1) % radios.length;
    else if (['ArrowRight', 'ArrowDown'].includes(key)) next = (index + 1) % radios.length;
    else return;
    event.preventDefault();
    event.stopPropagation();
    radios[next].focus();
    onChange(durations[next]);
  }, true);
  return (days, disabled) => root.render(
    <SegmentedControl className="board-duration" selectedKeys={[String(days)]} isDisabled={disabled}
      aria-labelledby={labelId}
      onSelectionChange={keys => onChange(Number([...keys][0]))}>
      {durations.map(value => <SegmentedControlItem key={value} id={String(value)}>{value} 天</SegmentedControlItem>)}
    </SegmentedControl>,
  );
}

const paginationRoots = new WeakMap();
function renderPagination(container, page, onChange) {
  if (!paginationRoots.has(container)) {
    container.replaceChildren();
    container.classList.add('board-pagination');
    paginationRoots.set(container, createRoot(container));
  }
  container.hidden = page.count < 2;
  paginationRoots.get(container).render(<Pagination page={page.page + 1} totalPages={page.count}
    onChange={value => { if (value !== page.page + 1) onChange(value - 1); }}
    aria-label={container.dataset.paginationLabel} previousLabel="上一页" nextLabel="下一页"
    pageLabel={value => `第 ${value} 页`} />);
}

let toastRoot;
let activeToast;
function showToast(host, message) {
  const parent = [...document.querySelectorAll('dialog:modal')].at(-1) || document.body;
  if (!toastRoot) {
    host.classList.add('board-toast-host');
    host.removeAttribute('role');
    toastRoot = createRoot(host);
    toastRoot.render(<Toaster portalContainer={host} limit={1} duration={3800}
      aria-label="操作提示" closeLabel="关闭提示" onEmpty={() => {
        if (host.matches(':popover-open')) host.hidePopover();
        host.hidden = true;
      }} />);
  }
  if (host.parentElement !== parent) {
    if (host.matches(':popover-open')) host.hidePopover();
    parent.append(host);
  }
  host.hidden = false;
  try { host.showPopover(); }
  catch (_) { host.removeAttribute('popover'); }
  if (activeToast !== undefined) toast.dismiss(activeToast);
  activeToast = toast(String(message));
}

export const boardControls = { mountSearch, mountTabs, mountToggle, mountDuration, renderPagination, showToast };
