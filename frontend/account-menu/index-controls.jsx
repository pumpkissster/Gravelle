import { createRoot } from 'react-dom/client';
import { Button } from '@/components/base/buttons/button';
import { Checkbox } from '@/components/base/checkbox/checkbox';
import { Switch } from '@/components/base/switch/switch';
import { Spinner } from '@/components/base/spinner/spinner';

export function mountIndexSpinner(host, size = 'sm') {
  createRoot(host).render(<Spinner size={size} aria-hidden className="text-current" />);
}

export function mountLibraryScanOption(host) {
  const root = createRoot(host);
  let enabled = false;
  function update(value) {
    enabled = value === true;
    root.render(<Switch className="board-switch-row library-scan-option"
      aria-describedby="library-incremental-hint" isSelected={enabled} onChange={update}>
      启用增量扫描
    </Switch>);
  }
  return { update, value: () => enabled };
}

export function mountIndexScope(host, onChange) {
  const root = createRoot(host);
  function update({ libraries, selection, disabled, forSearch = false }) {
    const all = selection === null;
    // The first click in an unrestricted search narrows it to that library.
    // Index management instead starts with all current libraries checked.
    const checked = new Set(all && !forSearch ? libraries.map(({ id }) => id) : selection);
    const groups = [
      ['仅选写真库', libraries.filter(({ media_type }) => media_type !== 'magazine').map(({ id }) => id)],
      ['仅选杂志库', libraries.filter(({ media_type }) => media_type === 'magazine').map(({ id }) => id)],
    ];
    root.render(
      <>
        {forSearch ? (
          <p className="image-search-status">勾选一个或多个库，缩小搜索范围。</p>
        ) : (
          <Checkbox isSelected={all} isDisabled={disabled}
            onChange={selected => onChange(selected ? null : libraries.map(({ id }) => id))}>
            全部媒体库（包括以后新增的库）
          </Checkbox>
        )}
        {libraries.length ? (
          <>
            <div className="flex flex-wrap gap-2" role="group" aria-label="按类型选择媒体库">
              {forSearch && (
                <Button variant="secondary" size="small" aria-pressed={all}
                  disabled={disabled} onClick={() => onChange(null)}>全部库</Button>
              )}
              {groups.map(([label, ids]) => (
                <Button key={label} variant="secondary" size="small" disabled={disabled || !ids.length}
                  aria-pressed={forSearch ? ids.length > 0 && ids.length === checked.size && ids.every(id => checked.has(id)) : undefined}
                  onClick={() => onChange(ids)}>
                  {label}
                </Button>
              ))}
            </div>
            <div className="image-index-library-list" role="group" aria-label={forSearch ? '选择要搜索的媒体库' : '选择要建立图片索引的媒体库'}>
              {libraries.map(({ id, name, media_type }) => (
                <Checkbox key={id} className="image-index-library-option" isSelected={checked.has(id)} isDisabled={disabled}
                  onChange={selected => {
                    const next = new Set(checked);
                    if (selected) next.add(id);
                    else next.delete(id);
                    onChange([...next]);
                  }}>
                  <span className="image-index-library-name">{name}</span>
                  <small className="text-caption-1-regular text-text-secondary">{media_type === 'magazine' ? '杂志库' : '写真库'}</small>
                </Checkbox>
              ))}
            </div>
          </>
        ) : <p className="image-search-status">还没有可选择的媒体库。</p>}
      </>,
    );
  }
  return { update, clear: () => root.render(null) };
}
