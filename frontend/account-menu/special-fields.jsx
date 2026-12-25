import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { CalendarDate, parseDate } from '@internationalized/date';
import { RiImageUploadLine } from '@remixicon/react';
import { Avatar } from '@/components/base/avatar/avatar';
import { DatePicker } from '@/components/base/date-picker/date-picker';
import { Button } from '@/components/base/buttons/button';
import { FileUpload } from '@/components/base/file-upload/file-upload';
import { DirectionProvider } from '@/components/foundations/direction/direction';
import { cx } from '@/utils/cx';

export function mountDatePicker(trigger, { getValue, onSelect, canClear, today }) {
  const dialog = trigger.closest('dialog');
  const host = document.createElement('div');
  trigger.after(host);
  const root = createRoot(host);
  const triggerRef = { current: trigger };
  let open = false;
  function setOpen(next) {
    if (open === next) return;
    open = next;
    trigger.setAttribute('aria-expanded', String(open));
    const value = getValue();
    root.render(
      <DirectionProvider locale="zh-CN">
        <DatePicker triggerRef={triggerRef} isOpen={open} onOpenChange={setOpen}
          popoverContainer={dialog} popoverClass="board-release-calendar"
          aria-label="选择发布日期" immediate
          minValue={new CalendarDate(1, 1, 1)} maxValue={new CalendarDate(9999, 12, 31)}
          value={value ? parseDate(value) : null} onChange={date => choose(date.toString())}
          footer={<div className="flex items-center justify-between px-2 pt-2">
            <Button id="release-date-clear" variant="secondary" disabled={!canClear()} onClick={() => choose('')}>清除</Button>
            <Button id="release-date-today" variant="secondary" onClick={() => choose(today())}>今天</Button>
          </div>} />
      </DirectionProvider>,
    );
  }
  function choose(date) {
    onSelect(date);
    setOpen(false);
    trigger.focus({ preventScroll: true });
  }
  trigger.addEventListener('click', () => {
    if (open) return setOpen(false);
    // Let the browser finish scrolling the trigger into view before React
    // Aria starts dismissing the popover on scroll of its trigger's ancestors.
    requestAnimationFrame(() => {
      if (dialog.open && trigger.isConnected) setOpen(true);
    });
  });
  dialog.addEventListener('keydown', event => {
    if (!open || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.focus({ preventScroll: true });
  }, true);
  dialog.addEventListener('cancel', event => {
    if (open) { event.preventDefault(); setOpen(false); }
  });
  dialog.addEventListener('close', () => setOpen(false));
  return { close: () => setOpen(false) };
}

function AvatarUploadContent({ preview, label }) {
  return (
    <div className="pointer-events-none flex flex-col items-center gap-3 text-center">
      <div className="relative flex">
        <Avatar imageId={preview.id} src={preview.src} alt={preview.alt} className="board-upload-avatar size-28" />
        <span className="board-avatar-upload-icon absolute end-0 bottom-0 grid size-9 place-items-center rounded-full">
          <RiImageUploadLine className="size-5" aria-hidden />
        </span>
      </div>
      <span className="text-body-medium text-text-secondary">
        <span className="text-accent-500">{label}</span>
        <span className="board-avatar-drop-hint"> 或拖入图片</span>
      </span>
    </div>
  );
}

// Keep the original input for native file selection, label activation, and
// form resets. A drop and a file-dialog selection use the same app handler.
export function mountFileUpload(input, { label, onSelect, title, description, target, variant = 'compact', preview }) {
  const host = target || document.createElement('div');
  if (!target) input.after(host);
  input.hidden = true;
  host.className = cx('board-upload-host', variant === 'search' && 'board-search-upload',
    variant === 'certificate' && 'board-certificate-upload', variant === 'avatar' && 'board-avatar-upload');
  const content = variant === 'avatar' ? <AvatarUploadContent preview={preview} label={label} /> : null;
  const root = createRoot(host);
  function render() {
    root.render(
      <DirectionProvider locale="zh-CN">
        <FileUpload input={input} label={label} title={title} description={description}
          className="board-upload" onSelect={file => {
            input.value = '';
            onSelect(file);
          }}>{content}</FileUpload>
      </DirectionProvider>,
    );
  }
  flushSync(render);
  new MutationObserver(render).observe(input, { attributes: true, attributeFilter: ['disabled'] });
  return host.querySelector('[role="button"]');
}
