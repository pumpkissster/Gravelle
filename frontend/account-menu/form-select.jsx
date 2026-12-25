import { createRoot } from 'react-dom/client';
import { I18nProvider } from 'react-aria-components';
import { Select, SelectItem } from '@/components/base/select/select';
import { cx } from '@/utils/cx';

const mounts = new WeakMap();

// The menu is portaled into the dialog, which clips at its own edges even
// when the viewport has more room. Keep the list scrollable on the roomier side.
export function dialogMenuPosition(dialog, host, preferredHeight = Infinity) {
  const bounds = dialog.getBoundingClientRect();
  const trigger = host.getBoundingClientRect();
  const above = trigger.top - Math.max(bounds.top, 0);
  const below = Math.min(bounds.bottom, window.innerHeight) - trigger.bottom;
  const inset = 12; // 4px trigger gap and 8px clearance inside the dialog
  const useTop = above > below && below < preferredHeight + inset;
  return {
    popoverPlacement: useTop ? 'top start' : 'bottom start',
    popoverMaxHeight: Math.max(1, Math.floor((useTop ? above : below) - inset)),
  };
}

export function mountFormSelect(select, { onOpenChange, reader = false } = {}) {
  if (!select || select.multiple || select.size > 1) return null;
  if (mounts.has(select)) return mounts.get(select);

  const host = document.createElement('div');
  host.className = cx('board-select-host', reader && 'reader-board-select-host');
  const labels = Array.from(select.labels || []);
  const label = select.getAttribute('aria-label') || labels.map(element => {
    const copy = element.cloneNode(true);
    copy.querySelector('select')?.remove();
    return copy.textContent.trim();
  }).join(' ');
  const enclosingLabel = select.parentElement.closest('label');
  if (enclosingLabel) {
    const field = document.createElement('div');
    for (const attribute of enclosingLabel.attributes) {
      if (attribute.name !== 'for') field.setAttribute(attribute.name, attribute.value);
    }
    field.classList.add('board-select-field');
    const caption = enclosingLabel.querySelector('span, strong');
    caption?.addEventListener('click', () => focus());
    field.append(...enclosingLabel.childNodes);
    enclosingLabel.replaceWith(field);
  }
  select.after(host);
  select.dataset.boardSelectSource = '';
  const root = createRoot(host);
  const dialog = select.closest('dialog');
  let open = false;
  let signature;
  let scheduled = false;

  function focus(options) {
    host.querySelector('button[aria-haspopup="listbox"]')?.focus(options);
  }
  function setOpen(next) {
    if (open === next) return;
    open = next;
    if (dialog) {
      if (open) window.addEventListener('resize', sync);
      else window.removeEventListener('resize', sync);
    }
    render();
    onOpenChange?.(next);
  }
  function render() {
    if (!mounts.has(select)) return;
    const options = Array.from(select.options, option => ({
      id: `option:${option.value}`, value: option.value, text: option.label, disabled: option.disabled, hidden: option.hidden,
    }));
    const selected = options[select.selectedIndex];
    const available = options.filter(option => !option.hidden || option === selected);
    const disabled = select.matches(':disabled');
    const title = select.title || undefined;
    host.hidden = select.hidden;
    if (open && (disabled || host.hidden)) { setOpen(false); return; }
    const position = open && dialog ? dialogMenuPosition(dialog, host) : undefined;
    const next = JSON.stringify([available, selected?.id, disabled, open, title, position]);
    if (signature === next) return;
    signature = next;
    root.render(
      <I18nProvider locale="zh-CN">
        <Select aria-label={label} aria-describedby={select.getAttribute('aria-describedby') || undefined}
          variant="comfortable"
          isDisabled={disabled} isOpen={open} onOpenChange={setOpen}
          className="board-form-select" triggerClassName="board-form-select-trigger" triggerTitle={title}
          popoverClassName="board-form-select-popover" popoverContainer={dialog || undefined}
          {...position}
          value={selected?.id ?? null} disabledKeys={available.filter(option => option.disabled).map(option => option.id)}
          onChange={key => {
            const option = available.find(option => option.id === key);
            if (!option || option.value === select.value) return;
            select.value = option.value;
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
          }}>
          {available.map(option => <SelectItem id={option.id} key={option.id} textValue={option.text} className="board-form-select-item">{option.text}</SelectItem>)}
        </Select>
      </I18nProvider>,
    );
  }
  function sync() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; render(); });
  }

  // The existing forms read and assign these properties without emitting an event.
  for (const property of ['value', 'selectedIndex']) {
    const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, property);
    Object.defineProperty(select, property, {
      configurable: true,
      get() { return native.get.call(this); },
      set(value) { native.set.call(this, value); sync(); },
    });
  }
  for (const element of labels) {
    if (element === enclosingLabel) continue;
    element.addEventListener('click', event => { event.preventDefault(); focus(); });
  }
  const observer = new MutationObserver(sync);
  observer.observe(select, { childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ['disabled', 'hidden', 'label', 'selected', 'title', 'value'] });
  select.addEventListener('change', sync);
  select.form?.addEventListener('reset', sync);
  const close = () => setOpen(false);
  dialog?.addEventListener('close', close);
  const control = { focus, close, unmount() {
    observer.disconnect();
    window.removeEventListener('resize', sync);
    dialog?.removeEventListener('close', close);
    select.form?.removeEventListener('reset', sync);
    select.removeEventListener('change', sync);
    mounts.delete(select);
    root.unmount();
    host.remove();
  } };
  mounts.set(select, control);
  render();
  return control;
}
