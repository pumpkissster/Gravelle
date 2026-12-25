import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RiArrowRightSLine, RiBookOpenLine, RiSearchLine } from '@remixicon/react';
import { Checkbox } from '@/components/base/checkbox/checkbox';
import { SearchField } from '@/components/base/search-field/search-field';
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control';
import { Switch } from '@/components/base/switch/switch';
import { useDirection } from '@/components/foundations/direction/direction';
import { AccountBody, AccountButton, AccountFooter, AccountHeader } from './account-controls';
import { AccountCard, AccountIconTile, AccountListRow } from './account-rows';
import { filterLibraries, updateSelection } from './library-selection.mjs';

function PhotoLibraryIcon(props) {
  return <svg {...props} viewBox="0 0 24 24" fill="none" stroke="currentColor"><use href="#i-scallop" /></svg>;
}

const LibraryRow = memo(function LibraryRow({ library, managed, selected, onToggle }) {
  const magazine = library.media_type === 'magazine';
  const type = magazine ? '杂志库' : '写真库';
  return (
    <AccountListRow title={<bdi>{library.name}</bdi>} meta={type}
      tile={<AccountIconTile icon={magazine ? RiBookOpenLine : PhotoLibraryIcon} />}>
      <Switch className="account-switch" aria-label={(managed ? '授权' : '显示') + type + ' ' + library.name}
        value={String(library.id)} isSelected={selected} onChange={show => onToggle([library], show)} />
    </AccountListRow>
  );
});

function LibraryPicker({ prefix, title, managed, libraries, selected, onCancel, onConfirm }) {
  const dialog = useRef(null);
  const list = useRef(null);
  const direction = useDirection();
  // Work on a separate selection until the user confirms. No network requests here.
  const [draft, setDraft] = useState(selected);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('all');
  const filtered = group !== 'all' || !!query.trim();
  const matches = useMemo(() => filterLibraries(libraries, group, query), [libraries, group, query]);
  const count = matches.length;
  const checked = matches.reduce((n, item) => n + Number(draft.has(String(item.id))), 0);
  const toggle = useCallback((items, value) => {
    setDraft(previous => updateSelection(previous, items, value));
  }, []);

  useLayoutEffect(() => {
    const modal = dialog.current;
    modal.showModal();
    if (window.matchMedia('(pointer: fine)').matches) modal.querySelector('input[type="search"]')?.focus();
    return () => modal.close();
  }, []);

  useLayoutEffect(() => { list.current.scrollTop = 0; }, [matches]);

  const selectLabel = managed ? '全部授权' : '全部显示';
  const clearLabel = managed ? '取消全部' : '全部隐藏';
  const scope = '这 ' + count + ' 个';
  return createPortal(
    <dialog ref={dialog} id={prefix + '-dialog'} className="settings-dialog account-dialog account-library-dialog"
      lang="zh-CN" dir={direction} aria-labelledby={prefix + '-title'}
      onCancel={event => { event.preventDefault(); onCancel(); }}>
      <div className="account-picker" style={{ '--library-rows': Math.min(7, Math.max(2, libraries.length)) }}>
        <AccountHeader title={title} id={prefix} close={onCancel} />
        <div className="account-picker-tools flex shrink-0 flex-col gap-2">
          <div className="account-picker-filters flex items-center gap-3">
            <SearchField id={prefix + '-search'} className="board-search-host" fieldClassName="board-search-field"
              aria-label="搜索媒体库" placeholder="搜索媒体库" clearLabel="清空搜索" autoComplete="off"
              value={query} onChange={setQuery} />
            <SegmentedControl className="account-picker-types shrink-0" aria-label="媒体库类型"
              selectedKeys={[group]} onSelectionChange={keys => setGroup([...keys][0])}>
              <SegmentedControlItem id="all">全部</SegmentedControlItem>
              <SegmentedControlItem id="photo">写真库</SegmentedControlItem>
              <SegmentedControlItem id="magazine">杂志库</SegmentedControlItem>
            </SegmentedControl>
          </div>
          {count > 0 && (
            <div className="flex items-center justify-between gap-2">
              <Checkbox id={prefix + '-all'} isSelected={checked === count}
                isIndeterminate={checked > 0 && checked < count} onChange={value => toggle(matches, value)}>
                {filtered ? (managed ? '授权' : '显示') + scope : selectLabel}
              </Checkbox>
              <AccountButton id={prefix + '-none'} size="small" variant="ghost" disabled={!checked}
                onClick={() => toggle(matches, false)}>
                {filtered ? (managed ? '取消' : '隐藏') + scope : clearLabel}
              </AccountButton>
            </div>
          )}
        </div>
        <AccountBody scrollRef={list} className="flex-1">
          {count ? (
            <AccountCard>
              <div id={managed ? prefix : 'my-libraries-options'} className="account-libraries">
                {matches.map(item => (
                  <LibraryRow key={item.id} library={item} managed={managed}
                    selected={draft.has(String(item.id))} onToggle={toggle} />
                ))}
              </div>
            </AccountCard>
          ) : (
            <div className="flex min-h-full flex-col items-center justify-center gap-3 py-3" role="status">
              <AccountIconTile icon={RiSearchLine} />
              <p className="text-body-regular text-text-secondary">没有找到匹配的媒体库</p>
              <AccountButton size="small" onClick={() => { setQuery(''); setGroup('all'); }}>清除筛选</AccountButton>
            </div>
          )}
        </AccountBody>
        <AccountFooter>
          <span className="me-auto whitespace-nowrap text-body-2-regular text-text-secondary tabular-nums" role="status">
            {managed ? '已授权' : '已显示'} {draft.size} / {libraries.length}
          </span>
          <AccountButton id={prefix + '-cancel'} onClick={onCancel}>取消</AccountButton>
          <AccountButton id={prefix + '-confirm'} variant="primary" onClick={() => onConfirm(draft)}>确认</AccountButton>
        </AccountFooter>
      </div>
    </dialog>,
    document.body,
  );
}

