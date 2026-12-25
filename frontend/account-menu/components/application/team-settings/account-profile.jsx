// BoardUI AccountProfileSection adapted to Gravelle's username and avatar draft.
import { useEffect, useRef, useState } from 'react';
import { RiUploadCloud2Line } from '@remixicon/react';
import { Avatar } from '@/components/base/avatar/avatar';
import { Input } from '@/components/base/input/input';
import { AccountCard, AccountRow, ACCOUNT_FIELD } from './account-rows';
import { AccountButton } from './account-controls';

export function AccountProfileSection({ avatars, user, name, setName, avatar, setAvatar, busy, nameError }) {
  const fileRef = useRef(null);
  const reading = useRef(null);
  const src = avatar.data || (avatar.reset ? avatars.DEFAULT_AVATAR : avatars.source(user));
  const [failed, setFailed] = useState(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => () => reading.current?.abort(), []);

  async function choosePhoto(file) {
    if (!file || busy) return;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    const previous = { data: avatar.data, reset: avatar.reset };
    setAvatar({ ...previous, pending: true });
    try {
      const data = await avatars.readFile(file, { signal: controller.signal });
      if (!controller.signal.aborted) setAvatar({ data });
    } catch (error) {
      if (!controller.signal.aborted) setAvatar({ ...previous, error: error.message });
    }
  }

  return (
    <section aria-labelledby="profile-basic-heading" className="flex flex-col gap-2">
      <h3 id="profile-basic-heading" className="text-headline-semibold">基本资料</h3>
      <AccountCard>
        <div className="account-photo flex w-full items-center gap-3 border-b border-separator-border py-3 pe-3"
          data-dragging={dragging || undefined}
          onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
          onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
          onDrop={event => { event.preventDefault(); setDragging(false); choosePhoto(event.dataTransfer.files[0]); }}>
          <Avatar id="profile-avatar-preview" src={failed === src ? avatars.DEFAULT_AVATAR : src}
            onError={() => {
              if (avatar.data) setAvatar({ error: '无法预览这张图片，请重新选择。' });
              else setFailed(src);
            }} alt="用户头像预览" className="size-14" />
          <div className="account-photo-info flex min-w-0 flex-1 flex-col gap-2 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-4">
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="text-body-medium text-text-primary">头像</p>
              <p className="text-body-2-regular text-text-secondary">JPG、PNG、WebP，最大 6 MiB</p>
              {avatar.error && <p className="account-error text-body-2-regular" role="alert">{avatar.error}</p>}
            </div>
            <div className="account-photo-actions flex shrink-0 flex-wrap items-center gap-2">
              <AccountButton id="profile-choose-avatar" size="small" disabled={busy}
                leadingIcon={RiUploadCloud2Line} onClick={() => fileRef.current?.click()}>
                {avatar.pending ? '读取中…' : '更换头像'}
              </AccountButton>
              <AccountButton id="profile-avatar-reset" size="small" variant="ghost" disabled={busy}
                onClick={() => {
                  reading.current?.abort();
                  setAvatar(avatar.error ? { data: avatar.data, reset: avatar.reset } : { reset: true });
                }}>
                {avatar.error ? '取消更换' : '恢复默认'}
              </AccountButton>
            </div>
          </div>
          <input id="profile-avatar-upload" ref={fileRef} type="file" hidden
            accept={avatars.ACCEPT} disabled={busy} onChange={event => { choosePhoto(event.target.files?.[0]); event.target.value = ''; }} />
        </div>
        <AccountUsernameRow id="profile-username" name={name} setName={setName} busy={busy} error={nameError} />
      </AccountCard>
    </section>
  );
}

export function AccountUsernameRow({ id, name, setName, busy, error }) {
  return (
    <AccountRow label="用户名" stack>
      <div className={ACCOUNT_FIELD}>
        <Input id={id} aria-label="用户名" autoComplete={id === 'profile-username' ? 'username' : 'off'}
          className="board-field-host" fieldClassName="board-field-shell"
          maxLength={40} value={name} onChange={setName} isDisabled={busy}
          validationBehavior="aria" isInvalid={!!error} errorMessage={error} />
      </div>
    </AccountRow>
  );
}
