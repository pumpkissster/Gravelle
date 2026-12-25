import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider } from 'react-aria-components';
import { ComboBox, ComboBoxItem } from '@/components/base/combobox/combobox';
import { dialogMenuPosition } from './form-select';

const normalize = text => text.normalize('NFKC').toLocaleLowerCase('zh-CN');
const matchesName = (name, query) => normalize(name).includes(normalize(query.trim()));

function ModelPicker({ host, ...props }) {
  const dialog = host.closest('dialog');
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState();
  useLayoutEffect(() => {
    if (!open) return;
    // Prefer opening below the selected count when the full menu fits.
    const measure = () => setPosition(dialogMenuPosition(dialog, host, 238));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(dialog);
    return () => observer.disconnect();
  }, [open, dialog, host]);
  return <ComboBox {...props} popoverContainer={dialog} onOpenChange={setOpen} {...position} />;
}

export function mountModelPicker(host, onChange) {
  const root = createRoot(host);
  let revision = 0;
  let search = '';
  // Blur clears the combobox input before the adjacent create button receives its click.
  host.addEventListener('input', event => { search = event.target.value; });
  // Let React Aria handle selection and dismissal without submitting or closing the dialog.
  host.addEventListener('keydown', event => {
    if (event.target.getAttribute('role') !== 'combobox' || event.isComposing) return;
    if (event.key === 'Enter' || (event.key === 'Escape' && event.target.getAttribute('aria-expanded') === 'true')) {
      event.preventDefault();
    }
  }, true);
  return {
    query: () => search.trim(),
    clear() { search = ''; root.render(null); },
    update(models, selected) {
      search = '';
      const items = models.map(({ id, name }) => ({ id: String(id), name }));
      root.render(
        <I18nProvider locale="zh-CN">
          <ModelPicker host={host} key={++revision} id="metadata-model-search" aria-label="关联模特"
            className="model-picker" popoverClassName="model-picker-menu"
            menuTrigger="focus" selectionMode="multiple"
            defaultItems={items} defaultValue={[...selected]} defaultFilter={matchesName}
            virtualized={items.length > 80} maxLength={100}
            placeholder="搜索已有模特" emptyMessage={items.length ? '未找到模特' : '暂无模特'}
            renderTag={model => <span className="truncate" title={model.name}>{model.name}</span>}
            removeTagLabel={name => '移除' + name}
            onChange={keys => { search = ''; onChange(new Set(keys)); }}>
            {model => (
              <ComboBoxItem id={model.id} textValue={model.name}>
                <span className="truncate" title={model.name}>{model.name}</span>
              </ComboBoxItem>
            )}
          </ModelPicker>
        </I18nProvider>,
      );
    },
  };
}