export function AccountLibrariesSection({ managed = false, libraries, selected, setSelected, busy, loadError, retry }) {
  const [open, setOpen] = useState(false);
  const prefix = managed ? 'user-libraries' : 'my-libraries';
  const title = managed ? '媒体库访问' : '媒体库显示';
  const empty = managed ? '暂无可授权的媒体库。' : '暂无可显示的媒体库。';
  const total = libraries?.length || 0;
  return (
    <section id={prefix + '-panel'} aria-label={title}>
      <AccountCard className="ps-0">
        {total ? (
          <AccountButton id={prefix + '-open'} className="account-library-summary w-full rounded-2xl"
            variant="ghost" trailingIcon={RiArrowRightSLine} disabled={busy} aria-haspopup="dialog"
            aria-expanded={open} onClick={() => setOpen(true)}>
            <span className="text-body-medium text-text-primary">{title}</span>
            <span className="text-body-regular text-text-secondary tabular-nums">
              {managed ? '已授权' : '已显示'} {selected.size} / {total}
            </span>
          </AccountButton>
        ) : (
          <div id={prefix + '-status'} className="flex items-center justify-between gap-3 p-3" role="status">
            <div className="flex flex-col gap-1">
              <span className="text-body-medium text-text-primary">{title}</span>
              <span className="text-body-2-regular text-text-secondary">
                {loadError || (libraries ? empty : '正在读取媒体库…')}
              </span>
            </div>
            {loadError && <AccountButton size="small" disabled={busy} onClick={retry}>重试</AccountButton>}
          </div>
        )}
      </AccountCard>
      {open && <LibraryPicker prefix={prefix} title={title} managed={managed} libraries={libraries}
        selected={selected} onCancel={() => setOpen(false)}
        onConfirm={draft => { setSelected(draft); setOpen(false); }} />}
    </section>
  );
}
