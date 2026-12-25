import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { InputBase } from '@/components/base/input/input';
import { TextareaBase } from '@/components/base/textarea/textarea';

const fieldRoots = new WeakMap();

// These forms already have labels, validation and submit handlers. Use BoardUI's
// editable components without a second value owner or hidden password fields.
// Mount before attaching handlers and return the actual, form-associated control.
export function mountTextField(source) {
  if (fieldRoots.has(source)) return source;
  const host = document.createElement('div');
  host.className = 'board-field-host';
  const root = createRoot(host);
  const multiline = source.localName === 'textarea';
  const props = { fieldClassName: 'board-field-shell', className: source.className };
  flushSync(() => root.render(multiline
    ? <TextareaBase {...props} rows={source.rows} />
    : <InputBase {...props} type={source.type} />));
  const control = host.querySelector(source.localName);
  if (source.type === 'number') control.inputMode = 'numeric';
  for (const { name, value } of source.attributes) {
    if (!['class', 'type', 'rows', 'value'].includes(name)) control.setAttribute(name, value);
  }
  if (source.defaultValue) control.defaultValue = source.defaultValue;
  if (source.value) control.value = source.value;
  host.addEventListener('click', event => {
    if (event.target !== control && !control.disabled) control.focus();
  });
  source.replaceWith(host);
  fieldRoots.set(control, root);
  return control;
}

export function unmountTextField(control) {
  fieldRoots.get(control)?.unmount();
  fieldRoots.delete(control);
}
