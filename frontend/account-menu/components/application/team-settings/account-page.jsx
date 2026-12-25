// Adapted from BoardUI's AccountPage. The host owns the session and media data.
import { useEffect, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { DirectionProvider } from '@/components/foundations/direction/direction';
import { AccountLibrariesSection } from './account-libraries';
import { Switch } from '@/components/base/switch/switch';
import { AccountCard, AccountRow } from './account-rows';
import { AccountBody, AccountButton, AccountFooter, AccountHeader } from './account-controls';
import { AccountProfileSection, AccountUsernameRow } from './account-profile';
import { AccountPasswordSection, PasswordFields } from './account-password';

export function AccountPage({ dialog, actions }) {
  const [user, setUser] = useState(actions.user);
  const [name, setName] = useState(user.username);
  const [avatar, setAvatar] = useState({});
  const [libraries, setLibraries] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [loadError, setLoadError] = useState('');
  const [request, setRequest] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [nameError, setNameError] = useState('');

  useEffect(() => {
    let active = true;
    setLoadError('');
    actions.loadLibraries().then(items => {
      if (!active || !items) return;
      setLibraries(items);
      setSelected(new Set(items.filter(item => item.visible).map(item => String(item.id))));
    }).catch(failure => { if (active) setLoadError(failure.message); });
    return () => { active = false; };
  }, [actions, request]);

  useLayoutEffect(() => {
    if (nameError) dialog.querySelector('#profile-username')?.focus();
  }, [dialog, nameError]);

  async function submit(event) {
    event.preventDefault();
    if (busy || avatar.pending || avatar.error) return;
    setError('');
    setNameError('');
    try {
      const changes = avatar.data ? { avatar_upload: avatar.data } : avatar.reset ? { avatar_reset: true } : {};
      const payload = actions.users.profilePayload({ username: name }, changes);
      const profile = payload.username !== user.username || avatar.data || avatar.reset ? payload : null;
      const visibility = libraries?.some(item => selected.has(String(item.id)) !== Boolean(item.visible))
        ? actions.users.visibilityPayload([...selected], libraries) : null;
      setBusy(true);
      await actions.users.saveChanges({
        profile, visibility,
        saveProfile: actions.saveProfile,
        saveVisibility: actions.saveVisibility,
        onProfileSaved(session) {
          setUser(session.user);
          setName(session.user.username);
          setAvatar({});
        },
      });
      await actions.finish(!!visibility);
    } catch (failure) {
      if (failure.field === 'username' || failure.message === '用户名已被使用。') setNameError(failure.message);
      else setError(failure.profileSaved ? '个人资料已保存，媒体库显示未保存。' + failure.message : failure.message);
      setBusy(false);
    }
  }

  return (
    <AccountEditor id="profile" title="编辑用户信息" dialog={dialog} submit={submit} busy={busy}
      disableSave={avatar.pending || !!avatar.error} error={error} saveLabel="保存修改">
      <AccountProfileSection avatars={actions.avatars} user={user} name={name} nameError={nameError}
        setName={value => { setName(value); setNameError(''); }} avatar={avatar} setAvatar={setAvatar} busy={busy} />
      <AccountPasswordSection actions={actions} busy={busy} />
      <AccountLibrariesSection libraries={libraries} selected={selected} setSelected={setSelected} busy={busy}
        loadError={loadError} retry={() => setRequest(value => value + 1)} />
    </AccountEditor>
  );
}

function AccountEditor({ id, title, dialog, submit, busy, error, disableSave, saveLabel, onDelete, children }) {
  useLayoutEffect(() => {
    function cancel(event) { if (busy) event.preventDefault(); }
    dialog.addEventListener('cancel', cancel);
    return () => dialog.removeEventListener('cancel', cancel);
  }, [dialog, busy]);

  const close = () => dialog.close();
  return (
    <form id={id + '-form'} noValidate onSubmit={submit}>
      <AccountHeader id={id} title={title} close={close} disabled={busy} />
      <AccountBody>
        <div className="flex flex-col gap-5">{children}</div>
      </AccountBody>
      <AccountFooter error={error} errorId={id + '-error'}>
        {onDelete && <AccountButton id="user-delete" variant="danger" disabled={busy} onClick={onDelete}>删除用户</AccountButton>}
        <AccountButton id={id + '-cancel'} disabled={busy} onClick={close}>取消</AccountButton>
        <AccountButton type="submit" id={id + '-save'} variant="primary" disabled={busy || disableSave}>
          {busy ? '正在保存…' : saveLabel}
        </AccountButton>
      </AccountFooter>
    </form>
  );
}

function ManagedAccountPage({ dialog, actions }) {
  const { user, libraries } = actions;
  const [name, setName] = useState(user?.username || '');
  const [enabled, setEnabled] = useState(user?.enabled !== false);
  const [passwords, setPasswords] = useState({ password: '', password_confirm: '' });
  const [selected, setSelected] = useState(() => {
    const allowed = new Set((user?.library_ids || []).map(String));
    return new Set(libraries.map(item => String(item.id)).filter(id => allowed.has(id)));
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useLayoutEffect(() => {
    if (!busy && error?.field) dialog.querySelector('#user-' + error.field)?.focus();
  }, [dialog, error, busy]);

  async function commit(remove = false) {
    if (busy) return;
    setError(null);
    try {
      const payload = remove ? null : actions.users.payload(
        { username: name, ...passwords, enabled, library_ids: [...selected] },
        { creating: !user, libraries },
      );
      setBusy(true);
      if (remove) await actions.remove();
      else await actions.save(payload);
    } catch (failure) {
      setError({ message: failure.message, field: failure.message === '用户名已被使用。' ? 'username' : failure.field });
    } finally {
      setBusy(false);
    }
  }

  return (
    <AccountEditor id="user" title={user ? '编辑子账户' : '新增子账户'} dialog={dialog}
      submit={event => { event.preventDefault(); commit(); }} busy={busy}
      error={!error?.field && error?.message} saveLabel={user ? '保存修改' : '创建用户'}
      onDelete={user ? () => commit(true) : undefined}>
      <section aria-labelledby="user-basic-heading" className="flex flex-col gap-2">
        <h3 id="user-basic-heading" className="text-headline-semibold">基本资料</h3>
        <AccountCard>
          <AccountUsernameRow id="user-username" name={name} busy={busy}
            error={error?.field === 'username' ? error.message : ''}
            setName={value => { setName(value); setError(null); }} />
          <AccountRow label="启用此账号" inline description={enabled ? undefined : '禁用后，此账号将无法登录。'}>
            <Switch id="user-enabled" className="account-switch" aria-label="启用此账号"
              isSelected={enabled} onChange={setEnabled} isDisabled={busy} />
          </AccountRow>
        </AccountCard>
      </section>
      {user ? (
        <AccountPasswordSection actions={actions} busy={busy} draft={passwords} setDraft={setPasswords} />
      ) : (
        <section aria-labelledby="user-security-heading" className="flex flex-col gap-2">
          <h3 id="user-security-heading" className="text-headline-semibold">账户安全</h3>
          <AccountCard className="gap-3 py-3 pe-3">
            <PasswordFields prefix="user" values={passwords} busy={busy} error={error}
              setValues={value => { setPasswords(value); setError(null); }} />
          </AccountCard>
        </section>
      )}
      <AccountLibrariesSection managed libraries={libraries} selected={selected} setSelected={setSelected} busy={busy} />
    </AccountEditor>
  );
}

export function openAccountPage(dialog, actions) {
  const Page = actions.managed ? ManagedAccountPage : AccountPage;
  const root = createRoot(dialog);
  flushSync(() => root.render(
    <DirectionProvider locale="zh-CN">
      <Page dialog={dialog} actions={actions} />
    </DirectionProvider>,
  ));
  dialog.addEventListener('close', () => root.unmount(), { once: true });
  dialog.showModal();
  if (window.matchMedia('(pointer: fine)').matches) dialog.querySelector('#profile-username, #user-username')?.focus();
}
