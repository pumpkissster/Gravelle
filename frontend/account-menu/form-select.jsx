import { createRoot } from 'react-dom/client';
import { I18nProvider } from 'react-aria-components';
import { Select, SelectItem } from '@/components/base/select/select';
import { cx } from '@/utils/cx';

const mounts = new WeakMap();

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
    render();
    onOpenChange?.(next);
  }
  function render() {
    const options = Array.from(select.options, option => ({
      id: `option:${option.value}`, value: option.value, text: option.label, disabled: option.disabled, hidden: option.hidden,
    }));
    const selected = options[select.selectedIndex];
    const available = options.filter(option => !option.hidden || option === selected);
    const disabled = select.matches(':disabled');
    const title = select.title || undefined;
    host.hidden = select.hidden;
    if (open && (disabled || host.hidden)) { setOpen(false); return; }
    const next = JSON.stringify([available, selected?.id, disabled, open, title]);
    if (signature === next) return;
    signature = next;
    root.render(
      <I18nProvider locale="zh-CN">
        <Select aria-label={label} aria-describedby={select.getAttribute('aria-describedby') || undefined}
          variant="comfortable"
          isDisabled={disabled} isOpen={open} onOpenChange={setOpen}
          className="board-form-select" triggerClassName="board-form-select-trigger" triggerTitle={title}
          popoverClassName="board-form-select-popover" popoverContainer={dialog || undefined}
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
  new MutationObserver(sync).observe(select, { childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ['disabled', 'hidden', 'label', 'selected', 'title', 'value'] });
  select.addEventListener('change', sync);
  select.form?.addEventListener('reset', sync);
  dialog?.addEventListener('close', () => setOpen(false));
  const control = { focus, close() { setOpen(false); } };
  mounts.set(select, control);
  render();
  return control;
}
