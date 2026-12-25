import { RiCloseLine } from '@remixicon/react';
import { Button } from '@/components/base/buttons/button';
import { ScrollFade, useScrollFade } from '@/components/foundations/scroll-fade/scroll-fade';
import { cx } from '@/utils/cx';

export function AccountButton({ variant = 'secondary', className, ...props }) {
  return <Button className={cx('button board-action', className)} data-board-button={variant} variant={variant} {...props} />;
}

export function AccountHeader({ title, id, close, disabled }) {
  return (
    <header className="flex shrink-0 items-center justify-between gap-3 border-b border-separator-border">
      <h2 id={id + '-title'} className="text-title-3-semibold">{title}</h2>
      <AccountButton id={id + '-close'} aria-label={'关闭' + title} disabled={disabled}
        iconOnly leadingIcon={RiCloseLine} onClick={close} />
    </header>
  );
}

export function AccountBody({ children, scrollRef, className }) {
  const fade = useScrollFade();
  return (
    <div className={cx('relative flex min-h-0 flex-col', className)}>
      <div ref={scrollRef} className="account-scroll min-h-0 overflow-y-auto overscroll-contain" onScroll={fade.onScroll}>
        {children}
      </div>
      <ScrollFade progress={fade.progress} />
    </div>
  );
}

export function AccountFooter({ error, errorId, children }) {
  return (
    <footer className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-separator-border">
      {errorId && <p className="account-error text-body-2-regular" id={errorId} role="alert">{error}</p>}
      {children}
    </footer>
  );
}
